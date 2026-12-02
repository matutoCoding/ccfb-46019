// 断层分区: 把每条断层迹线延长到项目范围边界, 用"延长折线 + 矩形边界弧"
// 围成两个多边形, 从而把研究区分成若干断层块(region)。
// 一个点的分区签名 = 对每条断层取左右侧比特, 两条断层交叉时自然形成 4 个块。
import type { Fault, ProjectExtent, Pt } from '../types';
import {
  extendTraceToBounds,
  pointInPolygon,
  rectangleArc,
  segmentIntersection,
  sub,
  length,
  normalize
} from './geometry';

export interface FaultRegion {
  /** 分区签名, 如 "01" (第 i 位 = 第 i 条断层的侧别) */
  key: string;
  /** 每条断层对应的侧别 0/1 */
  sides: number[];
  /** 该分区的代表多边形(用于地图绘制/裁剪) */
  polygons: Pt[][];
}

export interface FaultSideInfo {
  faultIndex: number;
  faultId: string;
  name: string;
  /** 延长后的完整分界折线(边界到边界) */
  boundary: Pt[];
  /** 点所在侧别: 0 / 1 */
  side: number;
  /** 有符号距离(沿折线走向叉积归一化), 正=走向左侧 */
  signedDistance: number;
}

/** 单条断层把矩形切成的两个环(每个环 = 延长折线 + 矩形上的一段弧, 顺序闭合) */
export function faultRings(fault: Fault, ext: ProjectExtent): { ringA: Pt[]; ringB: Pt[]; boundary: Pt[] } {
  const boundary = extendTraceToBounds(fault.trace, ext);
  const q0 = boundary[0];
  const q1 = boundary[boundary.length - 1];
  // 矩形逆时针弧 q0 -> q1(经过的矩形边由位置决定)
  const arcCCW = rectangleArc(ext, q0, q1, false);
  // 矩形顺时针弧 q0 -> q1(另一条绕法)
  const arcCW = rectangleArc(ext, q0, q1, true);
  // ringA: 边界 q0->q1, 再接逆时针弧的反向(q1->q0), 顺序闭合
  const ringA: Pt[] = [...boundary, ...arcCCW.slice().reverse()];
  // ringB: 顺时针弧 q0->q1, 再接反向边界 q1->q0, 顺序闭合
  const ringB: Pt[] = [...arcCW, ...boundary.slice().reverse()];
  return { ringA, ringB, boundary };
}

export class FaultClassifier {
  readonly faults: Fault[];
  readonly ext: ProjectExtent;
  /** 每条断层的两个环与边界折线 */
  private rings: { ringA: Pt[]; ringB: Pt[]; boundary: Pt[]; fault: Fault }[];

  constructor(faults: Fault[], ext: ProjectExtent) {
    this.faults = faults;
    this.ext = ext;
    this.rings = faults.map((f) => ({ ...faultRings(f, ext), fault: f }));
  }

  /** 点对某条断层的侧别(0 = ringA 内, 1 = ringB 内) */
  sideOf(faultIndex: number, p: Pt): number {
    const r = this.rings[faultIndex];
    if (pointInPolygon(p, r.ringA)) return 0;
    return 1;
  }

  /** 分区签名 */
  signature(p: Pt): string {
    return this.rings.map((_, i) => String(this.sideOf(i, p))).join('');
  }

  /** 分区签名 -> 侧别数组 */
  sidesOf(p: Pt): number[] {
    return this.rings.map((_, i) => this.sideOf(i, p));
  }

  /** 点相对各断层的详细信息(含到迹线的有符号距离) */
  sideInfo(p: Pt): FaultSideInfo[] {
    return this.rings.map((r, i) => {
      // 找最近段计算有符号距离(以延长折线走向为准)
      let best = Infinity;
      let signed = 0;
      for (let s = 0; s < r.boundary.length - 1; s += 1) {
        const a = r.boundary[s];
        const b = r.boundary[s + 1];
        const ab = sub(b, a);
        const segLen = length(ab);
        if (segLen < 1e-9) continue;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / (segLen * segLen)));
        const q = { x: a.x + ab.x * t, y: a.y + ab.y * t };
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < best) {
          best = d;
          // 叉积 (b-a)×(p-a) > 0 表示点在走向左侧
          const cross = ab.x * (p.y - a.y) - ab.y * (p.x - a.x);
          signed = cross / segLen;
        }
      }
      return {
        faultIndex: i,
        faultId: r.fault.id,
        name: r.fault.name,
        boundary: r.boundary,
        side: this.sideOf(i, p),
        signedDistance: signed
      };
    });
  }

  /** 所有出现过的分区签名(按签名排序) */
  allSignatures(points: Pt[]): string[] {
    const set = new Set<string>();
    for (const p of points) set.add(this.signature(p));
    return Array.from(set).sort();
  }

  /**
   * 求直线段 a->b 与所有断层分界折线的交点(沿段参数 t 排序)。
   * 用于剖面切过断层时插入精确的跳变点。
   */
  crossings(a: Pt, b: Pt): { faultIndex: number; faultId: string; name: string; t: number; point: Pt; beforeSig: string; afterSig: string }[] {
    const hits: { faultIndex: number; faultId: string; name: string; t: number; point: Pt }[] = [];
    this.rings.forEach((r, fi) => {
      for (let i = 0; i < r.boundary.length - 1; i += 1) {
        const hit = segmentIntersection(a, b, r.boundary[i], r.boundary[i + 1]);
        if (hit) {
          // 去重(折点处相邻段可能重复命中)
          if (!hits.some((h) => h.faultIndex === fi && Math.abs(h.t - hit.t) < 1e-6)) {
            hits.push({ faultIndex: fi, faultId: r.fault.id, name: r.fault.name, t: hit.t, point: hit.point });
          }
        }
      }
    });
    hits.sort((h1, h2) => h1.t - h2.t);
    // 计算每段交点前后的签名
    return hits.map((h, idx) => {
      const before = { x: a.x + (b.x - a.x) * Math.max(0, h.t - 1e-4), y: a.y + (b.y - a.y) * Math.max(0, h.t - 1e-4) };
      const after = { x: a.x + (b.x - a.x) * Math.min(1, h.t + 1e-4), y: a.y + (b.y - a.y) * Math.min(1, h.t + 1e-4) };
      return { ...h, beforeSig: this.signature(before), afterSig: this.signature(after) };
    });
  }

  /** 断层平面在三维中的方向(倾向矢量, 水平分量) */
  dipDirectionVector(faultIndex: number): Pt {
    const f = this.faults[faultIndex];
    const az = (f.dipDirection * Math.PI) / 180;
    return normalize({ x: Math.sin(az), y: Math.cos(az) });
  }
}
