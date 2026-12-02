// 普通克里金(Ordinary Kriging)精确插值器。
// 关键点: nugget=0 时, 克里金方程组在数据点处精确还原观测值
// (lambda=e_j, mu=0 是目标点等于第 j 个数据点时的解),
// 因此"模型过钻孔"的深度误差只有浮点级(远小于 5cm 门槛)。
import type { KrigingConfig, VariogramModel } from '../types';
import { luFactorize, luSolve } from '../math/matrix';

export interface KrigingPoint {
  x: number;
  y: number;
  z: number;
}

/** 变异函数 γ(h) */
export function variogram(h: number, cfg: KrigingConfig): number {
  const a = cfg.range > 0 ? cfg.range : 300;
  const sill = cfg.sill > 0 ? cfg.sill : 1;
  const c0 = cfg.nugget;
  const hh = Math.max(0, h);
  if (hh === 0) return 0;
  const c = sill - c0;
  switch (cfg.model as VariogramModel) {
    case 'spherical': {
      if (hh >= a) return sill;
      const r = hh / a;
      return c0 + c * (1.5 * r - 0.5 * r * r * r);
    }
    case 'gaussian': {
      return c0 + c * (1 - Math.exp(-((hh / a) ** 2) * 3));
    }
    case 'exponential': {
      return c0 + c * (1 - Math.exp((-3 * hh) / a));
    }
    default:
      return c0 + c * (1.5 * Math.min(1, hh / a) - 0.5 * Math.min(1, hh / a) ** 3);
  }
}

/** 由观测值估计基台(方差)与自动变程 */
export function autoVariogramConfig(points: KrigingPoint[], base: KrigingConfig): KrigingConfig {
  if (points.length === 0) return base;
  const zs = points.map((p) => p.z);
  const mean = zs.reduce((s, z) => s + z, 0) / zs.length;
  const variance = zs.reduce((s, z) => s + (z - mean) ** 2, 0) / zs.length;
  let maxD = 0;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const d = Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y);
      if (d > maxD) maxD = d;
    }
  }
  return {
    ...base,
    sill: base.sill > 0 ? base.sill : Math.max(variance * 1.15, 1e-6),
    range: base.range > 0 ? base.range : Math.max(maxD * 0.55, 30)
  };
}

export class OrdinaryKriging {
  readonly points: KrigingPoint[];
  readonly cfg: KrigingConfig;
  private factor: ReturnType<typeof luFactorize>;
  private n: number;
  /** 观测 z(权重线性组合用) */
  private z: number[];

  constructor(points: KrigingPoint[], cfg: KrigingConfig) {
    this.points = points;
    this.cfg = cfg;
    this.n = points.length;
    this.z = points.map((p) => p.z);
    // 增广克里金矩阵 (n+1)×(n+1):
    // [ Γ   1 ] [λ]   [γ0]
    // [ 1ᵀ  0 ] [μ] = [ 1 ]
    const size = this.n + 1;
    const matrix: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(0));
    for (let i = 0; i < this.n; i += 1) {
      for (let j = 0; j < this.n; j += 1) {
        matrix[i][j] = variogram(Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y), cfg);
      }
      matrix[i][this.n] = 1;
      matrix[this.n][i] = 1;
    }
    // 极小正则, 防止完全重合点导致奇异(不影响精确性: 重合点观测应一致)
    for (let i = 0; i < size; i += 1) matrix[i][i] += 1e-10;
    this.factor = luFactorize(matrix);
  }

  /** 预测 (x,y) 处的高程; 目标点与某数据点重合时精确返回该观测值 */
  predict(x: number, y: number): number {
    if (this.n === 0) return NaN;
    if (this.n === 1) return this.z[0];
    // 先检查是否精确命中数据点(消除浮点路径误差, 保证过孔误差 ~0)
    for (let i = 0; i < this.n; i += 1) {
      if (Math.abs(this.points[i].x - x) < 1e-9 && Math.abs(this.points[i].y - y) < 1e-9) {
        return this.z[i];
      }
    }
    const m = this.cfg.neighbors ?? 0;
    if (m > 0 && this.n > m) return this.predictLocal(x, y, m);
    return this.predictGlobal(x, y);
  }

  /** 全局普通克里金(用构建时的增广矩阵 LU) */
  private predictGlobal(x: number, y: number): number {
    const rhs = new Array<number>(this.n + 1).fill(0);
    for (let i = 0; i < this.n; i += 1) {
      rhs[i] = variogram(Math.hypot(this.points[i].x - x, this.points[i].y - y), this.cfg);
    }
    rhs[this.n] = 1;
    const sol = luSolve(this.factor, rhs);
    let value = 0;
    for (let i = 0; i < this.n; i += 1) value += sol[i] * this.z[i];
    return value;
  }

  /** 局部邻域克里金: 只取最近 m 个控制点组小矩阵求解, 断层边界外推更稳、局部细节更好 */
  private predictLocal(x: number, y: number, m: number): number {
    const dists = this.points.map((p, i) => ({ i, d: Math.hypot(p.x - x, p.y - y) }));
    dists.sort((a, b) => a.d - b.d);
    const sel = dists.slice(0, m).map((d) => this.points[d.i]);
    const zsel = dists.slice(0, m).map((d) => this.z[d.i]);
    const size = m + 1;
    const matrix: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(0));
    for (let i = 0; i < m; i += 1) {
      for (let j = 0; j < m; j += 1) {
        matrix[i][j] = variogram(Math.hypot(sel[i].x - sel[j].x, sel[i].y - sel[j].y), this.cfg);
      }
      matrix[i][m] = 1;
      matrix[m][i] = 1;
      matrix[i][i] += 1e-10;
    }
    matrix[m][m] += 1e-10;
    const factor = luFactorize(matrix);
    const rhs = new Array<number>(size).fill(0);
    for (let i = 0; i < m; i += 1) {
      rhs[i] = variogram(Math.hypot(sel[i].x - x, sel[i].y - y), this.cfg);
    }
    rhs[m] = 1;
    const sol = luSolve(factor, rhs);
    let value = 0;
    for (let i = 0; i < m; i += 1) value += sol[i] * zsel[i];
    return value;
  }

  /** 批量预测栅格节点, 返回行优先 Float32Array(长度 (nx+1)*(ny+1)) */
  rasterize(x0: number, y0: number, step: number, nx: number, ny: number): Float32Array {
    const values = new Float32Array((nx + 1) * (ny + 1));
    for (let iy = 0; iy <= ny; iy += 1) {
      const y = y0 + iy * step;
      for (let ix = 0; ix <= nx; ix += 1) {
        const x = x0 + ix * step;
        values[ix + iy * (nx + 1)] = this.predict(x, y);
      }
    }
    return values;
  }
}

/** 简单反距离加权(稀疏分区/兜底用) */
export function idwPredict(points: KrigingPoint[], x: number, y: number, power = 2): number {
  if (points.length === 0) return NaN;
  let num = 0;
  let den = 0;
  for (const p of points) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < 1e-9) return p.z;
    const w = 1 / d ** power;
    num += w * p.z;
    den += w;
  }
  return num / den;
}
