// 任意直线剖面切片: 沿剖面线密集采样模型层面, 在断层交点处生成
// 同 s 不同高程的"跳变对", 使剖面里断层错动锐利可见; 同时投影钻孔、
// 生成虚拟钻孔柱状图。整个过程只做少量克里金查询, 目标 <1s。
import type { Borehole, SectionLine } from '../types';
import type { GeologicalModel } from './model';

export interface ProfileSample {
  /** 沿剖面线距离 m */
  s: number;
  x: number;
  y: number;
  /** 该段所属断层分区签名 */
  sig: string;
  /** 各层面高程 z[k] */
  z: number[];
  /** 若该点是断层跳变对的一侧, 标记断层名 */
  jumpMark?: string;
}

export interface ProfileCrossing {
  faultIndex: number;
  faultId: string;
  name: string;
  s: number;
  x: number;
  y: number;
  /** 各层面在断层两侧的高程差(after-before), k=0..L */
  jumpByHorizon: number[];
  /** 基岩界面(H>=3 或按数据)的最大错距 */
  maxJump: number;
}

export interface ProjectedHole {
  hole: Borehole;
  /** 投影到剖面线的距离 s */
  s: number;
  /** 到剖面线的垂直偏距(有符号) */
  lateral: number;
}

export interface SectionProfile {
  line: SectionLine;
  length: number;
  samples: ProfileSample[];
  crossings: ProfileCrossing[];
  holes: ProjectedHole[];
  /** 构建耗时 ms */
  elapsedMs: number;
  sampleStep: number;
}

export interface SliceOptions {
  /** 采样步长 m, 默认 2 */
  sampleStep?: number;
  /** 钻孔投影缓冲距离 m, 默认 80 */
  holeBuffer?: number;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}

export function buildSectionProfile(model: GeologicalModel, line: SectionLine, opts: SliceOptions = {}): SectionProfile {
  const t0 = nowMs();
  const step = opts.sampleStep ?? 2;
  const L = model.layers.length;
  const a = line.a;
  const b = line.b;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  // 法向量(左侧)
  const nx = -uy;
  const ny = ux;

  // 断层交点(沿 t 排序)
  const crossingsRaw = model.classifier.crossings(a, b);
  const crossStations = crossingsRaw.map((c) => ({ s: c.t * length, c }));

  // 关键桩号: 0, 各断层交点, 终点
  const critical = [0, ...crossStations.map((c) => c.s), length].sort((p, q) => p - q);
  // 合并过近的关键桩
  const crit: number[] = [];
  for (const s of critical) {
    if (crit.length === 0 || Math.abs(s - crit[crit.length - 1]) > 0.5) crit.push(s);
  }
  if (crit[crit.length - 1] < length - 1e-6) crit.push(length);

  const samples: ProfileSample[] = [];
  const crossings: ProfileCrossing[] = [];

  for (let seg = 0; seg < crit.length - 1; seg += 1) {
    const s0 = crit[seg];
    const s1 = crit[seg + 1];
    const segLen = s1 - s0;
    // 段中点决定该段分区(段内无断层)
    const smid = (s0 + s1) / 2;
    const pmid = pointAt(a, ux, uy, smid);
    const sig = model.classifier.signature(pmid);
    const nSub = Math.max(1, Math.ceil(segLen / step));
    for (let i = 0; i <= nSub; i += 1) {
      // 每段包含端点; 相邻段在交点处都会生成端点 -> 同 s 双样本(跳变)
      const s = s0 + (segLen * i) / nSub;
      const p = pointAt(a, ux, uy, s);
      const z: number[] = new Array(L + 1);
      for (let k = 0; k <= L; k += 1) z[k] = model.evalForSignature(k, sig, p.x, p.y);
      samples.push({ s, x: p.x, y: p.y, sig, z });
    }
  }

  // 交点信息 + 两侧错距
  for (const cs of crossStations) {
    const s = cs.s;
    const p = cs.c.point;
    const before = pointAt(a, ux, uy, Math.max(0, s - 1.5));
    const after = pointAt(a, ux, uy, Math.min(length, s + 1.5));
    const sigBefore = model.classifier.signature(before);
    const sigAfter = model.classifier.signature(after);
    const jumpByHorizon: number[] = [];
    let maxJump = 0;
    for (let k = 0; k <= L; k += 1) {
      const zBefore = model.evalForSignature(k, sigBefore, p.x, p.y);
      const zAfter = model.evalForSignature(k, sigAfter, p.x, p.y);
      const jmp = zAfter - zBefore;
      jumpByHorizon.push(jmp);
      if (Math.abs(jmp) > maxJump) maxJump = Math.abs(jmp);
    }
    crossings.push({
      faultIndex: cs.c.faultIndex,
      faultId: cs.c.faultId,
      name: cs.c.name,
      s,
      x: p.x,
      y: p.y,
      jumpByHorizon,
      maxJump
    });
    // 给交点处的两个样本打标(便于渲染器高亮)
    for (const smp of samples) {
      if (Math.abs(smp.s - s) < step * 0.6) {
        smp.jumpMark = cs.c.name;
      }
    }
  }

  // 钻孔投影由 buildSectionProfileWithHoles 补充
  const elapsedMs = nowMs() - t0;
  return { line, length, samples, crossings, holes: [], elapsedMs, sampleStep: step };
}

