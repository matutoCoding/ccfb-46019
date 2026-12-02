// 平面几何: 线段求交、射线与矩形求交、折线延长、点在多边形内、投影等。
import type { Pt, ProjectExtent } from '../types';

export function pt(x: number, y: number): Pt {
  return { x, y };
}

export function add(a: Pt, b: Pt): Pt {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Pt, b: Pt): Pt {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(a: Pt, s: number): Pt {
  return { x: a.x * s, y: a.y * s };
}

export function length(a: Pt): number {
  return Math.hypot(a.x, a.y);
}

export function normalize(a: Pt): Pt {
  const l = Math.hypot(a.x, a.y) || 1;
  return { x: a.x / l, y: a.y / l };
}

/** 叉积 (b-a) × (p-a) */
export function cross(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
}

export interface SegmentHit {
  /** 在线段 p1->p2 上的参数 t ∈ [0,1] */
  t: number;
  /** 在线段 p3->p4 上的参数 u ∈ [0,1] */
  u: number;
  point: Pt;
}

/** 两线段求交(含端点), 平行/不相交返回 null */
export function segmentIntersection(p1: Pt, p2: Pt, p3: Pt, p4: Pt): SegmentHit | null {
  const rX = p2.x - p1.x;
  const rY = p2.y - p1.y;
  const sX = p4.x - p3.x;
  const sY = p4.y - p3.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-12) return null;
  const qpX = p3.x - p1.x;
  const qpY = p3.y - p1.y;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  const eps = 1e-9;
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;
  const tc = Math.min(1, Math.max(0, t));
  return { t: tc, u, point: { x: p1.x + rX * tc, y: p1.y + rY * tc } };
}

/**
 * 从 origin 沿 dir(单位向量) 的射线与轴对齐矩形边界的交点。
 * 用于把断层迹线两端延长到项目范围边界, 使折线把矩形完整切成两侧。
 */
export function rayRectHit(origin: Pt, dir: Pt, ext: ProjectExtent): Pt | null {
  let best: Pt | null = null;
  let bestT = Infinity;
  const consider = (t: number, p: Pt) => {
    if (t > 1e-9 && t < bestT) {
      bestT = t;
      best = p;
    }
  };
  if (Math.abs(dir.x) > 1e-12) {
    for (const bx of [ext.xmin, ext.xmax]) {
      const t = (bx - origin.x) / dir.x;
      const y = origin.y + dir.y * t;
      if (y >= ext.ymin - 1e-9 && y <= ext.ymax + 1e-9) consider(t, { x: bx, y });
    }
  }
  if (Math.abs(dir.y) > 1e-12) {
    for (const by of [ext.ymin, ext.ymax]) {
      const t = (by - origin.y) / dir.y;
      const x = origin.x + dir.x * t;
      if (x >= ext.xmin - 1e-9 && x <= ext.xmax + 1e-9) consider(t, { x, y: by });
    }
  }
  return best;
}

/** 把折线首尾沿端段方向延长到矩形边界, 返回延长后的折线(含两个边界端点) */
export function extendTraceToBounds(trace: Pt[], ext: ProjectExtent): Pt[] {
  if (trace.length < 2) return trace.slice();
  const first = trace[0];
  const second = trace[1];
  const last = trace[trace.length - 1];
  const prev = trace[trace.length - 2];

  const backDir = normalize(sub(first, second)); // 首端向外
  const startHit = rayRectHit(first, backDir, ext) ?? first;
  const fwdDir = normalize(sub(last, prev)); // 末端向外
  const endHit = rayRectHit(last, fwdDir, ext) ?? last;

  return [startHit, ...trace.map((p) => ({ ...p })), endHit];
}

/** 射线法判断点是否在闭合多边形内(边界点算内) */
export function pointInPolygon(p: Pt, ring: Pt[]): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    const intersect =
      (a.y > p.y) !== (b.y > p.y) &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y || 1e-12) + a.x;
    if (intersect) inside = !inside;
  }
  // 边界判定
  for (let i = 0; i < n; i += 1) {
    if (pointOnSegment(p, ring[i], ring[(i + 1) % n])) return true;
  }
  return inside;
}

export function pointOnSegment(p: Pt, a: Pt, b: Pt, tol = 1e-7): boolean {
  const d = Math.abs(cross(a.x, a.y, b.x, b.y, p.x, p.y));
  if (d > tol * Math.max(1, length(sub(b, a)))) return false;
  return (
    p.x >= Math.min(a.x, b.x) - tol &&
    p.x <= Math.max(a.x, b.x) + tol &&
    p.y >= Math.min(a.y, b.y) - tol &&
    p.y <= Math.max(a.y, b.y) + tol
  );
}

