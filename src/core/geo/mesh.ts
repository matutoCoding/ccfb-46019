// 由核心模型生成 WebGL 可用的几何数据(不依赖 WebGL/DOM, 也供 OBJ 导出复用)。
// 坐标约定: 地质坐标 (x=东, y=北, z=高程m) -> GL 坐标 (X=x, Y=z, Z=y),
// 即把高程放到 WebGL 的竖直 Y 轴。
import type { Borehole, Fault, ProjectExtent, SectionLine } from '../types';
import type { GeologicalModel } from './model';
import type { VoxelGrid } from './voxel';

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  uvs?: Float32Array;
}

export interface LineData {
  positions: Float32Array;
  colors?: Float32Array;
}

export function hexToRgb01(hex: string): [number, number, number] {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  if (Number.isNaN(n)) return [0.8, 0.8, 0.8];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

type V3 = [number, number, number];

/** 地质坐标 -> GL 坐标 */
function G(x: number, z: number, y: number): V3 {
  return [x, z, y];
}

class MeshBuilder {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  private vcount = 0;

  vertex(p: V3, n: V3, c: [number, number, number], uv?: [number, number]): number {
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    this.col.push(c[0], c[1], c[2]);
    if (uv) this.uv.push(uv[0], uv[1]);
    else if (this.uv.length > 0 || this.vcount > 0) this.uv.push(0, 0);
    const id = this.vcount;
    this.vcount += 1;
    return id;
  }

  quad(a: number, b: number, c: number, d: number) {
    this.idx.push(a, b, c, a, c, d);
  }

  build(withUv = false): MeshData {
    const m: MeshData = {
      positions: new Float32Array(this.pos),
      normals: new Float32Array(this.nor),
      colors: new Float32Array(this.col),
      indices: new Uint32Array(this.idx)
    };
    if (withUv || this.uv.length === this.vcount * 2) m.uvs = new Float32Array(this.uv);
    return m;
  }
}

function normalize3(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** 圆柱(或多段柱) Add 到 builder; p0/p1 为 GL 坐标 */
function addCylinder(
  mb: MeshBuilder,
  p0: V3,
  p1: V3,
  radius: number,
  seg: number,
  color: [number, number, number]
) {
  const axis: V3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-6) return;
  const w: V3 = [axis[0] / len, axis[1] / len, axis[2] / len];
  // 构造垂直于 w 的基 u,v
  const ref: V3 = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize3([
    w[1] * ref[2] - w[2] * ref[1],
    w[2] * ref[0] - w[0] * ref[2],
    w[0] * ref[1] - w[1] * ref[0]
  ]);
  const v: V3 = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  const ring0: number[] = [];
  const ring1: number[] = [];
  for (let i = 0; i <= seg; i += 1) {
    const ang = (i / seg) * Math.PI * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const n: V3 = [u[0] * ca + v[0] * sa, u[1] * ca + v[1] * sa, u[2] * ca + v[2] * sa];
    const q0: V3 = [p0[0] + n[0] * radius, p0[1] + n[1] * radius, p0[2] + n[2] * radius];
    const q1: V3 = [p1[0] + n[0] * radius, p1[1] + n[1] * radius, p1[2] + n[2] * radius];
    ring0.push(mb.vertex(q0, n, color));
    ring1.push(mb.vertex(q1, n, color));
  }
  for (let i = 0; i < seg; i += 1) {
    mb.quad(ring0[i], ring0[i + 1], ring1[i + 1], ring1[i]);
  }
}

function addSphere(mb: MeshBuilder, center: V3, radius: number, seg: number, rings: number, color: [number, number, number]) {
  const grid: number[][] = [];
  for (let r = 0; r <= rings; r += 1) {
    const phi = (r / rings) * Math.PI;
    const row: number[] = [];
    for (let s = 0; s <= seg; s += 1) {
      const theta = (s / seg) * Math.PI * 2;
      const n: V3 = [Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)];
      const p: V3 = [center[0] + n[0] * radius, center[1] + n[1] * radius, center[2] + n[2] * radius];
      row.push(mb.vertex(p, n, color));
    }
    grid.push(row);
  }
  for (let r = 0; r < rings; r += 1) {
    for (let s = 0; s < seg; s += 1) {
      mb.quad(grid[r][s], grid[r][s + 1], grid[r + 1][s + 1], grid[r + 1][s]);
    }
  }
}

