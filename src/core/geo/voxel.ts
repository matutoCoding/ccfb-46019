// 体素化: 把层面模型离散为规则体素栅格, 每个体素记录所属地层序号(0..L-1),
// 空气/模型基底以下为 0 之外的特殊值 255? 这里用 data: Uint8Array,
// 0 = 模型外(空气或基底以下), 1..L = 地层 order+1。
// 体素法同时用于三维体素渲染与体积交叉校核。
import type { VoxelConfig } from '../types';
import type { GeologicalModel } from './model';
import { bilinearGrid } from '../rng';

export interface VoxelGrid {
  nx: number;
  ny: number;
  nz: number;
  sx: number;
  sy: number;
  sz: number;
  x0: number;
  y0: number;
  z0: number;
  /** 长度 nx*ny*nz, 索引 ix + iy*nx + iz*nx*ny; 值 0 或 layerIndex+1 */
  data: Uint8Array;
  layerCount: number;
  /** 每个地层的体素计数 */
  counts: number[];
}

export function voxelize(model: GeologicalModel, cfg: VoxelConfig): VoxelGrid {
  const ext = model.extent;
  const sx = cfg.stepX > 0 ? cfg.stepX : 6;
  const sy = cfg.stepY > 0 ? cfg.stepY : 6;
  const sz = cfg.stepZ > 0 ? cfg.stepZ : 3;
  const nx = Math.max(1, Math.round((ext.xmax - ext.xmin) / sx));
  const ny = Math.max(1, Math.round((ext.ymax - ext.ymin) / sy));
  // z 方向覆盖整个范围
  const nz = Math.max(1, Math.round((ext.zmax - ext.zmin) / sz));
  const x0 = ext.xmin;
  const y0 = ext.ymin;
  const z0 = ext.zmin;
  const data = new Uint8Array(nx * ny * nz);
  const counts = new Array<number>(model.layers.length).fill(0);
  const L = model.layers.length;
  const strideXY = nx * ny;

  // 每列先双线性采样全部层面高程, 再沿 z 判定
  const zSurf = new Array<number>(L + 1);
  for (let iy = 0; iy < ny; iy += 1) {
    const cy = y0 + (iy + 0.5) * sy;
    for (let ix = 0; ix < nx; ix += 1) {
      const cx = x0 + (ix + 0.5) * sx;
      for (let k = 0; k <= L; k += 1) {
        zSurf[k] = bilinearGrid(model.horizons[k], model.gridNx, model.gridNy, model.gridStep, model.gridX0, model.gridY0, cx, cy);
      }
      for (let iz = 0; iz < nz; iz += 1) {
        const cz = z0 + (iz + 0.5) * sz;
        let layer = 0; // 0 = 外部
        // H[k] 高程随 k 递减; 层 j 满足 H[j+1] <= cz <= H[j]
        for (let j = 0; j < L; j += 1) {
          const top = zSurf[j];
          const bot = zSurf[j + 1];
          const hi = Math.max(top, bot);
          const lo = Math.min(top, bot);
          if (cz <= hi + sz * 0.25 && cz >= lo - sz * 0.25) {
            // 用中心严格判定为主, 容差仅用于边界体素
            if (cz <= top && cz >= bot - 1e-6) {
              layer = j + 1;
              break;
            }
          }
        }
        if (layer > 0) {
          data[ix + iy * nx + iz * strideXY] = layer;
          counts[layer - 1] += 1;
        }
      }
    }
  }
  return { nx, ny, nz, sx, sy, sz, x0, y0, z0, data, layerCount: L, counts };
}

/** 体素法体积(m³) */
export function voxelVolumes(vox: VoxelGrid): Map<string, number> {
  const map = new Map<string, number>();
  // layerId 由调用方通过 model.layers 映射; 这里返回按 order 的数组更直接
  return map;
}

export function voxelVolumeByOrder(vox: VoxelGrid): number[] {
  const cell = vox.sx * vox.sy * vox.sz;
  return vox.counts.map((c) => c * cell);
}
