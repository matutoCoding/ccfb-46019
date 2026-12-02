// 演示数据: 60 个钻孔(10×6 抖动网格) + 2 条交叉断层 + 6 层地层(含尖灭/缺失)。
// 全部数据由确定性解析"真值场"生成, 钻孔分层深度直接取自真值层面,
// 因此既可以验证"模型过孔"(克里金精确还原观测), 也可以对照真值检查插值质量。
import type { Borehole, LayerDef, Project, Section, SectionBoundary } from '../types';
import { mulberry32, round, smoothstep } from '../rng';
import { FaultClassifier } from '../geo/faults';
import { sub, length, normalize } from '../geo/geometry';

export const DEMO_PROJECT_ID = 'demo-project-46019';
export const DEMO_SECTION_ID = 'demo-section-46019';
export const DEMO_SECTION_NAME = 'A-A′ 综合地质剖面(演示)';
export const DEMO_SEED = 20261203;
const DEMO_NOW = 1733000000000;

export const DEMO_EXTENT = { xmin: 0, xmax: 1200, ymin: 0, ymax: 900, zmin: -150, zmax: 100 };

export function demoLayers(): LayerDef[] {
  return [
    { id: 'L0', code: 'Qml', name: '素填土', lithology: '松散素填土,含少量碎石', color: '#c9a15a', age: 'Q4', order: 0, pinchout: true, missing: false, remark: '全场分布,厚度变化大' },
    { id: 'L1', code: 'Qal1', name: '粉质黏土', lithology: '可塑-硬塑粉质黏土', color: '#b07d4f', age: 'Q3-4', order: 1, pinchout: false, missing: false },
    { id: 'L2', code: 'Qal2', name: '细砂层', lithology: '中密-密实细砂,饱和', color: '#e7d38c', age: 'Q3', order: 2, pinchout: true, missing: true, remark: '东南侧尖灭' },
    { id: 'L3', code: 'K1j1', name: '强风化砂岩', lithology: '强风化砂岩,岩体破碎', color: '#9c7b63', age: 'K1', order: 3, pinchout: false, missing: false },
    { id: 'L4', code: 'K1j2', name: '中风化砂岩', lithology: '中风化砂岩,节理裂隙发育', color: '#7f90a3', age: 'K1', order: 4, pinchout: false, missing: false },
    { id: 'L5', code: 'K1g', name: '微风化花岗岩', lithology: '微风化花岗岩,块状结构', color: '#6d7480', age: 'K1', order: 5, pinchout: false, missing: false }
  ];
}

export function demoFaults(): Project['faults'] {
  return [
    {
      id: 'F1',
      projectId: DEMO_PROJECT_ID,
      name: 'F1断层(NNW向正断层)',
      // NNW 走向, 切穿全场
      trace: [
        { x: 420, y: 40 },
        { x: 475, y: 180 },
        { x: 560, y: 360 },
        { x: 605, y: 540 },
        { x: 645, y: 720 },
        { x: 690, y: 860 }
      ],
      dipDirection: 108, // 倾向 NWW? 方位角108 = 东偏南, 即向东倾
      dipAngle: 72,
      throw: 14,
      downSide: 'left',
      color: '#e05252',
      remark: '垂直断距约14m, 错开白垩系基岩界面, 被第四系覆盖'
    },
    {
      id: 'F2',
      projectId: DEMO_PROJECT_ID,
      name: 'F2断层(近EW向正断层)',
      // 近 EW 走向, 与 F1 在 (518,279) 附近交叉
      trace: [
        { x: 30, y: 252 },
        { x: 200, y: 275 },
        { x: 420, y: 262 },
        { x: 640, y: 300 },
        { x: 860, y: 282 },
        { x: 1170, y: 312 }
      ],
      dipDirection: 178, // 近正南倾
      dipAngle: 68,
      throw: 9,
      downSide: 'right',
      color: '#f08a3c',
      remark: '垂直断距约9m, 与F1相交形成4个断块'
    }
  ];
}

/** 演示剖面线: 西北 -> 东南, 依次穿过 F1、F2 和 L2 尖灭区 */
export const DEMO_SECTION_LINE = {
  a: { x: 120, y: 700 },
  b: { x: 1080, y: 180 }
};