/**
 * 第 j 层的网格实体: 顶面 H[j](带渐变法线) + 范围四周边壁条带 +
 * 最下层的基底盖面 H[L]。每个层面只在其所属层 mesh 中出现一次, 无重复面/z-fight。
 */
export function buildLayerMesh(model: GeologicalModel, j: number): MeshData {
  const mb = new MeshBuilder();
  const layer = model.layers[j];
  const color = hexToRgb01(layer.color);
  const { gridNx: nx, gridNy: ny, gridStep: g, gridX0: x0, gridY0: y0 } = model;
  const stride = nx + 1;
  const top = model.horizons[j];
  const bot = model.horizons[j + 1];

  const zAt = (arr: Float32Array, ix: number, iy: number) => arr[Math.max(0, Math.min(nx, ix)) + Math.max(0, Math.min(ny, iy)) * stride];

  // 顶面
  const topIdx: number[][] = [];
  for (let iy = 0; iy <= ny; iy += 1) {
    const row: number[] = [];
    const y = y0 + iy * g;
    for (let ix = 0; ix <= nx; ix += 1) {
      const x = x0 + ix * g;
      const z = top[ix + iy * stride];
      const dzdx = (zAt(top, ix + 1, iy) - zAt(top, ix - 1, iy)) / (2 * g);
      const dzdy = (zAt(top, ix, iy + 1) - zAt(top, ix, iy - 1)) / (2 * g);
      // 地质法向 (-dzdx, -dzdy, 1) -> GL (nx, nz, ny)
      const n = normalize3([-dzdx, 1, -dzdy]);
      row.push(mb.vertex(G(x, z, y), n, color));
    }
    topIdx.push(row);
  }
  for (let iy = 0; iy < ny; iy += 1) {
    for (let ix = 0; ix < nx; ix += 1) {
      mb.quad(topIdx[iy][ix], topIdx[iy][ix + 1], topIdx[iy + 1][ix + 1], topIdx[iy + 1][ix]);
    }
  }

  // 四周边壁: 沿网格边界把 H[j] 与 H[j+1] 连成条带
  const addWallEdge = (edge: 'xmin' | 'xmax' | 'ymin' | 'ymax') => {
    const count = edge === 'xmin' || edge === 'xmax' ? ny : nx;
    for (let i = 0; i < count; i += 1) {
      let ix0 = 0, iy0 = 0, ix1 = 0, iy1 = 0;
      let nGeo: V3;
      if (edge === 'xmin') {
        ix0 = ix1 = 0; iy0 = i; iy1 = i + 1; nGeo = [-1, 0, 0];
      } else if (edge === 'xmax') {
        ix0 = ix1 = nx; iy0 = i; iy1 = i + 1; nGeo = [1, 0, 0];
      } else if (edge === 'ymin') {
        iy0 = iy1 = 0; ix0 = i; ix1 = i + 1; nGeo = [0, -1, 0];
      } else {
        iy0 = iy1 = ny; ix0 = i; ix1 = i + 1; nGeo = [0, 1, 0];
      }
      const xA = x0 + ix0 * g, yA = y0 + iy0 * g;
      const xB = x0 + ix1 * g, yB = y0 + iy1 * g;
      const zTA = top[ix0 + iy0 * stride];
      const zTB = top[ix1 + iy1 * stride];
      const zBA = bot[ix0 + iy0 * stride];
      const zBB = bot[ix1 + iy1 * stride];
      const nGl: V3 = [nGeo[0], nGeo[2], nGeo[1]];
      const a = mb.vertex(G(xA, zTA, yA), nGl, color);
      const b = mb.vertex(G(xB, zTB, yB), nGl, color);
      const c = mb.vertex(G(xB, zBB, yB), nGl, color);
      const d = mb.vertex(G(xA, zBA, yA), nGl, color);
      mb.quad(a, b, c, d);
    }
  };
  addWallEdge('xmin');
  addWallEdge('xmax');
  addWallEdge('ymin');
  addWallEdge('ymax');

  // 最下层基底盖面(朝下)
  if (j === model.layers.length - 1) {
    const botIdx: number[][] = [];
    for (let iy = 0; iy <= ny; iy += 1) {
      const row: number[] = [];
      const y = y0 + iy * g;
      for (let ix = 0; ix <= nx; ix += 1) {
        const x = x0 + ix * g;
        const z = bot[ix + iy * stride];
        const dzdx = (zAt(bot, ix + 1, iy) - zAt(bot, ix - 1, iy)) / (2 * g);
        const dzdy = (zAt(bot, ix, iy + 1) - zAt(bot, ix, iy - 1)) / (2 * g);
        const n = normalize3([dzdx, -1, dzdy]); // 地质 (dzdx, dzdy, -1)  swizzle
        row.push(mb.vertex(G(x, z, y), n, color));
      }
      botIdx.push(row);
    }
    for (let iy = 0; iy < ny; iy += 1) {
      for (let ix = 0; ix < nx; ix += 1) {
        mb.quad(botIdx[iy][ix], botIdx[iy + 1][ix], botIdx[iy + 1][ix + 1], botIdx[iy][ix + 1]);
      }
    }
  }
  return mb.build();
}

