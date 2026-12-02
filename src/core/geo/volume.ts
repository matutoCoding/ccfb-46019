// 每层体积: 用层面栅格做梯形积分(主结果), 体素计数做交叉校核。
import type { LayerVolume } from '../types';
import type { GeologicalModel } from './model';

export interface VolumeResult {
  volumes: LayerVolume[];
  totalVolumeM3: number;
  totalVoxelVolumeM3: number;
}

/** 栅格梯形法计算各层体积与平均厚度 */
export function computeVolumes(model: GeologicalModel, voxelVolumes?: Map<string, number>): VolumeResult {
  const { gridNx: nx, gridNy: ny, gridStep: g, horizons, layers } = model;
  const cellArea = g * g;
  const stride = nx + 1;
  const volumes: LayerVolume[] = [];
  let total = 0;
  let totalVoxel = 0;

  for (let j = 0; j < layers.length; j += 1) {
    const top = horizons[j];
    const bot = horizons[j + 1];
    let volume = 0;
    let areaCells = 0;
    let thicknessSum = 0;
    for (let iy = 0; iy < ny; iy += 1) {
      for (let ix = 0; ix < nx; ix += 1) {
        const i00 = ix + iy * stride;
        const i10 = i00 + 1;
        const i01 = i00 + stride;
        const i11 = i01 + 1;
        const t00 = Math.max(0, top[i00] - bot[i00]);
        const t10 = Math.max(0, top[i10] - bot[i10]);
        const t01 = Math.max(0, top[i01] - bot[i01]);
        const t11 = Math.max(0, top[i11] - bot[i11]);
        const meanT = (t00 + t10 + t01 + t11) / 4;
        volume += cellArea * meanT;
        if (meanT > 0.05) {
          areaCells += 1;
          thicknessSum += meanT;
        }
      }
    }
    const area = areaCells * cellArea;
    const vv = voxelVolumes?.get(layers[j].id);
    if (vv !== undefined) totalVoxel += vv;
    total += volume;
    volumes.push({
      layerId: layers[j].id,
      code: layers[j].code,
      name: layers[j].name,
      color: layers[j].color,
      volumeM3: volume,
      meanThickness: area > 0 ? thicknessSum / areaCells : 0,
      areaM2: area,
      voxelVolumeM3: vv
    });
  }
  return { volumes, totalVolumeM3: total, totalVoxelVolumeM3: totalVoxel };
}

/** 体积格式化(亿 m³ / 万 m³) */
export function formatVolume(m3: number): string {
  if (m3 >= 1e8) return `${(m3 / 1e8).toFixed(3)} 亿m³`;
  if (m3 >= 1e4) return `${(m3 / 1e4).toFixed(2)} 万m³`;
  return `${m3.toFixed(0)} m³`;
}
