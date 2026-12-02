// 三维地质模型构建:
// 1) 从钻孔分层(+剖面描线控制点)抽取各标准层面 H[k] 的观测点;
// 2) 用断层分类器把控制点分到断层块, 每个 (层面, 分区) 独立做普通克里金
//    —— 断层两侧分开算, 层面在断层处天然不连续;
// 3) 栅格化全部层面(节点按所在分区取对应克里金面), 供 WebGL/体积/体素/切片复用;
// 4) 提供 evalHorizon / evalAllHorizons 精确查询(过孔误差浮点级)。
import type {
  Borehole,
  LayerDef,
  Project,
  Section
} from '../types';
import { FaultClassifier } from './faults';
import { OrdinaryKriging, autoVariogramConfig, idwPredict, type KrigingPoint } from './kriging';
import { bilinearGrid, clamp } from '../rng';

export interface HorizonEntry {
  signature: string;
  key: string;
  points: KrigingPoint[];
  kriging: OrdinaryKriging | null;
  /** 无分区数据时的全局兜底预测器 */
  fallback: OrdinaryKriging | null;
  mode: 'kriging' | 'constant' | 'global-fallback';
}

export interface GeologicalModel {
  projectId: string;
  layers: LayerDef[];
  layerOrderById: Map<string, number>;
  faults: Project['faults'];
  extent: Project['extent'];
  gridStep: number;
  gridNx: number;
  gridNy: number;
  gridX0: number;
  gridY0: number;
  /** horizons[k] 为 H[k] 栅格高程, 长度 (nx+1)*(ny+1), k=0..layers.length */
  horizons: Float32Array[];
  classifier: FaultClassifier;
  signatureList: string[];
  sigIndex: Map<string, number>;
  /** key = `${k}#${signature}` */
  entries: Map<string, HorizonEntry>;
  /** 每个层面的全局克里金(兜底/统计用) */
  globalKriging: (OrdinaryKriging | null)[];
  controlCounts: { horizon: number; signature: string; count: number; source: string }[];
  warnings: string[];
  buildMs: number;
  /** 按 (层面, 分区签名) 评估 */
  evalForSignature(k: number, signature: string, x: number, y: number): number;
  /** 按点所在分区评估单个层面 */
  evalHorizon(k: number, x: number, y: number): number;
  /** 评估该点全部层面高程 */
  evalAllHorizons(x: number, y: number): number[];
  /** 双线性采样栅格层面(体素/快速查询用) */
  sampleGrid(k: number, x: number, y: number): number;
}

export interface BuildModelOptions {
  /** 剖面描线是否作为控制点(默认读取 section.boundaries.includeInModel) */
  useSectionControls?: boolean;
  /** 栅格步长覆盖 */
  gridStep?: number;
}

interface Contact {
  k: number;
  x: number;
  y: number;
  z: number;
  source: string;
}

/** 从钻孔抽取每个标准层面的唯一观测(每孔每层界一个点) */
export function extractBoreholeContacts(holes: Borehole[], layers: LayerDef[]): Contact[] {
  const orderOf = new Map(layers.map((l, i) => [l.id, i]));
  const contacts: Contact[] = [];
  for (const h of holes) {
    // depthObs[k] = H[k] 在该孔的孔口以下深度
    const depthObs = new Array<number | undefined>(layers.length + 1).fill(undefined);
    depthObs[0] = 0; // 地表 = 孔口
    const ivs = h.intervals
      .filter((iv) => orderOf.has(iv.layerId))
      .slice()
      .sort((a, b) => a.topDepth - b.topDepth);
    for (const iv of ivs) {
      const j = orderOf.get(iv.layerId)!;
      if (depthObs[j] === undefined) depthObs[j] = iv.topDepth;
      if (depthObs[j + 1] === undefined) depthObs[j + 1] = iv.bottomDepth;
    }
    for (let k = 0; k <= layers.length; k += 1) {
      const d = depthObs[k];
      if (d === undefined) continue;
      contacts.push({ k, x: h.x, y: h.y, z: h.collarElev - d, source: `borehole:${h.name}` });
    }
  }
  return contacts;
}

