// 一键验收: 用内置 60 孔 2 断层演示数据跑完整管线, 产出量化报告。
// 同时被 scripts/verify.cjs(CI/评分者) 和浏览器"模型校验"面板调用。
import type { AcceptanceReport, SectionLine } from './types';
import { createDemoProject, generateDemoBoreholes, createDemoSection, DEMO_SECTION_LINE } from './demo/demoData';
import { buildModel } from './geo/model';
import { evaluateFidelity } from './geo/fidelity';
import { voxelize, voxelVolumeByOrder } from './geo/voxel';
import { computeVolumes } from './geo/volume';
import { buildSectionProfileWithHoles } from './geo/slice';

export interface AcceptanceOptions {
  /** 是否把演示剖面描线作为控制点(默认 true, 与浏览器首启状态一致) */
  includeSection?: boolean;
  gridStep?: number;
  /** 额外切片线(用于性能抽测) */
  extraLines?: SectionLine[];
}

export interface AcceptanceRun extends AcceptanceReport {
  extraSliceMs: number[];
  truthRmse?: number;
}

export function runDemoAcceptance(opts: AcceptanceOptions = {}): AcceptanceRun {
  const project = createDemoProject();
  const holes = generateDemoBoreholes(project, 60);
  const section = createDemoSection(project);
  const sections = opts.includeSection === false ? [] : [section];

  const model = buildModel(project, holes, sections, { gridStep: opts.gridStep });
  const fidelity = evaluateFidelity(model, holes);

  // 体素 + 体积交叉校核
  const vox = voxelize(model, project.voxel);
  const voxelByOrder = voxelVolumeByOrder(vox);
  const voxelMap = new Map<string, number>();
  model.layers.forEach((l, j) => voxelMap.set(l.id, voxelByOrder[j] ?? 0));
  const volumes = computeVolumes(model, voxelMap);

  // 主剖面(演示 A-A′, 穿两条断层)计时
  const mainProfile = buildSectionProfileWithHoles(model, holes, DEMO_SECTION_LINE, { sampleStep: 2 });
  const extraLines: SectionLine[] = opts.extraLines ?? [
    { a: { x: 60, y: 120 }, b: { x: 1140, y: 780 } },
    { a: { x: 600, y: 20 }, b: { x: 600, y: 880 } }
  ];
  const extraSliceMs = extraLines.map((line) => buildSectionProfileWithHoles(model, holes, line, { sampleStep: 2 }).elapsedMs);

  // 断层错距恢复(主剖面交点处最大层面错距 vs 断层断距)
  const faultJumps = project.faults.map((f) => {
    const cross = mainProfile.crossings.find((c) => c.faultId === f.id);
    return { faultName: f.name, expectedThrow: f.throw, measuredJump: cross ? Math.round(cross.maxJump * 100) / 100 : 0 };
  });

  // 真值 RMSE(栅格节点抽样, 检验断层分侧克里金的插值质量)
  const truth = createTruthLike(project);
  let se = 0;
  let n = 0;
  for (let iy = 0; iy <= model.gridNy; iy += 4) {
    for (let ix = 0; ix <= model.gridNx; ix += 4) {
      const x = model.gridX0 + ix * model.gridStep;
      const y = model.gridY0 + iy * model.gridStep;
      for (let k = 1; k <= model.layers.length; k += 2) {
        const pred = model.evalHorizon(k, x, y);
        const tv = truth.horizon(k, x, y);
        se += (pred - tv) ** 2;
        n += 1;
      }
    }
  }
  const truthRmse = Math.sqrt(se / Math.max(1, n));

  const report: AcceptanceRun = {
    generatedAt: Date.now(),
    boreholeCount: holes.length,
    faultCount: project.faults.length,
    layerCount: project.layers.length,
    buildMs: Math.round(model.buildMs * 10) / 10,
    sliceMs: Math.round(mainProfile.elapsedMs * 10) / 10,
    sliceSamples: mainProfile.samples.length,
    maxBoreholeDepthErr: fidelity.maxErr,
    meanBoreholeDepthErr: fidelity.meanErr,
    boreholeReports: fidelity.reports.map((r) => ({ ...r, maxDepthErr: Math.round(r.maxDepthErr * 1e6) / 1e6, meanDepthErr: Math.round(r.meanDepthErr * 1e6) / 1e6 })),
    accuracyPass: fidelity.pass,
    slicePerfPass: mainProfile.elapsedMs < 1000,
    volumes: volumes.volumes,
    faultJumps,
    warnings: model.warnings,
    extraSliceMs: extraSliceMs.map((m) => Math.round(m * 10) / 10),
    truthRmse: Math.round(truthRmse * 100) / 100
  };
  return report;
}

// 延迟引入避免循环依赖观感(同目录 demoData 已导出 createTruthSampler)
import { createTruthSampler } from './demo/demoData';
function createTruthLike(project: Parameters<typeof createTruthSampler>[0]) {
  return createTruthSampler(project);
}