export function createDemoProject(): Project {
  return {
    id: DEMO_PROJECT_ID,
    name: '示范工程·某园区三维地质建模(60孔2断层)',
    description: '内置 60 个钻孔、2 条交叉断层、6 层地层(含细砂层东南尖灭)的可复现演示数据。',
    createdAt: DEMO_NOW,
    updatedAt: DEMO_NOW,
    crs: { kind: 'local', name: '地方独立坐标系(单位:米)', unit: 'm', remark: '演示数据使用局部平面坐标, 高程为假定高程' },
    extent: DEMO_EXTENT,
    kriging: { model: 'spherical', range: 360, sill: 0, nugget: 0, gridStep: 6, neighbors: 12 },
    voxel: { stepX: 6, stepY: 6, stepZ: 3 },
    layers: demoLayers(),
    faults: demoFaults(),
    seed: DEMO_SEED
  };
}

// ---------- 解析真值场 ----------

function groundH0(x: number, y: number): number {
  return (
    44 +
    5 * Math.sin(x / 240 + 0.7) +
    3.5 * Math.cos(y / 190) +
    2.2 * Math.sin((x + 0.6 * y) / 130) -
    0.006 * (y - 450)
  );
}

/** 第 j 层(0 起)的真厚度, 不含断层错动 */
export function trueThickness(j: number, x: number, y: number): number {
  switch (j) {
    case 0:
      return Math.max(0.6, 2.4 + 1.1 * Math.sin(x / 180) * Math.cos(y / 200) + 0.5 * Math.sin((x + y) / 90));
    case 1:
      return Math.max(3, 8.5 + 3.2 * Math.sin(x / 300 + 1.3) * Math.cos(y / 260) + 1.4 * Math.sin((x - y) / 170));
    case 2: {
      // 细砂层: 东南方向尖灭
      const raw = 15 * (0.5 + 0.5 * Math.sin(x / 200 + y / 260 + 2.0));
      const pinchMask = smoothstep(650, 950, x) * (1 - smoothstep(150, 330, y));
      return Math.max(0, raw * (1 - pinchMask * 1.08));
    }
    case 3:
      return Math.max(9, 17 + 4.5 * Math.sin(x / 280) * Math.cos(y / 240 + 0.4) + 2 * Math.sin((x + y) / 200));
    case 4:
      return Math.max(16, 29 + 7 * Math.sin((x + y) / 320) + 3.5 * Math.cos(x / 210 + 0.3));
    case 5:
      return Math.max(30, 42 + 6 * Math.sin(x / 350 + 1) * Math.cos(y / 300));
    default:
      return 30;
  }
}

export interface TruthSampler {
  classifier: FaultClassifier;
  /** 每条断层"下降盘"对应的分区比特 */
  downBits: number[];
  /** 真值层面 H[k] 高程, k=0..6 */
  horizon(k: number, x: number, y: number): number;
  /** 真值某点各层厚度 */
  thickness(j: number, x: number, y: number): number;
}

export function createTruthSampler(project: Project): TruthSampler {
  const classifier = new FaultClassifier(project.faults, project.extent);
  const downBits = project.faults.map((f, fi) => {
    const tr = f.trace;
    const m = Math.floor(tr.length / 2);
    const p0 = tr[Math.max(0, m - 1)];
    const p1 = tr[Math.min(tr.length - 1, m + 1)];
    const dir = normalize(sub(p1, p0));
    const leftNormal = { x: -dir.y, y: dir.x }; // 走向左侧法向
    const mid = tr[m];
    const q = { x: mid.x + leftNormal.x * 40, y: mid.y + leftNormal.y * 40 };
    const leftBit = classifier.sideOf(fi, q);
    return f.downSide === 'left' ? leftBit : 1 - leftBit;
  });

  return {
    classifier,
    downBits,
    thickness: trueThickness,
    horizon(k: number, x: number, y: number): number {
      let z = groundH0(x, y);
      for (let j = 0; j < k && j < project.layers.length; j += 1) z -= trueThickness(j, x, y);
      // 断层只错开基岩界面 H3..H6(第四系覆盖层连续, 符合隐伏断层场景)
      if (k >= 3) {
        const sides = classifier.sidesOf({ x, y });
        project.faults.forEach((f, fi) => {
          if (sides[fi] === downBits[fi]) z -= f.throw;
        });
      }
      return z;
    }
  };
}

