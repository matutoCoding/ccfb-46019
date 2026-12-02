/* 核心算法 node:test 套件: npm test */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const core = (p) => require(path.join(__dirname, '..', 'dist-core', 'core', p));
const { runDemoAcceptance } = core('acceptance.js');
const { createDemoProject, generateDemoBoreholes, createDemoSection, createTruthSampler, DEMO_SECTION_LINE } = core('demo/demoData.js');
const { buildModel } = core('geo/model.js');
const { evaluateFidelity } = core('geo/fidelity.js');
const { OrdinaryKriging } = core('geo/kriging.js');
const { FaultClassifier } = core('geo/faults.js');
const { voxelize, voxelVolumeByOrder } = core('geo/voxel.js');
const { computeVolumes } = core('geo/volume.js');
const { buildSectionProfileWithHoles, virtualBoreholeAtSection } = core('geo/slice.js');
const { parseBoreholeCsv, CSV_TEMPLATE, boreholesToCsv } = core('io/csv.js');
const { buildLayerMesh, buildVoxelMesh } = core('geo/mesh.js');

test('演示数据: 60钻孔 + 2断层 + 6地层, 含尖灭层缺失孔', () => {
  const project = createDemoProject();
  const holes = generateDemoBoreholes(project, 60);
  assert.equal(holes.length, 60);
  assert.equal(project.faults.length, 2);
  assert.equal(project.layers.length, 6);
  const missingL2 = holes.filter((h) => !h.intervals.some((iv) => iv.layerId === 'L2'));
  assert.ok(missingL2.length >= 1, '应有钻孔缺失尖灭层 L2, 实际 ' + missingL2.length);
  for (const h of holes) {
    assert.ok(h.intervals.length >= 5, `${h.name} 分层数异常`);
    for (const iv of h.intervals) assert.ok(iv.bottomDepth > iv.topDepth);
  }
});

test('克里金精确插值: 数据点处还原观测(零块金)', () => {
  const pts = [
    { x: 0, y: 0, z: 10 }, { x: 100, y: 0, z: 12 }, { x: 0, y: 100, z: 11 }, { x: 100, y: 100, z: 13 }
  ];
  const ok = new OrdinaryKriging(pts, { model: 'spherical', range: 300, sill: 4, nugget: 0, gridStep: 5 });
  for (const p of pts) assert.ok(Math.abs(ok.predict(p.x, p.y) - p.z) < 1e-9);
  const mid = ok.predict(50, 50);
  assert.ok(Number.isFinite(mid) && mid > 10 && mid < 13);
});

test('断层分区: 交叉两断层形成多个签名块, 两侧点签名不同', () => {
  const project = createDemoProject();
  const clf = new FaultClassifier(project.faults, project.extent);
  const sigA = clf.signature({ x: 120, y: 700 });
  const sigB = clf.signature({ x: 896, y: 280 });
  assert.notEqual(sigA, sigB);
  const all = clf.allSignatures([
    { x: 100, y: 800 }, { x: 1100, y: 800 }, { x: 100, y: 100 }, { x: 1100, y: 100 }, { x: 600, y: 450 }
  ]);
  assert.ok(all.length >= 3, '分区签名数应>=3, 实际 ' + all.join(','));
});

test('端到端验收: 过孔误差<5cm 且切片<1s', () => {
  const r = runDemoAcceptance();
  assert.equal(r.boreholeCount, 60);
  assert.ok(r.maxBoreholeDepthErr < 0.05, `maxErr=${r.maxBoreholeDepthErr}`);
  assert.ok(r.maxBoreholeDepthErr < 1e-6, '精确克里金过孔误差应接近浮点级');
  assert.ok(r.sliceMs < 1000, `sliceMs=${r.sliceMs}`);
  assert.ok(r.extraSliceMs.every((m) => m < 1000));
  assert.ok(r.accuracyPass && r.slicePerfPass);
});

test('模型过孔逐项校验(含每个分层顶底)', () => {
  const project = createDemoProject();
  const holes = generateDemoBoreholes(project, 60);
  const section = createDemoSection(project);
  const model = buildModel(project, holes, [section]);
  const f = evaluateFidelity(model, holes);
  assert.ok(f.maxErr < 0.05, `maxErr=${f.maxErr}`);
  assert.equal(f.reports.length, 60);
});