/** 体素外壳网格: 只输出与"空体素"相邻的面, 颜色取体素所属地层 */
export function buildVoxelMesh(vox: VoxelGrid, model: GeologicalModel, hiddenLayers: Set<number> = new Set()): MeshData {
  const mb = new MeshBuilder();
  const { nx, ny, nz, sx, sy, sz, x0, y0, z0, data } = vox;
  const strideXY = nx * ny;
  const colors = model.layers.map((l) => hexToRgb01(l.color));

  const occupied = (ix: number, iy: number, iz: number): number => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) return 0;
    return data[ix + iy * nx + iz * strideXY];
  };

  // 6 个面: 方向 -> 角点偏移(体素局部 0/1) 与法向(GL 坐标)
  const faces: {
    n: V3;
    corners: [number, number, number][];
    neighbor: [number, number, number];
  }[] = [
    { n: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], neighbor: [1, 0, 0] }, // +x (东)
    { n: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], neighbor: [-1, 0, 0] }, // -x
    { n: [0, 1, 0], corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], neighbor: [0, 1, 0] }, // +z 高程顶
    { n: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], neighbor: [0, -1, 0] }, // -z 底
    { n: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], neighbor: [0, 0, 1] }, // +y 北 (GL Z)
    { n: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], neighbor: [0, 0, -1] } // -y 南
  ];

  for (let iz = 0; iz < nz; iz += 1) {
    for (let iy = 0; iy < ny; iy += 1) {
      for (let ix = 0; ix < nx; ix += 1) {
        const layerCode = occupied(ix, iy, iz);
        if (layerCode === 0) continue;
        const j = layerCode - 1;
        if (hiddenLayers.has(j)) continue;
        // 按体素坐标做确定性明度抖动, 让离散体素的方块感可读
        const hsh = Math.sin(ix * 12.9898 + iy * 78.233 + iz * 37.719) * 43758.5453;
        const shade = 0.85 + 0.28 * (hsh - Math.floor(hsh));
        const baseColor = colors[j] ?? [0.8, 0.8, 0.8];
        const color: [number, number, number] = [
          Math.min(1, baseColor[0] * shade),
          Math.min(1, baseColor[1] * shade),
          Math.min(1, baseColor[2] * shade)
        ];
        const bx = x0 + ix * sx;
        const by = y0 + iy * sy; // 地质 y(北)
        const bz = z0 + iz * sz; // 高程
        for (const f of faces) {
          const nb = occupied(ix + f.neighbor[0], iy + f.neighbor[1], iz + f.neighbor[2]);
          // 邻居为空(模型外) 或 邻居属于被隐藏层 -> 出面
          if (nb !== 0 && !(hiddenLayers.has(nb - 1))) continue;
          const ids: number[] = [];
          for (const c of f.corners) {
            // 角点 (cx, cy地质, cz高程) -> GL (x=bx+cx*sx, Y=bz+cz*sz, Z=by+cy*sy)
            ids.push(mb.vertex(G(bx + c[0] * sx, bz + c[2] * sz, by + c[1] * sy), f.n, color));
          }
          mb.quad(ids[0], ids[1], ids[2], ids[3]);
        }
      }
    }
  }
  return mb.build();
}

