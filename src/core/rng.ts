// 确定性随机数与小工具(演示数据可复现, 测试可重复)。

/** mulberry32 伪随机数生成器 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 平滑阶跃, t 会被 clamp 到 [0,1] */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.sqrt(dist2(ax, ay, bx, by));
}

/** 确定性 id(不要用 Date.now/Math.random 参与数据身份, 保证演示数据稳定) */
let idCounter = 0;
export function uid(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter.toString(36)}-${(0xffff & (idCounter * 2654435761)).toString(36)}`;
}

export function round(v: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** 线性插值取数组(行优先)双线性 */
export function bilinearGrid(
  values: ArrayLike<number>,
  nx: number,
  ny: number,
  step: number,
  x0: number,
  y0: number,
  x: number,
  y: number
): number {
  const gx = (x - x0) / step;
  const gy = (y - y0) / step;
  const ix = clamp(Math.floor(gx), 0, nx - 1);
  const iy = clamp(Math.floor(gy), 0, ny - 1);
  const tx = clamp(gx - ix, 0, 1);
  const ty = clamp(gy - iy, 0, 1);
  const i00 = ix + iy * (nx + 1);
  const i10 = i00 + 1;
  const i01 = i00 + (nx + 1);
  const i11 = i01 + 1;
  const v00 = values[i00];
  const v10 = values[i10];
  const v01 = values[i01];
  const v11 = values[i11];
  return lerp(lerp(v00, v10, tx), lerp(v01, v11, tx), ty);
}
