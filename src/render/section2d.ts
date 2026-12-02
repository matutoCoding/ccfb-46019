// 剖面 2D 渲染:
// - SectionChart: 切片分析页的交互式剖面图(层带填充/断层跳变/投影钻孔/虚拟钻孔/悬停读数/点击选桩)
// - paintProfileTexture: 供 3D 场景剖面帘使用的透明背景贴图
// - generateDemoSectionImage: 首启演示用的"扫描剖面图"图片 + 标定参数
import type { Borehole, LayerDef, Project, Section, SectionLine } from '../core/types';
import type { SectionProfile } from '../core/geo/slice';
import { FaultClassifier } from '../core/geo/faults';
import { hexToRgb01 } from '../core/geo/mesh';

export interface ZRange { zMin: number; zMax: number }

export function profileZRange(profile: SectionProfile): ZRange {
  let lo = Infinity;
  let hi = -Infinity;
  for (const smp of profile.samples) for (const z of smp.z) {
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  if (!Number.isFinite(lo)) { lo = -100; hi = 60; }
  const pad = Math.max(6, (hi - lo) * 0.08);
  return { zMin: lo - pad, zMax: hi + pad };
}

function niceStep(range: number, targetTicks: number): number {
  const raw = range / targetTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10;
  return step * mag;
}

interface Mapper {
  W: number; H: number; ml: number; mr: number; mt: number; mb: number;
  L: number; zMin: number; zMax: number;
  x: (s: number) => number;
  y: (z: number) => number;
  sAt: (px: number) => number;
  zAt: (py: number) => number;
}

function makeMapper(W: number, H: number, L: number, zr: ZRange, margins = { ml: 70, mr: 24, mt: 26, mb: 46 }): Mapper {
  const { ml, mr, mt, mb } = margins;
  const pw = W - ml - mr;
  const ph = H - mt - mb;
  return {
    W, H, ml, mr, mt, mb, L, zMin: zr.zMin, zMax: zr.zMax,
    x: (s) => ml + (s / L) * pw,
    y: (z) => mt + ((zr.zMax - z) / (zr.zMax - zr.zMin)) * ph,
    sAt: (px) => ((px - ml) / pw) * L,
    zAt: (py) => zr.zMax - ((py - mt) / ph) * (zr.zMax - zr.zMin)
  };
}

function hexA(hex: string, a: number): string {
  const [r, g, b] = hexToRgb01(hex);
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;
}

/** 把剖面绘制到任意 canvas(chart 与 texture 共用); fullBleed 时不留坐标轴边距 */
function paintProfile(
  ctx: CanvasRenderingContext2D,
  W: number, H: number,
  profile: SectionProfile,
  layers: LayerDef[],
  opts: { axes: boolean; virtualS?: number | null; hover?: { x: number; y: number } | null; dpr?: number }
): Mapper {
  const zr = profileZRange(profile);
  const m = opts.axes ? makeMapper(W, H, profile.length, zr) : makeMapper(W, H, profile.length, zr, { ml: 0, mr: 0, mt: 0, mb: 0 });
  ctx.clearRect(0, 0, W, H);

  if (opts.axes) {
    // 背景与网格
    ctx.fillStyle = '#0b1426';
    ctx.fillRect(0, 0, W, H);
    const zStep = niceStep(zr.zMax - zr.zMin, 7);
    const sStep = niceStep(profile.length, 9);
    ctx.font = '11px ui-monospace, monospace';
    ctx.lineWidth = 1;
    for (let z = Math.ceil(zr.zMin / zStep) * zStep; z <= zr.zMax; z += zStep) {
      const y = m.y(z);
      ctx.strokeStyle = 'rgba(148,163,184,0.14)';
      ctx.beginPath(); ctx.moveTo(m.ml, y); ctx.lineTo(W - m.mr, y); ctx.stroke();
      ctx.fillStyle = '#8aa0c0';
      ctx.textAlign = 'right';
      ctx.fillText(z.toFixed(0), m.ml - 8, y + 4);
    }
    for (let s = 0; s <= profile.length; s += sStep) {
      const x = m.x(s);
      ctx.strokeStyle = 'rgba(148,163,184,0.10)';
      ctx.beginPath(); ctx.moveTo(x, m.mt); ctx.lineTo(x, H - m.mb); ctx.stroke();
      ctx.fillStyle = '#8aa0c0';
      ctx.textAlign = 'center';
      ctx.fillText(s.toFixed(0), x, H - m.mb + 18);
    }
    ctx.strokeStyle = 'rgba(203,213,225,0.6)';
    ctx.strokeRect(m.ml, m.mt, W - m.ml - m.mr, H - m.mt - m.mb);
    ctx.fillStyle = '#aab6cc';
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('沿剖面距离 s (m)', W / 2, H - 8);
    ctx.save();
    ctx.translate(16, H / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('高程 z (m)', 0, 0);
    ctx.restore();
  }

  const samples = profile.samples;
  // 层带填充
  for (let j = 0; j < layers.length; j += 1) {
    const color = layers[j].color;
    ctx.beginPath();
    samples.forEach((smp, i) => {
      const x = m.x(smp.s);
      const y = m.y(smp.z[j]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    for (let i = samples.length - 1; i >= 0; i -= 1) {
      const smp = samples[i];
      ctx.lineTo(m.x(smp.s), m.y(smp.z[j + 1]));
    }
    ctx.closePath();
    ctx.fillStyle = hexA(color, opts.axes ? 0.78 : 0.92);
    ctx.fill();
  }
  // 层面线
  for (let k = 0; k <= layers.length; k += 1) {
    const color = k < layers.length ? layers[k].color : '#e2e8f0';
    ctx.beginPath();
    samples.forEach((smp, i) => {
      const x = m.x(smp.s);
      const y = m.y(smp.z[k]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = k === 0 ? 'rgba(255,255,255,0.9)' : hexA(color, 0.95);
    ctx.lineWidth = k === 0 ? 2 : 1.6;
    ctx.stroke();
  }

  // 投影钻孔柱
  if (opts.axes) {
    for (const ph of profile.holes) {
      const h = ph.hole;
      const xc = m.x(ph.s);
      const alpha = Math.abs(ph.lateral) > 45 ? 0.4 : 0.95;
      for (const iv of h.intervals) {
        const j = layers.findIndex((l) => l.id === iv.layerId);
        const c = j >= 0 ? layers[j].color : '#94a3b8';
        const zt = h.collarElev - iv.topDepth;
        const zb = h.collarElev - iv.bottomDepth;
        const yt = m.y(zt);
        const yb = m.y(zb);
        ctx.fillStyle = hexA(c, alpha);
        ctx.fillRect(xc - 3.5, Math.min(yt, yb), 7, Math.max(1.5, Math.abs(yb - yt)));
        ctx.strokeStyle = `rgba(2,6,23,${alpha})`;
        ctx.lineWidth = 0.6;
        ctx.strokeRect(xc - 3.5, Math.min(yt, yb), 7, Math.max(1.5, Math.abs(yb - yt)));
      }
      const yc = m.y(h.collarElev);
      ctx.fillStyle = `rgba(226,232,240,${alpha})`;
      ctx.font = '9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(h.name, xc, yc - 5);
    }

    // 断层标记
    for (const c of profile.crossings) {
      const x = m.x(c.s);
      ctx.strokeStyle = 'rgba(248,113,113,0.9)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(x, m.mt);
      ctx.lineTo(x, H - m.mb);
      ctx.stroke();
      ctx.setLineDash([]);
      const label = `${c.name.split('(')[0]} Δ${c.maxJump.toFixed(1)}m`;
      ctx.font = 'bold 11px system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 12;
      const lx = Math.min(W - m.mr - tw / 2, Math.max(m.ml + tw / 2, x));
      ctx.fillStyle = 'rgba(127,29,29,0.92)';
      ctx.fillRect(lx - tw / 2, m.mt + 2, tw, 20);
      ctx.fillStyle = '#fecaca';
      ctx.textAlign = 'center';
      ctx.fillText(label, lx, m.mt + 16);
    }

    // 虚拟钻孔标记
    if (opts.virtualS != null) {
      const x = m.x(opts.virtualS);
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, m.mt);
      ctx.lineTo(x, H - m.mb);
      ctx.stroke();
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.moveTo(x - 6, m.mt + 2);
      ctx.lineTo(x + 6, m.mt + 2);
      ctx.lineTo(x, m.mt + 12);
      ctx.closePath();
      ctx.fill();
      // 标签放在绘图区内底部(带底色), 避免与坐标轴标题重叠
      const label = `虚拟钻孔 s=${opts.virtualS.toFixed(0)}m`;
      ctx.font = 'bold 11px system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 14;
      const ly = H - m.mb - 26;
      const lx = Math.min(W - m.mr - tw / 2, Math.max(m.ml + tw / 2, x));
      ctx.fillStyle = 'rgba(66, 52, 4, 0.92)';
      ctx.fillRect(lx - tw / 2, ly, tw, 20);
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.7)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx - tw / 2, ly, tw, 20);
      ctx.fillStyle = '#fef08a';
      ctx.textAlign = 'center';
      ctx.fillText(label, lx, ly + 14);
    }

    // 悬停十字线与读数
    if (opts.hover) {
      const { x: hx, y: hy } = opts.hover;
      if (hx >= m.ml && hx <= W - m.mr && hy >= m.mt && hy <= H - m.mb) {
        ctx.strokeStyle = 'rgba(226,232,240,0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(hx, m.mt); ctx.lineTo(hx, H - m.mb); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(m.ml, hy); ctx.lineTo(W - m.mr, hy); ctx.stroke();
        ctx.setLineDash([]);
        const s = m.sAt(hx);
        const z = m.zAt(hy);
        const tip = `s=${s.toFixed(0)}m  z=${z.toFixed(1)}m`;
        ctx.font = '11px ui-monospace, monospace';
        const tw = ctx.measureText(tip).width + 14;
        const tx = Math.min(W - tw - 6, hx + 12);
        const ty = Math.max(m.mt + 6, hy - 26);
        ctx.fillStyle = 'rgba(15,23,42,0.92)';
        ctx.fillRect(tx, ty, tw, 22);
        ctx.strokeStyle = 'rgba(148,163,184,0.5)';
        ctx.strokeRect(tx, ty, tw, 22);
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'left';
        ctx.fillText(tip, tx + 7, ty + 15);
      }
    }
  }
  return m;
}

/** 交互式剖面图表组件 */
export class SectionChart {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private ro: ResizeObserver;
  private profile: SectionProfile | null = null;
  private layers: LayerDef[] = [];
  private virtualS: number | null = null;
  private hover: { x: number; y: number } | null = null;
  private dpr = 1;
  onPickS: ((s: number) => void) | null = null;
  onHoverS: ((s: number | null) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 不可用');
    this.ctx = ctx;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas.parentElement ?? canvas);
    canvas.addEventListener('pointermove', this.handleMove);
    canvas.addEventListener('pointerleave', this.handleLeave);
    canvas.addEventListener('click', this.handleClick);
    this.resize();
  }

  dispose() {
    this.ro.disconnect();
    this.canvas.removeEventListener('pointermove', this.handleMove);
    this.canvas.removeEventListener('pointerleave', this.handleLeave);
    this.canvas.removeEventListener('click', this.handleClick);
  }

  setData(profile: SectionProfile, layers: LayerDef[], virtualS: number | null = null) {
    this.profile = profile;
    this.layers = layers;
    this.virtualS = virtualS;
    this.redraw();
  }

  setVirtual(s: number | null) {
    this.virtualS = s;
    this.redraw();
  }

  getZRange(): ZRange | null {
    return this.profile ? profileZRange(this.profile) : null;
  }

  private resize() {
    const parent = this.canvas.parentElement;
    const w = parent?.clientWidth ?? this.canvas.clientWidth;
    const h = parent?.clientHeight ?? this.canvas.clientHeight;
    if (!w || !h) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.redraw();
  }

  private eventPos(e: PointerEvent | MouseEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private handleMove = (e: PointerEvent) => {
    this.hover = this.eventPos(e);
    if (this.profile) {
      const m = this.currentMapper();
      this.onHoverS?.(m ? m.sAt(this.hover.x) : null);
    }
    this.redraw();
  };

  private handleLeave = () => {
    this.hover = null;
    this.onHoverS?.(null);
    this.redraw();
  };

  private handleClick = (e: MouseEvent) => {
    if (!this.profile) return;
    const pos = this.eventPos(e);
    const m = this.currentMapper();
    if (!m) return;
    if (pos.x >= m.ml && pos.x <= m.W - m.mr && pos.y >= m.mt && pos.y <= m.H - m.mb) {
      this.onPickS?.(Math.max(0, Math.min(this.profile.length, m.sAt(pos.x))));
    }
  };

  private currentMapper(): Mapper | null {
    if (!this.profile) return null;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const zr = profileZRange(this.profile);
    return makeMapper(w, h, this.profile.length, zr);
  }

  redraw() {
    if (!this.profile) {
      const ctx = this.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = '#0b1426';
      ctx.fillRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
      return;
    }
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    paintProfile(this.ctx, w, h, this.profile, this.layers, { axes: true, virtualS: this.virtualS, hover: this.hover });
  }
}

/** 生成 3D 剖面帘贴图(透明背景, 1200×620) */
export function renderProfileTexture(canvas: HTMLCanvasElement, profile: SectionProfile, layers: LayerDef[]): ZRange {
  const W = 1280;
  const H = 640;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  paintProfile(ctx, W, H, profile, layers, { axes: false });
  return profileZRange(profile);
}

// ---------- 演示剖面图片(浅色图纸风格) + 标定 ----------

export interface DemoImageAsset {
  dataUrl: string;
  width: number;
  height: number;
  calibration: import('../core/types').SectionCalibration;
}

function zAtBoundary(b: { points: { s: number; z: number }[] }, s: number): number {
  const pts = b.points;
  if (s <= pts[0].s) return pts[0].z;
  if (s >= pts[pts.length - 1].s) return pts[pts.length - 1].z;
  for (let i = 1; i < pts.length; i += 1) {
    if (s <= pts[i].s) {
      const p0 = pts[i - 1];
      const p1 = pts[i];
      const t = (s - p0.s) / (p1.s - p0.s || 1);
      return p0.z + (p1.z - p0.z) * t;
    }
  }
  return pts[pts.length - 1].z;
}

export function generateDemoSectionImage(section: Section, project: Project, holes: Borehole[]): DemoImageAsset {
  const W = 1600;
  const H = 900;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const ml = 100, mr = 50, mt = 76, mb = 92;
  const L = Math.hypot(section.line.b.x - section.line.a.x, section.line.b.y - section.line.a.y);
  let zLo = Infinity, zHi = -Infinity;
  for (const b of section.boundaries) for (const p of b.points) { zLo = Math.min(zLo, p.z); zHi = Math.max(zHi, p.z); }
  zLo = Math.floor((zLo - 14) / 10) * 10;
  zHi = Math.ceil((zHi + 14) / 10) * 10;
  const m = makeMapper(W, H, L, { zMin: zLo, zMax: zHi }, { ml, mr, mt, mb });

  // 图纸底
  ctx.fillStyle = '#f6f1e4';
  ctx.fillRect(0, 0, W, H);
  // 轻微纸张噪点
  for (let i = 0; i < 2600; i += 1) {
    ctx.fillStyle = `rgba(120,100,60,${Math.random() * 0.05})`;
    ctx.fillRect(Math.random() * W, Math.random() * H, 1.5, 1.5);
  }
  ctx.strokeStyle = '#8a7d5f';
  ctx.lineWidth = 2;
  ctx.strokeRect(14, 14, W - 28, H - 28);

  // 标题
  ctx.fillStyle = '#2b2618';
  ctx.font = 'bold 30px "Microsoft YaHei", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(section.name, ml, 48);
  ctx.font = '15px "Microsoft YaHei", system-ui, sans-serif';
  ctx.fillStyle = '#6b5f43';
  ctx.fillText(`${project.name}  |  水平比例 1:${Math.round(W / L * 100) / 100} 像素/米(示意)  |  高程单位:m`, ml, 70);

  // 网格/坐标轴
  const zStep = niceStep(zHi - zLo, 8);
  const sStep = niceStep(L, 10);
  ctx.font = '12px ui-monospace, monospace';
  for (let z = Math.ceil(zLo / zStep) * zStep; z <= zHi; z += zStep) {
    const y = m.y(z);
    ctx.strokeStyle = 'rgba(90,80,55,0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(ml, y); ctx.lineTo(W - mr, y); ctx.stroke();
    ctx.fillStyle = '#5c5238';
    ctx.textAlign = 'right';
    ctx.fillText(String(z), ml - 10, y + 4);
  }
  for (let s = 0; s <= L; s += sStep) {
    const x = m.x(s);
    ctx.strokeStyle = 'rgba(90,80,55,0.12)';
    ctx.beginPath(); ctx.moveTo(x, mt); ctx.lineTo(x, H - mb); ctx.stroke();
    ctx.fillStyle = '#5c5238';
    ctx.textAlign = 'center';
    ctx.fillText(String(s), x, H - mb + 22);
  }
  ctx.strokeStyle = '#3a3320';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(ml, mt, W - ml - mr, H - mt - mb);
  ctx.fillStyle = '#3a3320';
  ctx.font = '14px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('沿剖面距离 (m)', W / 2, H - 26);
  ctx.save();
  ctx.translate(34, H / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('高程 (m)', 0, 0);
  ctx.restore();

  // 层带(用描线边界)
  const stations = section.boundaries[0]?.points.map((p) => p.s) ?? [];
  const layers = project.layers.slice().sort((a, b) => a.order - b.order);
  for (let j = 0; j < layers.length; j += 1) {
    const top = section.boundaries[j];
    const bot = section.boundaries[j + 1];
    if (!top || !bot) continue;
    ctx.beginPath();
    stations.forEach((s, i) => {
      const x = m.x(s);
      const y = m.y(zAtBoundary(top, s));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    for (let i = stations.length - 1; i >= 0; i -= 1) {
      const s = stations[i];
      ctx.lineTo(m.x(s), m.y(zAtBoundary(bot, s)));
    }
    ctx.closePath();
    ctx.fillStyle = hexA(layers[j].color, 0.82);
    ctx.fill();
    ctx.strokeStyle = 'rgba(40,34,20,0.85)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // 层名标注(带内中部)
    const sm = stations[Math.floor(stations.length * (0.35 + 0.12 * (j % 3)))] ?? 0;
    const zm = (zAtBoundary(top, sm) + zAtBoundary(bot, sm)) / 2;
    ctx.font = 'bold 13px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(30,26,16,0.85)';
    ctx.textAlign = 'center';
    ctx.fillText(`${layers[j].code} ${layers[j].name}`, m.x(sm), m.y(zm) + 4);
  }
  // 最底边界线
  const base = section.boundaries[layers.length];
  if (base) {
    ctx.beginPath();
    base.points.forEach((p, i) => {
      const x = m.x(p.s), y = m.y(p.z);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = 'rgba(40,34,20,0.9)';
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }

  // 断层
  const clf = new FaultClassifier(project.faults, project.extent);
  const crossings = clf.crossings(section.line.a, section.line.b);
  for (const c of crossings) {
    const x = m.x(c.t * L);
    ctx.strokeStyle = '#b3261e';
    ctx.lineWidth = 2.4;
    ctx.setLineDash([10, 6]);
    ctx.beginPath(); ctx.moveTo(x, mt); ctx.lineTo(x, H - mb); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#b3261e';
    ctx.font = 'bold 15px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${c.name.split('(')[0]}`, x, mt - 12);
  }

  // 剖面附近钻孔柱(与钻孔数据联动)
  const dx = section.line.b.x - section.line.a.x;
  const dy = section.line.b.y - section.line.a.y;
  const ux = dx / L, uy = dy / L;
  const nx = -uy, ny = ux;
  for (const h of holes) {
    const rx = h.x - section.line.a.x;
    const ry = h.y - section.line.a.y;
    const s = rx * ux + ry * uy;
    const lat = rx * nx + ry * ny;
    if (s < -20 || s > L + 20 || Math.abs(lat) > 70) continue;
    const xc = m.x(Math.max(0, Math.min(L, s)));
    const alpha = Math.abs(lat) > 45 ? 0.5 : 0.95;
    for (const iv of h.intervals) {
      const j = layers.findIndex((l) => l.id === iv.layerId);
      const c = j >= 0 ? layers[j].color : '#888';
      const yt = m.y(h.collarElev - iv.topDepth);
      const yb = m.y(h.collarElev - iv.bottomDepth);
      ctx.fillStyle = hexA(c, alpha);
      ctx.fillRect(xc - 5, Math.min(yt, yb), 10, Math.max(2, Math.abs(yb - yt)));
      ctx.strokeStyle = `rgba(20,16,8,${alpha})`;
      ctx.lineWidth = 0.8;
      ctx.strokeRect(xc - 5, Math.min(yt, yb), 10, Math.max(2, Math.abs(yb - yt)));
    }
    ctx.fillStyle = `rgba(30,26,16,${alpha})`;
    ctx.font = 'bold 12px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(h.name, xc, m.y(h.collarElev) - 8);
  }

  // 图签
  ctx.fillStyle = '#6b5f43';
  ctx.font = '12px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('数据来源: 60个钻孔分层 + 2条断层(演示真值)  |  层界线为数字化描图成果', W - mr, H - 30);

  return {
    dataUrl: canvas.toDataURL('image/png'),
    width: W,
    height: H,
    calibration: {
      pA: { x: ml, y: H - mb },
      pB: { x: W - mr, y: mt },
      sA: 0,
      zA: zLo,
      sB: L,
      zB: zHi
    }
  };
}

export type { SectionLine };