/** 全部钻孔的分层柱状(彩色圆柱段) + 孔口标记球 */
export function buildBoreholeMesh(holes: Borehole[], model: GeologicalModel, radius = 2.4): MeshData {
  const mb = new MeshBuilder();
  const white: [number, number, number] = [0.95, 0.97, 1];
  for (const h of holes) {
    for (const iv of h.intervals) {
      const j = model.layerOrderById.get(iv.layerId);
      const color: [number, number, number] = j !== undefined ? hexToRgb01(model.layers[j].color) : [0.7, 0.7, 0.7];
      const zTop = h.collarElev - iv.topDepth;
      const zBot = h.collarElev - iv.bottomDepth;
      addCylinder(mb, G(h.x, zTop, h.y), G(h.x, zBot, h.y), radius, 7, color);
    }
    addSphere(mb, G(h.x, h.collarElev + 1.5, h.y), radius * 2.1, 8, 5, white);
  }
  return mb.build();
}

/** 断层面(倾斜条带, 半透明由材质控制) */
export function buildFaultPlaneMesh(fault: Fault, model: GeologicalModel): MeshData {
  const mb = new MeshBuilder();
  const color = hexToRgb01(fault.color);
  const fi = model.faults.findIndex((f) => f.id === fault.id);
  const center = { x: (model.extent.xmin + model.extent.xmax) / 2, y: (model.extent.ymin + model.extent.ymax) / 2 };
  // 与分类器一致的延长分界折线
  const trace = model.classifier.sideInfo(center)[fi]?.boundary ?? fault.trace;
  const dipAz = (fault.dipDirection * Math.PI) / 180;
  const dipX = Math.sin(dipAz);
  const dipY = Math.cos(dipAz);
  const dipTan = Math.tan((fault.dipAngle * Math.PI) / 180);
  // 断层面下延到模型基底界面(最下层 H[L] 的最低高程)附近, 避免穿出地质体
  const baseArr = model.horizons[model.layers.length];
  let zBase = Infinity;
  for (let i = 0; i < baseArr.length; i += 1) if (baseArr[i] < zBase) zBase = baseArr[i];
  const zBottom = Number.isFinite(zBase) ? zBase - 6 : model.extent.zmin + 4;

  const topPts: V3[] = [];
  const botPts: V3[] = [];
  for (const p of trace) {
    const zTop = model.sampleGrid(0, p.x, p.y) + 1.5;
    topPts.push(G(p.x, zTop, p.y));
    const span = Math.max(10, zTop - zBottom);
    const shift = span / Math.max(0.2, dipTan);
    botPts.push(G(p.x + dipX * shift, zBottom, p.y + dipY * shift));
  }
  for (let i = 0; i < trace.length - 1; i += 1) {
    // 平面法向: 条带走向 × 倾斜方向
    const t: V3 = [topPts[i + 1][0] - topPts[i][0], 0, topPts[i + 1][2] - topPts[i][2]];
    const d: V3 = [botPts[i][0] - topPts[i][0], botPts[i][1] - topPts[i][1], botPts[i][2] - topPts[i][2]];
    const n = normalize3([
      t[1] * d[2] - t[2] * d[1],
      t[2] * d[0] - t[0] * d[2],
      t[0] * d[1] - t[1] * d[0]
    ]);
    const a = mb.vertex(topPts[i], n, color);
    const b = mb.vertex(topPts[i + 1], n, color);
    const c = mb.vertex(botPts[i + 1], n, color);
    const dd = mb.vertex(botPts[i], n, color);
    mb.quad(a, b, c, dd);
  }
  return mb.build();
}

function faultsIndex(model: GeologicalModel, faultId: string): number {
  return Math.max(0, model.faults.findIndex((f) => f.id === faultId));
}