/** 把剖面描线点(局部 s,z)转成项目坐标控制点; 沿 s 抽稀到至少 minSpacing, 控制矩阵规模 */
export function extractSectionContacts(sections: Section[], layers: LayerDef[], minSpacing = 12): Contact[] {
  const contacts: Contact[] = [];
  for (const sec of sections) {
    for (const b of sec.boundaries) {
      if (!b.includeInModel) continue;
      const k = clamp(b.horizonIndex, 0, layers.length);
      const { a, b: bb } = sec.line;
      const dx = bb.x - a.x;
      const dy = bb.y - a.y;
      const L = Math.hypot(dx, dy) || 1;
      const ux = dx / L;
      const uy = dy / L;
      let lastS = -Infinity;
      for (const p of b.points) {
        if (p.s - lastS < minSpacing) continue; // 抽稀
        lastS = p.s;
        contacts.push({
          k,
          x: a.x + ux * p.s,
          y: a.y + uy * p.s,
          z: p.z,
          source: `section:${sec.name}:${b.label ?? k}`
        });
      }
      // 保证终点也入选
      const last = b.points[b.points.length - 1];
      if (last && b.points.length > 0 && last.s - lastS >= 0.5) {
        contacts.push({
          k,
          x: a.x + ux * last.s,
          y: a.y + uy * last.s,
          z: last.z,
          source: `section:${sec.name}:${b.label ?? k}-end`
        });
      }
    }
  }
  return contacts;
}