test('切片剖面: 采样量合理, 断层处测到约14m/9m错距, 虚拟钻孔柱状完整', () => {
  const project = createDemoProject();
  const holes = generateDemoBoreholes(project, 60);
  // 与浏览器首启一致: 演示剖面已描线并参与建模
  const section = createDemoSection(project);
  const model = buildModel(project, holes, [section]);
  const profile = buildSectionProfileWithHoles(model, holes, DEMO_SECTION_LINE, { sampleStep: 2 });
  assert.ok(profile.samples.length > 400);
  assert.equal(profile.crossings.length, 2, '剖面应穿过两条断层');
  const f1 = profile.crossings.find((c) => c.faultId === 'F1');
  const f2 = profile.crossings.find((c) => c.faultId === 'F2');
  assert.ok(Math.abs(f1.maxJump - 14) < 3, `F1 jump=${f1.maxJump}`);
  assert.ok(Math.abs(f2.maxJump - 9) < 3, `F2 jump=${f2.maxJump}`);
  assert.ok(profile.holes.length >= 3, '剖面附近应有投影钻孔');
  const col = virtualBoreholeAtSection(model, profile, profile.length * 0.5);
  assert.equal(col.rows.length, 6);
  assert.ok(col.collarElev > 0 && col.collarElev < 80);
  assert.ok(profile.elapsedMs < 1000, `slice elapsed=${profile.elapsedMs}`);
});

test('体积: 栅格积分与体素计数一致(±15%), 总量为正', () => {
  const project = createDemoProject();
  const holes = generateDemoBoreholes(project, 60);
  const model = buildModel(project, holes, []);
  const vox = voxelize(model, project.voxel);
  const byOrder = voxelVolumeByOrder(vox);
  const map = new Map(model.layers.map((l, j) => [l.id, byOrder[j]]));
  const vol = computeVolumes(model, map);
  assert.ok(vol.totalVolumeM3 > 1e8, `total=${vol.totalVolumeM3}`);
  assert.ok(vol.totalVoxelVolumeM3 > 1e8);
  const ratio = vol.totalVoxelVolumeM3 / vol.totalVolumeM3;
  assert.ok(ratio > 0.8 && ratio < 1.25, `voxel/grid ratio=${ratio}`);
});

test('CSV 模板可解析并回导为钻孔, 往返导出包含60孔', () => {
  const project = createDemoProject();
  const parsed = parseBoreholeCsv(CSV_TEMPLATE, project.id, project.layers);
  assert.equal(parsed.boreholes.length, 2);
  assert.equal(parsed.boreholes[0].intervals.length, 3);
  const holes = generateDemoBoreholes(project, 60);
  const csv = boreholesToCsv(holes, project.layers);
  const again = parseBoreholeCsv(csv, project.id, project.layers);
  assert.equal(again.boreholes.length, 60);
});

test('网格构建器产出非空且索引合法', () => {
  const project = createDemoProject();
  const holes = generateDemoBoreholes(project, 60);
  const model = buildModel(project, holes, []);
  const m0 = buildLayerMesh(model, 0);
  assert.ok(m0.positions.length > 0);
  assert.ok(m0.indices.length > 0);
  for (const idx of m0.indices) assert.ok(idx < m0.positions.length / 3);
  const vox = voxelize(model, project.voxel);
  const vm = buildVoxelMesh(vox, model);
  assert.ok(vm.indices.length > 0);
});

test('真值采样器: 断层两侧基岩面高程差接近断距', () => {
  const project = createDemoProject();
  const truth = createTruthSampler(project);
  // F1 在 y=450 处与水平线交于 x≈582.5, 取断层近旁两侧点(区域趋势可忽略)
  const pLeft = { x: 562, y: 450 };
  const pRight = { x: 603, y: 450 };
  const h3l = truth.horizon(3, pLeft.x, pLeft.y);
  const h3r = truth.horizon(3, pRight.x, pRight.y);
  assert.ok(Math.abs(Math.abs(h3r - h3l) - 14) < 3, `F1两侧H3差=${Math.abs(h3r - h3l)}`);
});