/** 生成 60 个钻孔(10 列 × 6 行抖动网格), 分层取自真值 */
export function generateDemoBoreholes(project: Project, count = 60): Borehole[] {
  const rng = mulberry32(project.seed ?? DEMO_SEED);
  const sampler = createTruthSampler(project);
  const layers = project.layers.slice().sort((a, b) => a.order - b.order);
  const cols = 10;
  const rows = Math.ceil(count / cols);
  const holes: Borehole[] = [];
  let seq = 0;
  for (let r = 0; r < rows && seq < count; r += 1) {
    for (let c = 0; c < cols && seq < count; c += 1) {
      seq += 1;
      const cellW = (project.extent.xmax - project.extent.xmin) / cols;
      const cellH = (project.extent.ymax - project.extent.ymin) / rows;
      const cx = project.extent.xmin + (c + 0.5) * cellW;
      const cy = project.extent.ymin + (r + 0.5) * cellH;
      const x = Math.min(project.extent.xmax - 25, Math.max(project.extent.xmin + 25, cx + (rng() - 0.5) * cellW * 0.7));
      const y = Math.min(project.extent.ymax - 25, Math.max(project.extent.ymin + 25, cy + (rng() - 0.5) * cellH * 0.7));
      const name = `ZK${String(seq).padStart(2, '0')}`;
      const h0 = sampler.horizon(0, x, y);
      const collarElev = round(h0, 3);
      const intervals = [] as Borehole['intervals'];
      let totalDepth = 0;
      for (let j = 0; j < layers.length; j += 1) {
        const zTop = sampler.horizon(j, x, y);
        const zBot = sampler.horizon(j + 1, x, y);
        const thick = zTop - zBot;
        if (thick < 0.35) continue; // 尖灭/缺失: 该孔不见此层
        const topDepth = round(collarElev - zTop, 3);
        const bottomDepth = round(collarElev - zBot, 3);
        intervals.push({
          layerId: layers[j].id,
          topDepth: Math.max(0, topDepth),
          bottomDepth: Math.max(topDepth + 0.01, bottomDepth),
          lithology: layers[j].lithology,
          description: j === 2 && thick < 2 ? '砂层变薄, 接近尖灭' : undefined
        });
        totalDepth = Math.max(totalDepth, bottomDepth);
      }
      holes.push({
        id: `demo-zk-${String(seq).padStart(2, '0')}`,
        projectId: project.id,
        name,
        x: round(x, 2),
        y: round(y, 2),
        collarElev,
        totalDepth: round(totalDepth + 0.5, 2),
        intervals,
        source: 'demo',
        remark: '演示数据(解析真值生成)',
        createdAt: DEMO_NOW + seq,
        updatedAt: DEMO_NOW + seq
      });
    }
  }
  return holes;
}

/** 沿演示剖面线生成预描的层界线(真值采样), 供"剖面页"直接展示联动 */
export function buildDemoSectionBoundaries(project: Project, sampler: TruthSampler, stationStep = 6): SectionBoundary[] {
  const line = DEMO_SECTION_LINE;
  const dx = line.b.x - line.a.x;
  const dy = line.b.y - line.a.y;
  const L = Math.hypot(dx, dy);
  const ux = dx / L;
  const uy = dy / L;
  const n = Math.max(2, Math.round(L / stationStep));
  const layers = project.layers.slice().sort((a, b) => a.order - b.order);
  const boundaries: SectionBoundary[] = [];
  for (let k = 0; k <= layers.length; k += 1) {
    const points: { s: number; z: number }[] = [];
    for (let i = 0; i <= n; i += 1) {
      const s = (L * i) / n;
      const x = line.a.x + ux * s;
      const y = line.a.y + uy * s;
      points.push({ s: round(s, 2), z: round(sampler.horizon(k, x, y), 3) });
    }
    const layerForColor = layers[Math.min(k, layers.length - 1)];
    boundaries.push({
      id: `demo-b-${k}`,
      horizonIndex: k,
      layerId: layerForColor.id,
      label: k < layers.length ? `${layers[k].code} ${layers[k].name}顶界` : `${layers[layers.length - 1].code} 基底`,
      points,
      includeInModel: true,
      source: 'demo'
    });
  }
  return boundaries;
}

/** 生成演示剖面记录(不含图片; 图片由 UI 层绘制并补 calibration/imageDataUrl) */
export function createDemoSection(project: Project, sampler?: TruthSampler): Section {
  const smp = sampler ?? createTruthSampler(project);
  return {
    id: DEMO_SECTION_ID,
    projectId: project.id,
    name: DEMO_SECTION_NAME,
    line: DEMO_SECTION_LINE,
    boundaries: buildDemoSectionBoundaries(project, smp),
    createdAt: DEMO_NOW + 100,
    updatedAt: DEMO_NOW + 100,
    remark: '程序按演示真值生成的示意剖面图, 已预描7条层界线并与60孔联动'
  };
}

/** 剖面线长度(供 UI) */
export function demoSectionLength(): number {
  return length(sub(DEMO_SECTION_LINE.b, DEMO_SECTION_LINE.a));
}
