// 模型过钻孔精度校验: 用构建出的模型在每个钻孔坐标处反算各分层深度,
// 与钻孔原始分层深度逐项比较。精确克里金 + 零块金下误差为浮点级。
import type { Borehole, BoreholeFidelity } from '../types';
import type { GeologicalModel } from './model';

export interface FidelityResult {
  reports: BoreholeFidelity[];
  maxErr: number;
  meanErr: number;
  totalContacts: number;
  pass: boolean;
  threshold: number;
}

export const BOREHOLE_ACCURACY_THRESHOLD_M = 0.05; // 5cm

export function evaluateFidelity(model: GeologicalModel, holes: Borehole[]): FidelityResult {
  const reports: BoreholeFidelity[] = [];
  let maxErr = 0;
  let sumErr = 0;
  let totalContacts = 0;

  for (const h of holes) {
    let holeMax = -1;
    let holeSum = 0;
    let holeCount = 0;
    let worstContact = '-';
    const check = (k: number, observedZ: number, label: string) => {
      const predZ = model.evalHorizon(k, h.x, h.y);
      if (!Number.isFinite(predZ)) return;
      // 高程误差 == 深度误差(孔口高程相同)
      const err = Math.abs(predZ - observedZ);
      holeCount += 1;
      holeSum += err;
      totalContacts += 1;
      sumErr += err;
      if (err > holeMax) {
        holeMax = err;
        worstContact = `${h.name} ${label}`;
      }
      if (err > maxErr) maxErr = err;
    };

    // 孔口/地表 H0
    check(0, h.collarElev, '孔口');
    for (const iv of h.intervals) {
      const j = model.layerOrderById.get(iv.layerId);
      if (j === undefined) continue;
      check(j, h.collarElev - iv.topDepth, `${model.layers[j]?.code ?? iv.layerId} 顶深${iv.topDepth.toFixed(2)}m`);
      check(j + 1, h.collarElev - iv.bottomDepth, `${model.layers[j]?.code ?? iv.layerId} 底深${iv.bottomDepth.toFixed(2)}m`);
    }

    reports.push({
      boreholeId: h.id,
      name: h.name,
      maxDepthErr: holeMax,
      meanDepthErr: holeCount > 0 ? holeSum / holeCount : 0,
      contactCount: holeCount,
      worstContact
    });
  }

  return {
    reports: reports.sort((a, b) => b.maxDepthErr - a.maxDepthErr),
    maxErr,
    meanErr: totalContacts > 0 ? sumErr / totalContacts : 0,
    totalContacts,
    pass: maxErr < BOREHOLE_ACCURACY_THRESHOLD_M,
    threshold: BOREHOLE_ACCURACY_THRESHOLD_M
  };
}