/** 点到线段的最近点与参数 t */
export function projectToSegment(p: Pt, a: Pt, b: Pt): { point: Pt; t: number; distance: number } {
  const ab = sub(b, a);
  const l2 = ab.x * ab.x + ab.y * ab.y;
  const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / l2));
  const point = { x: a.x + ab.x * t, y: a.y + ab.y * t };
  return { point, t, distance: Math.hypot(p.x - point.x, p.y - point.y) };
}

/** 折线总长 */
export function polylineLength(points: Pt[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += length(sub(points[i], points[i - 1]));
  return total;
}

/** 沿折线按累计距离取点(超出范围取端点) */
export function pointAtDistance(points: Pt[], s: number): Pt {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0];
  let remain = Math.max(0, s);
  for (let i = 1; i < points.length; i += 1) {
    const seg = length(sub(points[i], points[i - 1]));
    if (remain <= seg) {
      const t = seg < 1e-12 ? 0 : remain / seg;
      return {
        x: points[i - 1].x + (points[i].x - points[i - 1].x) * t,
        y: points[i - 1].y + (points[i].y - points[i - 1].y) * t
      };
    }
    remain -= seg;
  }
  return points[points.length - 1];
}

/** 矩形周长上, 从 q0 到 q1 沿指定方向的弧上采样点(用于构造分区多边形) */
export function rectangleArc(ext: ProjectExtent, q0: Pt, q1: Pt, clockwise: boolean): Pt[] {
  // 矩形角点按逆时针(数学坐标 y 向上): 左下 -> 右下 -> 右上 -> 左上
  const corners: Pt[] = [
    { x: ext.xmin, y: ext.ymin },
    { x: ext.xmax, y: ext.ymin },
    { x: ext.xmax, y: ext.ymax },
    { x: ext.xmin, y: ext.ymax }
  ];
  // 把边界点吸附到所在边, 并计算周长位置
  const perimeterPos = (p: Pt): number => {
    const { xmin, xmax, ymin, ymax } = ext;
    const eps = 1e-6;
    const W = xmax - xmin;
    const H = ymax - ymin;
    if (Math.abs(p.y - ymin) <= eps) return p.x - xmin; // 底边 0..W(左->右)
    if (Math.abs(p.x - xmax) <= eps) return W + (p.y - ymin); // 右边 W..W+H(下->上)
    if (Math.abs(p.y - ymax) <= eps) return W + H + (xmax - p.x); // 顶边 W+H..2W+H(右->左)
    return 2 * W + H + (ymax - p.y); // 左边 2W+H..2(W+H)(上->下)
  };
  const W = ext.xmax - ext.xmin;
  const H = ext.ymax - ext.ymin;
  const P = 2 * (W + H);
  let p0 = perimeterPos(q0) % P;
  let p1 = perimeterPos(q1) % P;
  if (!clockwise) {
    // 逆时针方向 = 周长位置递增(上述定义就是逆时针遍历)
    if (p1 <= p0 + 1e-9) p1 += P;
    const out: Pt[] = [];
    const steps = Math.max(2, Math.ceil((p1 - p0) / Math.max(W, H) * 4));
    for (let i = 1; i < steps; i += 1) {
      const pos = p0 + ((p1 - p0) * i) / steps;
      out.push(perimeterPoint(ext, pos % P, corners));
    }
    return out;
  }
  // 顺时针 = 位置递减
  if (p1 >= p0 - 1e-9) p1 -= P;
  const span = p0 - p1;
  const out: Pt[] = [];
  const steps = Math.max(2, Math.ceil(span / Math.max(W, H) * 4));
  for (let i = 1; i < steps; i += 1) {
    const pos = p0 - (span * i) / steps;
    out.push(perimeterPoint(ext, ((pos % P) + P) % P, corners));
  }
  return out;
}

function perimeterPoint(ext: ProjectExtent, pos: number, corners: Pt[]): Pt {
  const W = ext.xmax - ext.xmin;
  const H = ext.ymax - ext.ymin;
  if (pos <= W) return { x: ext.xmin + pos, y: ext.ymin };
  if (pos <= W + H) return { x: ext.xmax, y: ext.ymin + (pos - W) };
  if (pos <= 2 * W + H) return { x: ext.xmax - (pos - W - H), y: ext.ymax };
  return { x: ext.xmin, y: ext.ymax - (pos - 2 * W - H) };
}

/** 方位角(度, 0=北/+y, 顺时针)转平面方向向量 */
export function azimuthToDir(azimuthDeg: number): Pt {
  const a = (azimuthDeg * Math.PI) / 180;
  return { x: Math.sin(a), y: Math.cos(a) };
}
