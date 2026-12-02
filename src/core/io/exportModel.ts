// 模型导出: JSON 工程包 / OBJ 三维网格 / 体积 CSV。
// OBJ 由核心网格构建器生成(按层分组 o/g), 可被 Blender、MeshLab、CAD 导入。
import type { Project, Borehole, Section } from '../types';
import type { GeologicalModel } from '../geo/model';
import { buildLayerMesh, buildFaultPlaneMesh, hexToRgb01, type MeshData } from '../geo/mesh';
import type { VolumeResult } from '../geo/volume';

function meshToObj(mesh: MeshData, name: string, offset: number): string {
  const lines: string[] = [];
  lines.push(`o ${name}`);
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    // 导出为地质坐标 (x, y北, z高程): 网格 GL 坐标是 (x, z, y), 交换 Y/Z
    lines.push(`v ${p[i].toFixed(3)} ${p[i + 2].toFixed(3)} ${p[i + 1].toFixed(3)}`);
  }
  const n = mesh.normals;
  for (let i = 0; i < n.length; i += 3) {
    lines.push(`vn ${n[i].toFixed(4)} ${n[i + 2].toFixed(4)} ${n[i + 1].toFixed(4)}`);
  }
  const idx = mesh.indices;
  // 每个三角形 3 个顶点; 本系统索引每 3 个一组(quad 已展开为两个三角形)
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] + 1 + offset;
    const b = idx[i + 1] + 1 + offset;
    const c = idx[i + 2] + 1 + offset;
    lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
  }
  return lines.join('\n');
}

/** 导出 OBJ(所有层实体 + 断层面), 返回文本 */
export function exportObj(project: Project, model: GeologicalModel): string {
  const out: string[] = [
    `# 钻孔三维地质模型导出 - ${project.name}`,
    `# 坐标系: ${project.crs.name}; 单位: 米`,
    `# 生成时间: ${new Date().toISOString()}`,
    `# 地层数: ${model.layers.length}, 断层数: ${project.faults.length}`
  ];
  let offset = 0;
  model.layers.forEach((layer, j) => {
    const mesh = buildLayerMesh(model, j);
    out.push(`g layer_${layer.code}_${layer.name}`);
    out.push(meshToObj(mesh, `layer_${j}_${layer.code}`, offset));
    offset += mesh.positions.length / 3;
  });
  project.faults.forEach((f) => {
    const mesh = buildFaultPlaneMesh(f, model);
    out.push(`g fault_${f.id}`);
    out.push(meshToObj(mesh, `fault_${f.name.replace(/[^\w一-龥]/g, '_')}`, offset));
    offset += mesh.positions.length / 3;
  });
  return out.join('\n');
}

/** 导出完整 JSON 工程包(项目/钻孔/剖面/层序/断层/模型栅格统计) */
export function exportProjectJson(project: Project, holes: Borehole[], sections: Section[], model: GeologicalModel | null, volumes?: VolumeResult): string {
  const payload = {
    format: 'geo3d-project-v1',
    exportedAt: new Date().toISOString(),
    project,
    boreholes: holes,
    sections: sections.map((s) => ({ ...s, imageDataUrl: s.imageDataUrl ? `[image dataURL ${s.imageDataUrl.length} chars]` : undefined })),
    model: model
      ? {
          gridStep: model.gridStep,
          gridNx: model.gridNx,
          gridNy: model.gridNy,
          signatureList: model.signatureList,
          buildMs: model.buildMs,
          warnings: model.warnings,
          horizons: model.horizons.map((h) => Array.from(h).map((v) => Math.round(v * 1000) / 1000)),
          volumes: volumes?.volumes ?? null
        }
      : null
  };
  return JSON.stringify(payload, null, 2);
}

/** 体积表 CSV */
export function volumesToCsv(volumes: VolumeResult): string {
  const head = '地层代号,地层名称,岩性颜色,体积m3,平均厚度m,分布面积m2,体素法体积m3';
  const rows = volumes.volumes.map((v) =>
    [v.code, v.name, v.color, v.volumeM3.toFixed(1), v.meanThickness.toFixed(3), v.areaM2.toFixed(0), (v.voxelVolumeM3 ?? 0).toFixed(1)].join(',')
  );
  rows.push(['合计', '', '', volumes.totalVolumeM3.toFixed(1), '', '', volumes.totalVoxelVolumeM3.toFixed(1)].join(','));
  return '﻿' + [head, ...rows].join('\n');
}

/** 触发浏览器下载(UI 层调用; Node 环境无 document) */
export function downloadTextFile(filename: string, text: string, mime = 'text/plain'): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export { hexToRgb01 };