/** 带钻孔投影的剖面构建(页面/验收用这个) */
export function buildSectionProfileWithHoles(
  model: GeologicalModel,
  holes: Borehole[],
  line: SectionLine,
  opts: SliceOptions = {}
): SectionProfile {
  const profile = buildSectionProfile(model, line, opts);
  const buffer = opts.holeBuffer ?? 80;
  const a = line.a;
  const b = line.b;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const nx = -uy;
  const ny = ux;
  for (const h of holes) {
    const rx = h.x - a.x;
    const ry = h.y - a.y;
    const s = rx * ux + ry * uy;
    const lateral = rx * nx + ry * ny;
    if (s >= -buffer && s <= length + buffer && Math.abs(lateral) <= buffer) {
      profile.holes.push({ hole: h, s: Math.max(0, Math.min(length, s)), lateral });
    }
  }
  profile.holes.sort((p, q) => p.s - q.s);
  // 重新计时包含投影(投影很快)
  return profile;
}

function pointAt(a: { x: number; y: number }, ux: number, uy: number, s: number) {
  return { x: a.x + ux * s, y: a.y + uy * s };
}

export interface VirtualLayerRow {
  layerIndex: number;
  layerId: string;
  code: string;
  name: string;
  lithology: string;
  color: string;
  topDepth: number;
  bottomDepth: number;
  thickness: number;
  present: boolean;
}

export interface VirtualColumn {
  x: number;
  y: number;
  collarElev: number;
  s?: number;
  rows: VirtualLayerRow[];
  /** 模型给出的各层面高程 */
  horizonZ: number[];
}

/** 在任意 (x,y) 生成虚拟钻孔柱状图(直接查模型层面) */
export function virtualBorehole(model: GeologicalModel, x: number, y: number, s?: number): VirtualColumn {
  const z = model.evalAllHorizons(x, y);
  const collar = z[0];
  const rows: VirtualLayerRow[] = model.layers.map((layer, j) => {
    const topDepth = collar - z[j];
    const bottomDepth = collar - z[j + 1];
    const thickness = z[j] - z[j + 1];
    return {
      layerIndex: j,
      layerId: layer.id,
      code: layer.code,
      name: layer.name,
      lithology: layer.lithology,
      color: layer.color,
      topDepth: Math.max(0, topDepth),
      bottomDepth: Math.max(topDepth, bottomDepth),
      thickness: Math.max(0, thickness),
      present: thickness > 0.05
    };
  });
  return { x, y, collarElev: collar, s, rows, horizonZ: z };
}

/** 在剖面桩号 s 处生成虚拟钻孔 */
export function virtualBoreholeAtSection(model: GeologicalModel, profile: SectionProfile, s: number): VirtualColumn {
  const a = profile.line.a;
  const b = profile.line.b;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = profile.length || 1;
  const x = a.x + (dx / L) * s;
  const y = a.y + (dy / L) * s;
  return virtualBorehole(model, x, y, s);
}