/** 断层地表迹线粗管 */
export function buildFaultTraceMesh(fault: Fault, model: GeologicalModel): MeshData {
  const mb = new MeshBuilder();
  const color = hexToRgb01(fault.color);
  const fi = model.faults.findIndex((f) => f.id === fault.id);
  const center = { x: (model.extent.xmin + model.extent.xmax) / 2, y: (model.extent.ymin + model.extent.ymax) / 2 };
  const trace = model.classifier.sideInfo(center)[fi]?.boundary ?? fault.trace;
  for (let i = 0; i < trace.length - 1; i += 1) {
    const p0 = trace[i];
    const p1 = trace[i + 1];
    const z0 = model.sampleGrid(0, p0.x, p0.y) + 1.2;
    const z1 = model.sampleGrid(0, p1.x, p1.y) + 1.2;
    addCylinder(mb, G(p0.x, z0, p0.y), G(p1.x, z1, p1.y), 2.2, 6, color);
  }
  return mb.build();
}

/** 剖面展示平面(带 UV, 贴图为剖面 2D 画布); zLo/zHi 为贴图对应的高程范围 */
export function buildSectionPlaneMesh(line: SectionLine, zLo: number, zHi: number): MeshData {
  const mb = new MeshBuilder();
  const a = line.a;
  const b = line.b;
  // UV: u 沿剖面 0->1, v 高程 zLo->zHi (画布 y 向下, 贴图上传时 UNPACK_FLIP_Y 处理)
  const n: V3 = [0, 0, 1]; // 朝向无关(关闭背面剔除/双面光照)
  const v00 = mb.vertex(G(a.x, zLo, a.y), n, [1, 1, 1], [0, 0]);
  const v10 = mb.vertex(G(b.x, zLo, b.y), n, [1, 1, 1], [1, 0]);
  const v11 = mb.vertex(G(b.x, zHi, b.y), n, [1, 1, 1], [1, 1]);
  const v01 = mb.vertex(G(a.x, zHi, a.y), n, [1, 1, 1], [0, 1]);
  mb.quad(v00, v10, v11, v01);
  return mb.build(true);
}

/** 项目范围包围盒线框 + 地面网格线(LineData, gl.LINES) */
export function buildExtentLines(ext: ProjectExtent, gridSpacing = 100): LineData {
  const pos: number[] = [];
  const { xmin, xmax, ymin, ymax, zmin, zmax } = ext;
  const line = (x1: number, z1: number, y1: number, x2: number, z2: number, y2: number) => {
    pos.push(x1, z1, y1, x2, z2, y2);
  };
  // 包围盒 12 条边
  const corners: V3[] = [
    [xmin, zmin, ymin], [xmax, zmin, ymin], [xmax, zmin, ymax], [xmin, zmin, ymax],
    [xmin, zmax, ymin], [xmax, zmax, ymin], [xmax, zmax, ymax], [xmin, zmax, ymax]
  ];
  const edges: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (const [i, j] of edges) line(...corners[i], ...corners[j]);
  // 底部参考网格(在 zmin 平面上, 提供空间尺度感)
  for (let x = Math.ceil(xmin / gridSpacing) * gridSpacing; x <= xmax; x += gridSpacing) {
    line(x, zmin, ymin, x, zmin, ymax);
  }
  for (let y = Math.ceil(ymin / gridSpacing) * gridSpacing; y <= ymax; y += gridSpacing) {
    line(xmin, zmin, y, xmax, zmin, y);
  }
  return { positions: new Float32Array(pos) };
}

/** 剥层截平面(水平) */
export function buildClipPlaneMesh(ext: ProjectExtent, z: number): MeshData {
  const mb = new MeshBuilder();
  const c: [number, number, number] = [0.35, 0.85, 0.95];
  const n: V3 = [0, 1, 0];
  const a = mb.vertex(G(ext.xmin, z, ext.ymin), n, c);
  const b = mb.vertex(G(ext.xmax, z, ext.ymin), n, c);
  const cc = mb.vertex(G(ext.xmax, z, ext.ymax), n, c);
  const d = mb.vertex(G(ext.xmin, z, ext.ymax), n, c);
  mb.quad(a, b, cc, d);
  return mb.build();
}
