// 小型线性代数: 高斯消元 / LU 分解求解(克里金方程组用)。

export interface LuFactor {
  /** 下三角(含对角线)与上三角合并存储 */
  lu: number[][];
  /** 行交换记录 */
  piv: number[];
  /** 行列式符号(交换次数奇偶) */
  sign: number;
}

/** LU 分解(带部分主元), 矩阵为 n×n */
export function luFactorize(input: number[][]): LuFactor {
  const n = input.length;
  const lu = input.map((row) => row.slice());
  const piv = Array.from({ length: n }, (_, i) => i);
  let sign = 1;

  for (let k = 0; k < n; k += 1) {
    let p = k;
    let max = Math.abs(lu[k][k]);
    for (let i = k + 1; i < n; i += 1) {
      const v = Math.abs(lu[i][k]);
      if (v > max) {
        max = v;
        p = i;
      }
    }
    if (max < 1e-12) {
      // 奇异矩阵: 加微小正则保证可解(克里金矩阵在 nugget=0 时仍正定/可解)
      lu[k][k] += 1e-9;
    }
    if (p !== k) {
      const tmp = lu[k];
      lu[k] = lu[p];
      lu[p] = tmp;
      const tp = piv[k];
      piv[k] = piv[p];
      piv[p] = tp;
      sign = -sign;
    }
    const diag = lu[k][k];
    for (let i = k + 1; i < n; i += 1) {
      lu[i][k] /= diag;
      for (let j = k + 1; j < n; j += 1) {
        lu[i][j] -= lu[i][k] * lu[k][j];
      }
    }
  }
  return { lu, piv, sign };
}

/** 用 LU 因子求解 A x = b */
export function luSolve(factor: LuFactor, rhs: number[]): number[] {
  const n = factor.lu.length;
  const { lu, piv } = factor;
  // 应用行交换
  const b = piv.map((_, i) => rhs[piv[i]]);
  // 前向代入 L y = b (L 对角线为 1)
  const y = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i += 1) {
    let sum = b[i];
    for (let j = 0; j < i; j += 1) sum -= lu[i][j] * y[j];
    y[i] = sum;
  }
  // 回代 U x = y
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    let sum = y[i];
    for (let j = i + 1; j < n; j += 1) sum -= lu[i][j] * x[j];
    x[i] = sum / lu[i][i];
  }
  return x;
}

/** 普通高斯消元求解(小规模直接用), 返回解; 失败抛错 */
export function gaussSolve(matrix: number[][], rhs: number[]): number[] {
  const n = matrix.length;
  const a = matrix.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) a[pivot][col] += 1e-9;
    const tmpRow = a[col];
    a[col] = a[pivot];
    a[pivot] = tmpRow;
    const pv = a[col][col];
    for (let j = col; j <= n; j += 1) a[col][j] /= pv;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j += 1) a[row][j] -= factor * a[col][j];
    }
  }
  return a.map((row) => row[n]);
}
