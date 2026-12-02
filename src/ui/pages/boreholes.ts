// 钻孔页: 列表/搜索、CSV 导入(中文表头, 未知地层自动登记)、模板下载、CSV 导出、
// 平面地图点位联动、钻孔柱状详情、手工新增/编辑、删除。
import { h, toast, confirmDialog, modal, loadingOverlay, pickFile, readFileAsText, fmt } from '../dom';
import { store } from '../state';
import { PlanMap } from '../../render/map2d';
import { parseBoreholeCsv, boreholesToCsv, CSV_TEMPLATE } from '../../core/io/csv';
import { downloadTextFile as dl } from '../../core/io/exportModel';
import type { Borehole, LayerDef } from '../../core/types';
import { field } from './projects';
import { go } from '../router';

const AUTO_COLORS = ['#d97706', '#0891b2', '#65a30d', '#db2777', '#7c3aed', '#0d9488', '#ca8a04', '#4f46e5', '#be123c', '#15803d'];

export function mountBoreholes(root: HTMLElement): () => void {
  let map: PlanMap | null = null;
  let search = '';

  const render = () => {
    root.innerHTML = '';
    if (!store.current) {
      root.appendChild(noProject());
      return;
    }
    const head = h('div', { class: 'page-head' }, [
      h('div', {}, [h('h1', { text: '钻孔数据' }), h('p', { class: 'page-sub', text: `共 ${store.holes.length} 个钻孔 · 孔口坐标/分层深度/岩性, 导入后直接参与克里金建模` })]),
      h('div', { class: 'btn-row' }, [
        h('button', { class: 'btn', text: '下载CSV模板', on: { click: () => dl('boreholes-template.csv', CSV_TEMPLATE, 'text/csv') } }),
        h('button', { class: 'btn', text: '导出CSV', on: { click: () => dl(`boreholes-${store.current!.name}.csv`, boreholesToCsv(store.holes, store.current!.layers), 'text/csv') } }),
        h('button', { class: 'btn btn-primary', text: '导入CSV', on: { click: () => importCsv() } }),
        h('button', { class: 'btn btn-primary', text: '＋ 新增钻孔', on: { click: () => editBorehole(null) } })
      ])
    ]);
    root.appendChild(head);

    // 地图联动
    const mapCard = h('div', { class: 'card map-card' }, [
      h('div', { class: 'card-title-row' }, [
        h('h2', { text: '平面分布(点击钻孔查看柱状)' }),
        h('span', { class: 'muted small', text: '蓝点=钻孔, 彩色折线=断层, 青色虚线=剖面线' })
      ]),
      h('div', { class: 'map-wrap', style: { height: '340px' } }, [h('canvas', { class: 'map-canvas' })])
    ]);
    root.appendChild(mapCard);
    const canvas = mapCard.querySelector('canvas')!;
    map?.dispose();
    map = new PlanMap(canvas, { onHoleClick: (hole) => showDetail(hole) });
    map.setData(store.current, store.holes, store.sections);

    // 搜索 + 表格
    const toolbar = h('div', { class: 'table-toolbar' }, [
      h('input', {
        class: 'input search-input', placeholder: '搜索钻孔编号 / 岩性…', value: search,
        on: { input: ((e: Event) => { search = (e.target as HTMLInputElement).value; renderTable(); }) as EventListener }
      }),
      h('span', { class: 'muted small', id: 'hole-count' })
    ]);
    root.appendChild(toolbar);
    const tableWrap = h('div', { class: 'card table-card' });
    root.appendChild(tableWrap);
    renderTable();
  };

  function renderTable() {
    const wrap = root.querySelector('.table-card') as HTMLElement | null;
    if (!wrap || !store.current) return;
    const q = search.trim().toLowerCase();
    const holes = store.holes.filter((hh) => {
      if (!q) return true;
      return hh.name.toLowerCase().includes(q) || hh.intervals.some((iv) => iv.lithology.toLowerCase().includes(q) || iv.layerId.toLowerCase().includes(q));
    });
    wrap.innerHTML = '';
    const table = h('table', { class: 'data-table' });
    table.appendChild(h('thead', {}, [h('tr', {}, [
      th('钻孔编号'), th('X (m)'), th('Y (m)'), th('孔口高程(m)'), th('孔深(m)'), th('分层'), th('主要岩性'), th('来源'), th('操作')
    ])]));
    const tbody = h('tbody');
    for (const hole of holes) {
      const lithSummary = hole.intervals.slice(0, 3).map((iv) => iv.lithology).join(' / ') + (hole.intervals.length > 3 ? ' …' : '');
      tbody.appendChild(h('tr', { class: 'clickable', on: { click: () => showDetail(hole) } }, [
        td(h('strong', { text: hole.name })),
        td(fmt(hole.x, 1)), td(fmt(hole.y, 1)), td(fmt(hole.collarElev, 2)), td(fmt(hole.totalDepth, 1)),
        td(String(hole.intervals.length)),
        td(h('span', { class: 'cell-ellipsis', title: lithSummary, text: lithSummary })),
        td(sourceBadge(hole.source)),
        td(h('div', { class: 'btn-row btn-row-tight' }, [
          h('button', { class: 'btn btn-sm', text: '柱状', on: { click: (e) => { e.stopPropagation(); showDetail(hole); } } }),
          h('button', { class: 'btn btn-sm', text: '编辑', on: { click: (e) => { e.stopPropagation(); editBorehole(hole); } } }),
          h('button', { class: 'btn btn-sm btn-danger-text', text: '删', on: { click: async (e) => {
            e.stopPropagation();
            const ok = await confirmDialog(`删除钻孔 ${hole.name}? 模型将标记为需重建。`, '删除钻孔');
            if (!ok) return;
            await store.removeBorehole(hole.id);
            toast(`已删除 ${hole.name}`, 'ok');
          } } })
        ]))
      ]));
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    const cnt = root.querySelector('#hole-count');
    if (cnt) cnt.textContent = `显示 ${holes.length} / ${store.holes.length} 个`;
  }

  async function importCsv() {
    const file = await pickFile('.csv,text/csv');
    if (!file) return;
    const lo = loadingOverlay('正在解析 CSV 并登记地层…');
    try {
      const text = await readFileAsText(file);
      const result = parseBoreholeCsv(text, store.current!.id, store.current!.layers);
      // 未知地层自动登记到层序
      const codeToNewId = new Map<string, string>();
      let order = store.current!.layers.reduce((m, l) => Math.max(m, l.order), -1) + 1;
      for (const code of result.unknownCodes) {
        const id = `L-auto-${code.replace(/[^\w一-龥]/g, '')}`;
        const layer: LayerDef = {
          id, code, name: code, lithology: 'CSV 导入地层(待在层序页改名)',
          color: AUTO_COLORS[order % AUTO_COLORS.length], age: '?', order: order++,
          pinchout: true, missing: true
        };
        store.current!.layers.push(layer);
        codeToNewId.set(code, id);
      }
      for (const hh of result.boreholes) {
        for (const iv of hh.intervals) {
          if (iv.layerId.startsWith('unknown-')) {
            const code = iv.layerId.slice('unknown-'.length);
            if (codeToNewId.has(code)) iv.layerId = codeToNewId.get(code)!;
          }
        }
      }
      await store.saveCurrentProject();
      await store.putBoreholes(result.boreholes);
      lo.close();
      toast(`成功导入 ${result.boreholes.length} 个钻孔`, 'ok', 5000);
      if (result.warnings.length) modal('导入提示', h('div', { class: 'info-html' }, [h('ul', {}, result.warnings.map((w) => h('li', { text: w })))]), { width: 640 });
      render();
    } catch (err) {
      lo.close();
      toast('CSV 导入失败: ' + (err as Error).message, 'err', 6000);
    }
  }

  function showDetail(hole: Borehole) {
    const layers = store.current!.layers;
    const maxDepth = Math.max(hole.totalDepth, ...hole.intervals.map((iv) => iv.bottomDepth), 1);
    const colH = 300;
    const col = h('div', { class: 'log-column' });
    for (const iv of hole.intervals) {
      const j = layers.findIndex((l) => l.id === iv.layerId);
      const color = j >= 0 ? layers[j].color : '#94a3b8';
      const hgt = Math.max(6, ((iv.bottomDepth - iv.topDepth) / maxDepth) * colH);
      col.appendChild(h('div', {
        class: 'log-segment',
        style: { height: `${hgt}px`, background: color },
        title: `${iv.topDepth.toFixed(2)}-${iv.bottomDepth.toFixed(2)}m ${iv.lithology}`
      }, [h('span', { class: 'log-seg-label', text: `${iv.topDepth.toFixed(1)}~${iv.bottomDepth.toFixed(1)}` })]));
    }
    const rows = hole.intervals.map((iv) => {
      const j = layers.findIndex((l) => l.id === iv.layerId);
      const layer = j >= 0 ? layers[j] : null;
      return h('tr', {}, [
        td(h('span', { class: 'color-dot', style: { background: layer?.color ?? '#999' } })),
        td(layer ? `${layer.code} ${layer.name}` : iv.layerId),
        td(fmt(iv.topDepth, 2)), td(fmt(iv.bottomDepth, 2)), td(fmt(iv.bottomDepth - iv.topDepth, 2)),
        td(iv.lithology + (iv.description ? `（${iv.description}）` : ''))
      ]);
    });
    const body = h('div', {}, [
      h('div', { class: 'detail-grid' }, [
        h('div', { class: 'detail-col' }, [
          h('div', { class: 'muted small', text: `坐标 X=${fmt(hole.x, 2)} Y=${fmt(hole.y, 2)}` }),
          h('div', { class: 'muted small', text: `孔口高程=${fmt(hole.collarElev, 3)} m · 终孔深度=${fmt(hole.totalDepth, 2)} m · 来源=${hole.source}` }),
          h('div', { class: 'log-wrap' }, [
            h('div', { class: 'log-depth-axis' }, [
              h('span', { text: '0' }), h('span', { text: `${(maxDepth / 2).toFixed(0)}` }), h('span', { text: `${maxDepth.toFixed(0)}m` })
            ]),
            col
          ])
        ]),
        h('div', { class: 'detail-table-wrap' }, [
          h('table', { class: 'data-table compact' }, [
            h('thead', {}, [h('tr', {}, [th('色'), th('地层'), th('顶深'), th('底深'), th('厚'), th('岩性/描述')])]),
            h('tbody', {}, rows)
          ])
        ])
      ])
    ]);
    modal(`钻孔柱状图 ${hole.name}`, body, { width: 900 });
  }

  function editBorehole(existing: Borehole | null) {
    const h0 = existing;
    const name = h('input', { class: 'input', value: h0?.name ?? `ZK-${String(store.holes.length + 1).padStart(2, '0')}` });
    const x = h('input', { class: 'input input-num', type: 'number', step: '0.01', value: h0 ? String(h0.x) : '600' });
    const y = h('input', { class: 'input input-num', type: 'number', step: '0.01', value: h0 ? String(h0.y) : '450' });
    const collar = h('input', { class: 'input input-num', type: 'number', step: '0.01', value: h0 ? String(h0.collarElev) : '45' });
    const total = h('input', { class: 'input input-num', type: 'number', step: '0.1', value: h0 ? String(h0.totalDepth) : '80' });
    const layerText = h('textarea', {
      class: 'input textarea', rows: 7,
      placeholder: '每行一个分层: 地层代号,顶深m,底深m,岩性\n例如:\nQml,0,2.8,松散填土\nQal1,2.8,11.5,粉质黏土',
      value: h0 ? h0.intervals.map((iv) => {
        const code = store.current!.layers.find((l) => l.id === iv.layerId)?.code ?? iv.layerId;
        return `${code},${iv.topDepth},${iv.bottomDepth},${iv.lithology}`;
      }).join('\n') : ''
    });
    const body = h('div', { class: 'form-grid' }, [
      field('钻孔编号 *', name), field('来源', h('input', { class: 'input', value: h0?.source ?? 'manual', disabled: true })),
      field('X 坐标 (m) *', x), field('Y 坐标 (m) *', y),
      field('孔口高程 (m) *', collar), field('终孔深度 (m)', total),
      field('分层记录(代号,顶深,底深,岩性)', layerText, { wide: true })
    ]);
    const footer = h('div', { class: 'btn-row' }, [
      h('button', { class: 'btn', text: '取消', on: { click: () => m.close() } }),
      h('button', { class: 'btn btn-primary', text: '保存钻孔', on: { click: async () => {
        try {
          const intervals = parseLayerText(layerText.value);
          if (intervals.length === 0) throw new Error('请至少填写一行有效分层');
          // 未知代号登记
          const codeSet = new Set(intervals.map((i) => i.code));
          let order = store.current!.layers.reduce((m2, l) => Math.max(m2, l.order), -1) + 1;
          const codeToId = new Map<string, string>();
          for (const code of codeSet) {
            const layer = store.current!.layers.find((l) => l.code === code);
            if (layer) codeToId.set(code, layer.id);
            else {
              const id = `L-auto-${code.replace(/[^\w一-龥]/g, '')}`;
              store.current!.layers.push({ id, code, name: code, lithology: '手工录入地层', color: AUTO_COLORS[order % AUTO_COLORS.length], age: '?', order: order++, pinchout: true, missing: true });
              codeToId.set(code, id);
            }
          }
          const ivs = intervals.map((i) => ({ layerId: codeToId.get(i.code)!, topDepth: i.top, bottomDepth: i.bottom, lithology: i.lith || i.code }));
          const borehole: Borehole = h0 ?? {
            id: `manual-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
            projectId: store.current!.id, source: 'manual', createdAt: Date.now(), updatedAt: Date.now(),
            name: '', x: 0, y: 0, collarElev: 0, totalDepth: 0, intervals: []
          };
          borehole.name = name.value.trim();
          borehole.x = Number(x.value);
          borehole.y = Number(y.value);
          borehole.collarElev = Number(collar.value);
          borehole.totalDepth = Number(total.value) || Math.max(...ivs.map((i) => i.bottomDepth));
          borehole.intervals = ivs;
          if (!borehole.name || ![borehole.x, borehole.y, borehole.collarElev].every(Number.isFinite)) throw new Error('编号/坐标/高程无效');
          await store.saveCurrentProject();
          await store.putBorehole(borehole);
          m.close();
          toast(`钻孔 ${borehole.name} 已保存, 模型待重建`, 'ok');
          render();
        } catch (err) {
          toast((err as Error).message, 'err', 5000);
        }
      } } })
    ]);
    const m = modal(h0 ? `编辑钻孔 ${h0.name}` : '新增钻孔', body, { width: 720, footer });
  }

  render();
  return () => map?.dispose();
}

function parseLayerText(text: string): { code: string; top: number; bottom: number; lith: string }[] {
  const out: { code: string; top: number; bottom: number; lith: string }[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/[,，\t]/).map((s) => s.trim());
    if (parts.length < 3) continue;
    const code = parts[0];
    const top = Number(parts[1]);
    const bottom = Number(parts[2]);
    if (!code || !Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= top) continue;
    out.push({ code, top, bottom, lith: parts[3] ?? '' });
  }
  out.sort((a, b) => a.top - b.top);
  return out;
}

function th(text: string): HTMLElement {
  return h('th', { text });
}
function td(content: Node | string): HTMLElement {
  return h('td', {}, [typeof content === 'string' ? document.createTextNode(content) : content]);
}
function sourceBadge(source: Borehole['source']): HTMLElement {
  const map: Record<string, { text: string; cls: string }> = {
    demo: { text: '演示', cls: 'badge badge-demo' },
    csv: { text: 'CSV', cls: 'badge badge-csv' },
    manual: { text: '手工', cls: 'badge badge-manual' },
    virtual: { text: '虚拟', cls: 'badge badge-virtual' }
  };
  const b = map[source] ?? map.manual;
  return h('span', { class: `badge ${b.cls}`, text: b.text });
}

function noProject(): HTMLElement {
  return h('div', { class: 'card empty-card' }, [
    h('h2', { text: '还没有打开的项目' }),
    h('p', { text: '请先到"项目"页创建项目或载入演示数据。' }),
    h('button', { class: 'btn btn-primary', text: '前往项目页', on: { click: () => go('projects') } })
  ]);
}
