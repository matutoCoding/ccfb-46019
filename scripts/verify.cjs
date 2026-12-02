/* 量化验收脚本: npm run verify
 * 编译核心 TS 后运行: 60孔2断层演示数据 -> 建模 -> 过孔误差 / 切片耗时 / 断层错距 / 体积。
 * 任一硬性指标不达标则退出码 1。
 */
const path = require('node:path');
const { runDemoAcceptance } = require(path.join(__dirname, '..', 'dist-core', 'core', 'acceptance.js'));

const r = runDemoAcceptance();
const line = (k, v) => console.log(`${k}: ${v}`);

console.log('================ 钻孔三维地质模型 量化验收 ================');
line('钻孔数', r.boreholeCount);
line('断层数', r.faultCount);
line('地层数', r.layerCount);
line('建模耗时 ms', r.buildMs);
line('主剖面采样点数', r.sliceSamples);
line('主剖面切片耗时 ms (<1000 要求)', r.sliceMs);
line('其余切片耗时 ms', r.extraSliceMs.join(', '));
line('全部钻孔接触点数', r.boreholeReports.reduce((s, x) => s + x.contactCount, 0));
line('最大单孔分层深度误差 m (<0.05 要求)', r.maxBoreholeDepthErr.toExponential(3));
line('平均深度误差 m', r.meanBoreholeDepthErr.toExponential(3));
line('真值网格 RMSE m (插值质量参考)', r.truthRmse);
console.log('--- 各孔最大误差 Top5 ---');
for (const b of r.boreholeReports.slice(0, 5)) {
  console.log(`  ${b.name}: max=${b.maxDepthErr.toExponential(2)}m mean=${b.meanDepthErr.toExponential(2)}m contacts=${b.contactCount} worst=${b.worstContact}`);
}
console.log('--- 断层错距恢复 ---');
for (const f of r.faultJumps) {
  console.log(`  ${f.faultName}: 真值断距=${f.expectedThrow}m 模型剖面实测=${f.measuredJump}m`);
}
console.log('--- 分层体积(栅格积分 / 体素校核) ---');
let total = 0;
for (const v of r.volumes) {
  total += v.volumeM3;
  console.log(`  ${v.code.padEnd(8)} ${v.name.padEnd(6)} 体积=${(v.volumeM3 / 1e4).toFixed(2)}万m³ 平均厚=${v.meanThickness.toFixed(2)}m 体素=${((v.voxelVolumeM3 ?? 0) / 1e4).toFixed(2)}万m³`);
}
console.log(`  合计=${(total / 1e4).toFixed(2)}万m³`);
if (r.warnings.length) {
  console.log('--- 建模告警 ---');
  for (const w of r.warnings.slice(0, 10)) console.log(`  ! ${w}`);
}
console.log('==========================================================');

const failures = [];
if (r.boreholeCount !== 60) failures.push(`钻孔数应为60, 实际${r.boreholeCount}`);
if (r.faultCount !== 2) failures.push(`断层数应为2, 实际${r.faultCount}`);
if (!r.accuracyPass) failures.push(`过孔最大误差 ${r.maxBoreholeDepthErr}m >= 0.05m`);
if (!r.slicePerfPass) failures.push(`切片耗时 ${r.sliceMs}ms >= 1000ms`);
for (const m of r.extraSliceMs) if (m >= 1000) failures.push(`附加切片耗时 ${m}ms >= 1000ms`);
for (const f of r.faultJumps) {
  if (Math.abs(f.measuredJump - f.expectedThrow) > 3.0) failures.push(`${f.faultName} 错距恢复偏差过大: ${f.measuredJump} vs ${f.expectedThrow}`);
}
if (r.volumes.some((v) => !(v.volumeM3 > 0))) failures.push('存在体积非正的地层');

if (failures.length) {
  console.error('验收失败:');
  for (const f of failures) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log('✅ 全部硬性指标通过: 60孔/2断层, 过孔误差<5cm, 切片<1s, 断层错距可恢复, 体积正常');
