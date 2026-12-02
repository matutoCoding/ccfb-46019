// GeoScene: 把 GeologicalModel 的核心几何上传到 WebGL2 并渲染。
// 负责: 轨道相机交互(旋转/缩放/平移/触摸)、不透明/透明两遍绘制、
// 按层可见性与透明度、剥层 discard、断层/钻孔/线框开关、剖面贴图帘。
import type { Borehole, LayerDef, VoxelConfig } from '../core/types';
import type { GeologicalModel } from '../core/geo/model';
import type { SectionProfile } from '../core/geo/slice';
import {
  buildLayerMesh, buildVoxelMesh, buildBoreholeMesh, buildFaultPlaneMesh,
  buildFaultTraceMesh, buildExtentLines, buildClipPlaneMesh, buildSectionPlaneMesh,
  type MeshData
} from '../core/geo/mesh';
import { voxelize } from '../core/geo/voxel';
import { checkWebGL2, createProgram, uploadMesh, uploadLines, createCanvasTexture, MESH_VS, MESH_FS, LINE_VS, LINE_FS, type GpuMesh, type GpuLines, type Program } from './gl';
import { OrbitCamera } from './math3d';
import { renderProfileTexture, type ZRange } from './section2d';

export interface LayerViewState {
  visible: boolean;
  alpha: number; // 0.05..1
}

export interface SceneState {
  mode: 'surface' | 'voxel';
  layers: LayerViewState[];
  masterAlpha: number;
  showFaults: boolean;
  showHoles: boolean;
  showFrame: boolean;
  peelEnabled: boolean;
  peelZ: number;
  autoRotate: boolean;
  voxelStep?: VoxelConfig;
}

interface Drawable {
  gpu: GpuMesh;
  kind: 'layer' | 'voxel' | 'holes' | 'faultPlane' | 'faultTrace' | 'clip' | 'section';
  layer?: number;
  alpha: number;
  visible: boolean;
  centroid: [number, number, number];
  texture?: WebGLTexture;
  useTex?: boolean;
  mesh?: MeshData;
}

interface LineDrawable {
  gpu: GpuLines;
  visible: boolean;
  alpha: number;
}

export class GeoScene {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private meshProg: Program;
  private lineProg: Program;
  camera: OrbitCamera;
  private ro: ResizeObserver;
  private raf = 0;
  private disposed = false;

  private model: GeologicalModel | null = null;
  private holes: Borehole[] = [];
  state: SceneState;
  private drawables: Drawable[] = [];
  private lineDrawables: LineDrawable[] = [];
  private sectionDrawable: Drawable | null = null;
  private sectionTex: WebGLTexture | null = null;
  private sectionCanvas: HTMLCanvasElement;
  private lastT = 0;

  // 指针交互
  private pointers = new Map<number, { x: number; y: number }>();
  private dragButton = 0;
  private pinchDist = 0;

