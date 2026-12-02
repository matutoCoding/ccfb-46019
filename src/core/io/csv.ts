// 钻孔 CSV 导入/导出。支持中文表头与英文表头, 长表(每行一个分层区间)。
import type { Borehole, LayerDef, LayerInterval } from '../types';

export const CSV_TEMPLATE = [
  '钻孔编号,孔口X,孔口Y,孔口高程,孔深m,地层代号,岩性,顶深m,底深m,描述',
  'ZK-DEMO-01,120.5,210.3,45.20,62.0,Qml,松散填土,0.00,2.80,含碎石',
  'ZK-DEMO-01,120.5,210.3,45.20,62.0,Qal1,粉质黏土,2.80,11.50,可塑',
  'ZK-DEMO-01,120.5,210.3,45.20,62.0,K1j1,强风化砂岩,11.50,30.00,破碎',
  'ZK-DEMO-02,300.0,400.0,48.10,70.0,Qml,松散填土,0.00,3.20,',
  'ZK-DEMO-02,300.0,400.0,48.10,70.0,Qal1,粉质黏土,3.20,14.00,硬塑',
  'ZK-DEMO-02,300.0,400.0,48.10,70.0,Qal2,细砂,14.00,26.50,饱和',
  'ZK-DEMO-02,300.0,400.0,48.10,70.0,K1j1,强风化砂岩,26.50,42.00,',
  'ZK-DEMO-02,300.0,400.0,48.10,70.0,K1j2,中风化砂岩,42.00,70.00,节理发育'
].join('\n');

/** 极简 CSV 行解析(支持双引号包裹与转义) */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1; }
        else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur); cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const HEADER_ALIASES: Record<string, string> = {
  '钻孔编号': 'name', '孔号': 'name', '编号': 'name', 'holeid': 'name', 'name': 'name', 'hole': 'name',
  '孔口x': 'x', 'x': 'x', '横坐标': 'x', 'x坐标': 'x',
  '孔口y': 'y', 'y': 'y', '纵坐标': 'y', 'y坐标': 'y',
  '孔口高程': 'collar', '高程': 'collar', 'collarelev': 'collar', 'collar': 'collar', 'elevation': 'collar',
  '孔深': 'depth', '孔深m': 'depth', 'totalDepth': 'depth', 'totaldepth': 'depth',
  '地层代号': 'code', '层号': 'code', '代号': 'code', 'layercode': 'code', 'code': 'code', 'layer': 'code',
  '岩性': 'lith', '岩性描述': 'lith', 'lithology': 'lith',
  '顶深': 'top', '顶深m': 'top', 'topdepth': 'top', 'top': 'top',
  '底深': 'bottom', '底深m': 'bottom', 'bottomdepth': 'bottom', 'bottom': 'bottom',
  '描述': 'desc', '备注': 'desc', 'description': 'desc', 'remark': 'desc'
};

export interface CsvImportResult {
  boreholes: Borehole[];
  warnings: string[];
  /** CSV 中出现但地层层序里没有的代号 */
  unknownCodes: string[];
}

export function parseBoreholeCsv(text: string, projectId: string, layers: LayerDef[]): CsvImportResult {
  const warnings: string[] = [];
  const unknownCodes = new Set<string>();
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) throw new Error('CSV 没有数据行(需要表头 + 至少一行分层)');
  const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const col = header.map((h) => HEADER_ALIASES[h] ?? HEADER_ALIASES[h.toLowerCase()] ?? null);
  const required = ['name', 'x', 'y', 'collar', 'code', 'top', 'bottom'];
  for (const r of required) {
    if (!col.includes(r as never)) throw new Error(`CSV 表头缺少必需列: ${r} (请下载模板对照)`);
  }
  const codeToLayer = new Map(layers.map((l) => [l.code, l]));
  const groups = new Map<string, { meta: Record<string, string>; rows: Record<string, string>[] }>();

  for (let li = 1; li < lines.length; li += 1) {
    const cells = parseCsvLine(lines[li]);
    const row: Record<string, string> = {};
    cells.forEach((c, i) => {
      const key = col[i];
      if (key) row[key] = c;
    });
    const name = row.name || `ZK-${li}`;
    if (!groups.has(name)) groups.set(name, { meta: {}, rows: [] });
    const g = groups.get(name)!;
    g.rows.push(row);
    for (const k of ['x', 'y', 'collar', 'depth']) if (row[k] !== undefined) g.meta[k] = row[k];
    if (row.code && !codeToLayer.has(row.code)) unknownCodes.add(row.code);
  }

  const now = Date.now();
  const boreholes: Borehole[] = [];
  let seq = 0;
  for (const [name, g] of groups) {
    seq += 1;
    const x = Number(g.meta.x);
    const y = Number(g.meta.y);
    const collar = Number(g.meta.collar);
    if (![x, y, collar].every((v) => Number.isFinite(v))) {
      warnings.push(`钻孔 ${name} 坐标/高程无法解析, 已跳过`);
      continue;
    }
    const intervals: LayerInterval[] = [];
    for (const row of g.rows) {
      const code = row.code;
      const layer = codeToLayer.get(code);
      const top = Number(row.top);
      const bottom = Number(row.bottom);
      if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= top) {
        warnings.push(`钻孔 ${name} 的 ${code} 分层深度无效(top=${row.top},bottom=${row.bottom}), 已跳过该层`);
        continue;
      }
      intervals.push({
        layerId: layer?.id ?? `unknown-${code}`,
        topDepth: top,
        bottomDepth: bottom,
        lithology: row.lith || layer?.lithology || code,
        description: row.desc || undefined
      });
    }
    intervals.sort((a, b) => a.topDepth - b.topDepth);
    if (intervals.length === 0) {
      warnings.push(`钻孔 ${name} 没有有效分层, 已跳过`);
      continue;
    }
    const totalDepth = Number(g.meta.depth) || intervals[intervals.length - 1].bottomDepth;
    boreholes.push({
      id: `csv-${projectId}-${seq}-${Bufferish()}`,
      projectId,
      name,
      x,
      y,
      collarElev: collar,
      totalDepth,
      intervals,
      source: 'csv',
      createdAt: now + seq,
      updatedAt: now + seq
    });
  }
  if (boreholes.length === 0) throw new Error('CSV 解析后没有有效钻孔');
  return { boreholes, warnings, unknownCodes: Array.from(unknownCodes) };
}

// 浏览器与 Node 都可用的短随机后缀(不依赖 crypto)
function Bufferish(): string {
  return Math.floor(Math.random() * 1e6).toString(36);
}

/** 钻孔导出为长表 CSV */
export function boreholesToCsv(holes: Borehole[], layers: LayerDef[]): string {
  const codeOf = new Map(layers.map((l) => [l.id, l.code]));
  const head = '钻孔编号,孔口X,孔口Y,孔口高程,孔深m,地层代号,岩性,顶深m,底深m,描述';
  const rows: string[] = [head];
  for (const h of holes) {
    for (const iv of h.intervals) {
      const code = codeOf.get(iv.layerId) ?? iv.layerId;
      const esc = (s: string | number) => {
        const t = String(s ?? '');
        return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
      };
      rows.push([
        esc(h.name), esc(h.x), esc(h.y), esc(h.collarElev), esc(h.totalDepth),
        esc(code), esc(iv.lithology), esc(iv.topDepth.toFixed(3)), esc(iv.bottomDepth.toFixed(3)), esc(iv.description ?? '')
      ].join(','));
    }
  }
  return '﻿' + rows.join('\n');
}