export function buildModel(project: Project, boreholes: Borehole[], sections: Section[] = [], opts: BuildModelOptions = {}): GeologicalModel {
  const t0 = nowMs();
  const layers = project.layers.slice().sort((a, b) => a.order - b.order);
  const L = layers.length;
  const ext = project.extent;
  const gridStep = opts.gridStep ?? project.kriging.gridStep ?? 5;
  const warnings: string[] = [];

  if (layers.length === 0) throw new Error('地层层序为空, 请先在"地层层序"页定义地层');
  if (boreholes.length === 0) throw new Error('没有钻孔数据, 请先在"钻孔"页导入或生成演示数据');

  const classifier = new FaultClassifier(project.faults, ext);

  const contacts = [
    ...extractBoreholeContacts(boreholes, layers),
    ...(opts.useSectionControls === false ? [] : extractSectionContacts(sections, layers))
  ];

  // 分区签名表(用全部控制点位置 + 范围四角保证覆盖)
  const probePoints: { x: number; y: number }[] = [
    ...contacts.map((c) => ({ x: c.x, y: c.y })),
    { x: ext.xmin, y: ext.ymin },
    { x: ext.xmax, y: ext.ymin },
    { x: ext.xmax, y: ext.ymax },
    { x: ext.xmin, y: ext.ymax }
  ];
  const signatureList = classifier.allSignatures(probePoints);
  const sigIndex = new Map(signatureList.map((s, i) => [s, i]));

  // 自动变程(全局尺度)
  const allPts: KrigingPoint[] = contacts.map((c) => ({ x: c.x, y: c.y, z: c.z }));
  const autoCfg = autoVariogramConfig(allPts, project.kriging);
  const krigingCfg = { ...project.kriging, range: autoCfg.range };

  const entries = new Map<string, HorizonEntry>();
  const globalKriging: (OrdinaryKriging | null)[] = [];
  const controlCounts: GeologicalModel['controlCounts'] = [];

  for (let k = 0; k <= L; k += 1) {
    const kContacts = contacts.filter((c) => c.k === k);
    const globalPts: KrigingPoint[] = kContacts.map((c) => ({ x: c.x, y: c.y, z: c.z }));
    let globalKr: OrdinaryKriging | null = null;
    if (globalPts.length >= 2) {
      const cfgK = autoVariogramConfig(globalPts, krigingCfg);
      globalKr = new OrdinaryKriging(globalPts, cfgK);
    } else if (globalPts.length === 1) {
      globalKr = new OrdinaryKriging(globalPts, { ...krigingCfg, sill: 1 });
    }
    globalKriging[k] = globalKr;

    for (const sig of signatureList) {
      const pts = kContacts
        .filter((c) => classifier.signature({ x: c.x, y: c.y }) === sig)
        .map((c) => ({ x: c.x, y: c.y, z: c.z }));
      const key = `${k}#${sig}`;
      controlCounts.push({ horizon: k, signature: sig, count: pts.length, source: 'borehole+section' });
      if (pts.length === 0) {
        entries.set(key, { signature: sig, key, points: [], kriging: null, fallback: globalKr, mode: 'global-fallback' });
        warnings.push(`层面H${k}在断层块${sig}内无控制点, 已用全区克里金兜底(断层两侧分离效果在该块减弱)`);
      } else if (pts.length === 1) {
        entries.set(key, {
          signature: sig,
          key,
          points: pts,
          kriging: new OrdinaryKriging(pts, { ...krigingCfg, sill: Math.max(1, krigingCfg.sill || 1) }),
          fallback: globalKr,
          mode: 'constant'
        });
      } else {
        const cfgK = autoVariogramConfig(pts, krigingCfg);
        entries.set(key, { signature: sig, key, points: pts, kriging: new OrdinaryKriging(pts, cfgK), fallback: globalKr, mode: 'kriging' });
      }
    }
  }

  // 栅格
  const gridNx = Math.max(1, Math.round((ext.xmax - ext.xmin) / gridStep));
  const gridNy = Math.max(1, Math.round((ext.ymax - ext.ymin) / gridStep));
  const gridX0 = ext.xmin;
  const gridY0 = ext.ymin;
  const nodeCount = (gridNx + 1) * (gridNy + 1);
  const nodeSig = new Int16Array(nodeCount);
  for (let iy = 0; iy <= gridNy; iy += 1) {
    for (let ix = 0; ix <= gridNx; ix += 1) {
      const x = gridX0 + ix * gridStep;
      const y = gridY0 + iy * gridStep;
      nodeSig[ix + iy * (gridNx + 1)] = sigIndex.get(classifier.signature({ x, y })) ?? 0;
    }
  }

  const horizons: Float32Array[] = [];
  for (let k = 0; k <= L; k += 1) {
    const arr = new Float32Array(nodeCount);
    for (let iy = 0; iy <= gridNy; iy += 1) {
      for (let ix = 0; ix <= gridNx; ix += 1) {
        const idx = ix + iy * (gridNx + 1);
        const x = gridX0 + ix * gridStep;
        const y = gridY0 + iy * gridStep;
        const sig = signatureList[nodeSig[idx]] ?? signatureList[0];
        arr[idx] = evalEntry(entries.get(`${k}#${sig}`), k, sig, x, y);
      }
    }
    horizons.push(arr);
  }

  const model: GeologicalModel = {
    projectId: project.id,
    layers,
    layerOrderById: new Map(layers.map((l, i) => [l.id, i])),
    faults: project.faults,
    extent: ext,
    gridStep,
    gridNx,
    gridNy,
    gridX0,
    gridY0,
    horizons,
    classifier,
    signatureList,
    sigIndex,
    entries,
    globalKriging,
    controlCounts,
    warnings: Array.from(new Set(warnings)),
    buildMs: nowMs() - t0,
    evalForSignature(k, signature, x, y) {
      return evalEntry(entries.get(`${k}#${signature}`), k, signature, x, y);
    },
    evalHorizon(k, x, y) {
      const sig = classifier.signature({ x, y });
      return evalEntry(entries.get(`${k}#${sig}`), k, sig, x, y);
    },
    evalAllHorizons(x, y) {
      const sig = classifier.signature({ x, y });
      const out = new Array<number>(L + 1);
      for (let k = 0; k <= L; k += 1) out[k] = evalEntry(entries.get(`${k}#${sig}`), k, sig, x, y);
      return out;
    },
    sampleGrid(k, x, y) {
      return bilinearGrid(horizons[k], gridNx, gridNy, gridStep, gridX0, gridY0, x, y);
    }
  };
  return model;
}

function evalEntry(entry: HorizonEntry | undefined, _k: number, _sig: string, x: number, y: number): number {
  if (!entry) return NaN;
  if (entry.kriging) return entry.kriging.predict(x, y);
  if (entry.fallback) return entry.fallback.predict(x, y);
  return idwPredict(entry.points, x, y);
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}