  constructor(canvas: HTMLCanvasElement, state: SceneState) {
    this.canvas = canvas;
    this.state = state;
    const gl = checkWebGL2(canvas);
    if (!gl) throw new Error('当前浏览器不支持 WebGL2, 请使用最新版 Chrome/Edge/Firefox');
    this.gl = gl;
    this.meshProg = createProgram(
      gl, MESH_VS, MESH_FS,
      ['uVP', 'uAlpha', 'uPeelEnabled', 'uPeelZ', 'uUseTex', 'uTex', 'uLightDir'],
      ['aPos', 'aNormal', 'aColor', 'aUV'],
      { aPos: 0, aNormal: 1, aColor: 2, aUV: 3 }
    );
    this.lineProg = createProgram(gl, LINE_VS, LINE_FS, ['uVP', 'uAlpha'], ['aPos', 'aColor'], { aPos: 0, aColor: 1 });
    this.camera = new OrbitCamera([600, -20, 450], 1850, 0.72, 1.02);
    this.sectionCanvas = document.createElement('canvas');

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0.035, 0.055, 0.11, 1);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas.parentElement ?? canvas);
    this.resize();
    this.bindPointer();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.unbindPointer();
    const ext = this.gl.getExtension('WEBGL_lose_context');
    // 不主动 lose, 避免同一 canvas 重建问题; 仅释放引用
    void ext;
  }

  private resize() {
    const parent = this.canvas.parentElement;
    const w = parent?.clientWidth ?? this.canvas.clientWidth;
    const h = parent?.clientHeight ?? this.canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.camera.setAspect(w / h);
  }

  /** 载入模型并构建全部几何(首次/换项目/切换体素模式时) */
  setModel(model: GeologicalModel, holes: Borehole[]) {
    this.model = model;
    this.holes = holes;
    const ext = model.extent;
    this.camera.reset(
      [(ext.xmin + ext.xmax) / 2, (ext.zmin + ext.zmax) / 2 - 10, (ext.ymin + ext.ymax) / 2],
      Math.max(1500, Math.hypot(ext.xmax - ext.xmin, ext.ymax - ext.ymin) * 1.25),
      0.72, 1.02
    );
    this.rebuildGeology();
  }

  /** 按当前 state 重建地质几何(模式切换/体素层显隐) */
  rebuildGeology() {
    if (!this.model) return;
    const gl = this.gl;
    // 释放旧 GPU 资源
    for (const d of this.drawables) gl.deleteVertexArray(d.gpu.vao);
    this.drawables = [];
    for (const l of this.lineDrawables) gl.deleteVertexArray(l.gpu.vao);
    this.lineDrawables = [];
    this.sectionDrawable = null;

    const model = this.model;
    const st = this.state;

    if (st.mode === 'surface') {
      model.layers.forEach((layer, j) => {
        const mesh = buildLayerMesh(model, j);
        const gpu = uploadMesh(gl, mesh);
        const c = layerCentroid(model, j);
        this.drawables.push({
          gpu, kind: 'layer', layer: j, alpha: st.layers[j]?.alpha ?? 1,
          visible: st.layers[j]?.visible ?? true, centroid: c, mesh
        });
      });
    } else {
      const hidden = new Set<number>();
      st.layers.forEach((l, j) => { if (!l.visible) hidden.add(j); });
      // 展示用体素粒度刻意取粗一些, 让体素方块在默认视角下可辨
      const vox = voxelize(model, st.voxelStep ?? { stepX: 9, stepY: 9, stepZ: 4 });
      const mesh = buildVoxelMesh(vox, model, hidden);
      const gpu = uploadMesh(gl, mesh);
      this.drawables.push({
        gpu, kind: 'voxel', alpha: 1, visible: true,
        centroid: [(model.extent.xmin + model.extent.xmax) / 2, (model.extent.zmin + model.extent.zmax) / 2, (model.extent.ymin + model.extent.ymax) / 2],
        mesh
      });
    }

    // 钻孔柱
    if (this.holes.length > 0) {
      const mesh = buildBoreholeMesh(this.holes, model);
      this.drawables.push({
        gpu: uploadMesh(gl, mesh), kind: 'holes', alpha: 1, visible: st.showHoles,
        centroid: [(model.extent.xmin + model.extent.xmax) / 2, 0, (model.extent.ymin + model.extent.ymax) / 2]
      });
    }
    // 断层
    if (st.showFaults) {
      for (const f of model.faults) {
        const pm = buildFaultPlaneMesh(f, model);
        this.drawables.push({
          gpu: uploadMesh(gl, pm), kind: 'faultPlane', alpha: 0.26, visible: true,
          centroid: [(f.trace[0].x + f.trace[f.trace.length - 1].x) / 2, -30, (f.trace[0].y + f.trace[f.trace.length - 1].y) / 2]
        });
        const tm = buildFaultTraceMesh(f, model);
        this.drawables.push({
          gpu: uploadMesh(gl, tm), kind: 'faultTrace', alpha: 1, visible: true,
          centroid: [(f.trace[0].x + f.trace[f.trace.length - 1].x) / 2, 30, (f.trace[0].y + f.trace[f.trace.length - 1].y) / 2]
        });
      }
    }
    // 范围线框
    if (st.showFrame) {
      this.lineDrawables.push({ gpu: uploadLines(gl, buildExtentLines(model.extent, 100)), visible: true, alpha: 0.5 });
    }
    // 剥层面
    if (st.peelEnabled) this.ensureClip();
    // 恢复剖面帘
    if (this.pendingSection) {
      const p = this.pendingSection;
      this.pendingSection = null;
      this.showSection(p.profile, p.layers);
    }
  }

  private pendingSection: { profile: SectionProfile; layers: LayerDef[] } | null = null;

  private clipDrawable: Drawable | null = null;
  private ensureClip() {
    if (!this.model) return;
    if (!this.clipDrawable) {
      const mesh = buildClipPlaneMesh(this.model.extent, this.state.peelZ);
      this.clipDrawable = {
        gpu: uploadMesh(this.gl, mesh), kind: 'clip', alpha: 0.16, visible: true,
        centroid: [(this.model.extent.xmin + this.model.extent.xmax) / 2, this.state.peelZ, (this.model.extent.ymin + this.model.extent.ymax) / 2]
      };
      this.drawables.push(this.clipDrawable);
    }
    // 更新截平面高度(重建网格代价小)
    const mesh = buildClipPlaneMesh(this.model.extent, this.state.peelZ);
    this.gl.deleteVertexArray(this.clipDrawable.gpu.vao);
    this.clipDrawable.gpu = uploadMesh(this.gl, mesh);
    this.clipDrawable.centroid[1] = this.state.peelZ;
  }

  updateState(patch: Partial<SceneState>) {
    const modeChanged = patch.mode !== undefined && patch.mode !== this.state.mode;
    const voxelVisChanged = patch.layers !== undefined && this.state.mode === 'voxel';
    this.state = { ...this.state, ...patch };
    if (this.state.peelEnabled) this.ensureClip();
    if (this.clipDrawable) this.clipDrawable.visible = this.state.peelEnabled;
    // 开关类
    for (const d of this.drawables) {
      if (d.kind === 'holes') d.visible = this.state.showHoles;
      if (d.kind === 'faultPlane' || d.kind === 'faultTrace') d.visible = this.state.showFaults;
    }
    for (const l of this.lineDrawables) l.visible = this.state.showFrame;
    if (modeChanged || voxelVisChanged) this.rebuildGeology();
  }

  /** 显示/更新剖面贴图帘 */
  showSection(profile: SectionProfile, layers: LayerDef[]) {
    if (!this.model) {
      this.pendingSection = { profile, layers };
      return;
    }
    const zr: ZRange = renderProfileTexture(this.sectionCanvas, profile, layers);
    if (!this.sectionTex) this.sectionTex = createCanvasTexture(this.gl, this.sectionCanvas);
    else {
      this.gl.bindTexture(this.gl.TEXTURE_2D, this.sectionTex);
      this.gl.pixelStorei(this.gl.UNPACK_FLIP_Y_WEBGL, true);
      this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, this.sectionCanvas);
    }
    const mesh = buildSectionPlaneMesh(profile.line, zr.zMin, zr.zMax);
    const gpu = uploadMesh(this.gl, mesh);
    if (this.sectionDrawable) this.gl.deleteVertexArray(this.sectionDrawable.gpu.vao);
    this.sectionDrawable = {
      gpu, kind: 'section', alpha: 1, visible: true,
      centroid: [(profile.line.a.x + profile.line.b.x) / 2, (zr.zMin + zr.zMax) / 2, (profile.line.a.y + profile.line.b.y) / 2],
      texture: this.sectionTex, useTex: true
    };
    // 替换 drawables 中的旧 section
    this.drawables = this.drawables.filter((d) => d.kind !== 'section');
    this.drawables.push(this.sectionDrawable);
  }

  setSectionVisible(v: boolean) {
    if (this.sectionDrawable) this.sectionDrawable.visible = v;
  }

  clearSection() {
    this.drawables = this.drawables.filter((d) => d.kind !== 'section');
    this.sectionDrawable = null;
  }

  preset(name: 'persp' | 'top' | 'front' | 'side') {
    if (!this.model) return;
    const ext = this.model.extent;
    const t: [number, number, number] = [(ext.xmin + ext.xmax) / 2, (ext.zmin + ext.zmax) / 2 - 10, (ext.ymin + ext.ymax) / 2];
    const r = Math.max(1500, Math.hypot(ext.xmax - ext.xmin, ext.ymax - ext.ymin) * 1.25);
    if (name === 'top') this.camera.reset(t, r * 0.9, 0.7, 0.12);
    else if (name === 'front') this.camera.reset(t, r, 0.0, Math.PI / 2 - 0.02);
    else if (name === 'side') this.camera.reset(t, r, Math.PI / 2, Math.PI / 2 - 0.02);
    else this.camera.reset(t, r, 0.72, 1.02);
  }

  // ---------- 指针交互 ----------
  private onPointerDown = (e: PointerEvent) => {
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.dragButton = e.button;
    if (this.pointers.size === 2) {
      const [p1, p2] = Array.from(this.pointers.values());
      this.pinchDist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
    }
  };
  private onPointerMove = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    const prev = this.pointers.get(e.pointerId)!;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) {
      const [p1, p2] = Array.from(this.pointers.values());
      const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      if (this.pinchDist > 0) this.camera.zoom(this.pinchDist / d);
      this.pinchDist = d;
      return;
    }
    if (this.dragButton === 2 || e.shiftKey) this.camera.pan(dx, dy);
    else this.camera.rotate(dx, dy);
  };
  private onPointerUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinchDist = 0;
  };
  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.camera.zoom(Math.exp(e.deltaY * 0.0011));
  };
  private onContext = (e: Event) => e.preventDefault();

  private bindPointer() {
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', this.onContext);
  }
  private unbindPointer() {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('contextmenu', this.onContext);
  }

  private loop(t: number) {
    if (this.disposed) return;
    const dt = t - this.lastT;
    this.lastT = t;
    if (this.state.autoRotate) this.camera.state.theta += dt * 0.00012;
    this.camera.update();
    this.render();
    this.raf = requestAnimationFrame(this.loop);
  }

  private effectiveAlpha(d: Drawable): number {
    if (d.kind === 'layer' && d.layer !== undefined) {
      const ls = this.state.layers[d.layer];
      return (ls?.alpha ?? 1) * this.state.masterAlpha;
    }
    if (d.kind === 'faultPlane') return d.alpha * Math.min(1, this.state.masterAlpha + 0.2);
    return d.alpha;
  }

  private render() {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    const opaque: Drawable[] = [];
    const transparent: Drawable[] = [];
    for (const d of this.drawables) {
      if (!d.visible) continue;
      const a = this.effectiveAlpha(d);
      if (d.kind === 'section' || d.kind === 'faultPlane' || d.kind === 'clip' || a < 0.999) transparent.push(d);
      else opaque.push(d);
    }

    // 不透明
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    for (const d of opaque) this.drawDrawable(d, this.effectiveAlpha(d));

    // 线框
    this.drawLines();

    // 透明(按到相机距离远->近)
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    const eye = this.camera.eye;
    transparent.sort((a, b) => dist2(a.centroid, eye) - dist2(b.centroid, eye));
    for (const d of transparent) this.drawDrawable(d, this.effectiveAlpha(d));
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private drawLines() {
    const gl = this.gl;
    const p = this.lineProg;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.uniforms.uVP, false, this.camera.vp);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const l of this.lineDrawables) {
      if (!l.visible) continue;
      gl.uniform1f(p.uniforms.uAlpha, l.alpha);
      gl.bindVertexArray(l.gpu.vao);
      gl.drawArrays(gl.LINES, 0, l.gpu.count);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private drawDrawable(d: Drawable, alpha: number) {
    const gl = this.gl;
    const p = this.meshProg;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.uniforms.uVP, false, this.camera.vp);
    gl.uniform1f(p.uniforms.uAlpha, alpha);
    const isGeology = d.kind === 'layer' || d.kind === 'voxel';
    gl.uniform1f(p.uniforms.uPeelEnabled, this.state.peelEnabled && isGeology ? 1 : 0);
    gl.uniform1f(p.uniforms.uPeelZ, this.state.peelZ);
    gl.uniform3f(p.uniforms.uLightDir, 0.45, 0.85, 0.35);
    if (d.useTex && d.texture) {
      gl.uniform1f(p.uniforms.uUseTex, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, d.texture);
      gl.uniform1i(p.uniforms.uTex, 0);
    } else {
      gl.uniform1f(p.uniforms.uUseTex, 0);
    }
    gl.bindVertexArray(d.gpu.vao);
    gl.drawElements(gl.TRIANGLES, d.gpu.count, d.gpu.indexType, 0);
  }
}

function dist2(c: [number, number, number], e: [number, number, number]): number {
  const dx = c[0] - e[0], dy = c[1] - e[1], dz = c[2] - e[2];
  return dx * dx + dy * dy + dz * dz;
}

function layerCentroid(model: GeologicalModel, j: number): [number, number, number] {
  const top = model.horizons[j];
  const n = top.length;
  let sum = 0;
  for (let i = 0; i < n; i += 97) sum += top[i];
  const z = sum / Math.ceil(n / 97);
  return [(model.extent.xmin + model.extent.xmax) / 2, z, (model.extent.ymin + model.extent.ymax) / 2];
}
