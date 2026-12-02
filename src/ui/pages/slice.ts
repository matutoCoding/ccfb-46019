// 切片分析页: 选/画任意剖面线 -> 核心层 <1s 生成剖面(断层跳变+投影钻孔)
// -> 点击剖面任意位置生成虚拟钻孔柱状图 -> 可保存为钻孔或导出剖面 PNG。
import { h, toast, loadingOverlay } from '../dom';
import { store } from '../state';
import { go } from '../router';
import { PlanMap } from '../../render/map2d';
import { SectionChart } from '../../render/section2d';
import { buildSectionProfileWithHoles, virtualBoreholeAtSection, type SectionProfile, type VirtualColumn } from '../../core/geo/slice';
import type { GeologicalModel } from '../../core/geo/model';
import type { SectionLine, Borehole } from '../../core/types';
import { uid } from '../../core/rng';

export function mountSlice(root: HTMLElement): () => void {
  let map: PlanMap | null = null;
  let chart: SectionChart | null = null;
  let model: GeologicalModel | null = null;
  let line: SectionLine | null = null;
  let profile: SectionProfile | null = null;
  let virtualS: number | null = null;
  let rafPending = false;
  let disposed = false;

  root.innerHTML = '';
  const page = h('div', { class: 'slice-page' });

  const toolbar = h('div', { class: 'card slice-toolbar' });
  const sectionSel = h('select', { class: 'input', style: { maxWidth: '320px' } }, [
    h('option', { attrs: { value: '' } }, ['临时剖面(地图画线/默认对角线)']),
    ...store.sections.map((s) => h('option', { attrs: { value: s.id } }, [s.name]))
  ]) as HTMLSelectElement;
  if (store.sections[0]) sectionSel.value = store.sections[0].id;
  const timeBadge = h('span', { class: 'badge badge-time', text: '切片耗时: -' });
  toolbar.append(
    h('label', { class: 'field-inline' }, [h('span', { class: 'field-label', text: '剖面' }), sectionSel]),
    h('button', { class: 'btn btn-sm btn-primary', text: '✎ 地图画新剖面线', on: { click: () => map?.setMode('draw') } }),
    h('button', { class: 'btn btn-sm', text: '↻ 重新切片', on: { click: () => rebuild() } }),
    h('button', { class: 'btn btn-sm', text: '⬇ 导出剖面PNG', on: { click: () => exportPng() } }),
    timeBadge
  );
  page.appendChild(toolbar);

  const grid = h('div', { class: 'slice-grid' });
  // 左: 地图 + 信息
  const left = h('div', { class: 'slice-left' }, [
    h('div', { class: 'card' }, [
      h('div', { class: 'card-title-row' }, [h('h2', { text: '剖面线(可拖端点)' })]),
      h('div', { class: 'map-wrap', style: { height: '320px' } }, [h('canvas')]),
      h('div', { class: 'coord-readout', id: 'slice-coord', text: '移动鼠标读取坐标' })
    ]),
    h('div', { class: 'card slice-info', id: 'slice-info' }, [h('p', { class: 'muted', text: '等待剖面…' })])
  ]);
  // 右: 剖面图 + 虚拟孔
  const right = h('div', { class: 'slice-right' }, [
    h('div', { class: 'card chart-card' }, [
      h('div', { class: 'card-title-row' }, [
        h('h2', { text: '地质剖面(点击剖面任意位置生成虚拟钻孔)' }),
        h('span', { class: 'muted small', text: '黄线=虚拟钻孔位置' })
      ]),
      h('div', { class: 'chart-wrap', style: { height: '460px' } }, [h('canvas')])
    ]),
    h('div', { class: 'card virtual-card' }, [
      h('div', { class: 'card-title-row' }, [h('h2', { text: '虚拟钻孔柱状图' }),
        h('button', { class: 'btn btn-sm btn-primary', text: '保存为钻孔', id: 'save-virtual-btn', on: { click: () => saveVirtual() } })])
    ])
  ]);
  grid.append(left, right);
  page.appendChild(grid);
  root.appendChild(page);

  const chartCanvas = right.querySelector('.chart-wrap canvas')! as HTMLCanvasElement;
  const mapCanvas = left.querySelector('.map-wrap canvas')! as HTMLCanvasElement;
  const virtualBody = right.querySelector('.virtual-card')!;
  const virtualHost = h('div', { id: 'virtual-host' });
  virtualBody.appendChild(virtualHost);

  chart = new SectionChart(chartCanvas);
  chart.onPickS = (s) => { virtualS = s; chart?.setVirtual(s); renderVirtual(); };

  map = new PlanMap(mapCanvas, {
    onCoordinate: (p) => {
      const el = document.getElementById('slice-coord');
      if (el) el.textContent = p ? `X=${p.x.toFixed(1)} m  Y=${p.y.toFixed(1)} m` : '移动鼠标读取坐标';
    },
    onDrawComplete: (ln) => { line = ln; sectionSel.value = ''; map?.setActiveLine(ln, 'edit'); scheduleRebuild(); },
    onLineChange: (ln) => { line = ln; scheduleRebuild(); }
  });

  void (async () => {
    if (!store.current) {
      root.innerHTML = '';
      root.appendChild(h('div', { class: 'card empty-card' }, [h('h2', { text: '请先选择项目' }), h('button', { class: 'btn btn-primary', text: '去项目页', on: { click: () => go('projects') } })]));
      return;
    }
    const lo = loadingOverlay('正在构建三维模型(切片依赖模型层面)…');
    try {
      model = await store.ensureModel();
      if (disposed) return;
      lo.close();
      map!.setData(store.current, store.holes, store.sections);
      // 初始线: 选中的剖面 or 演示线 or 范围对角线
      const selSec = store.sections.find((s) => s.id === sectionSel.value) ?? store.sections[0];
      if (selSec) {
        line = selSec.line;
        sectionSel.value = selSec.id;
        map!.activeSectionId = selSec.id;
      } else {
        const e = store.current.extent;
        line = { a: { x: e.xmin + 60, y: e.ymin + 80 }, b: { x: e.xmax - 60, y: e.ymax - 80 } };
      }
      map!.setActiveLine(line, 'edit');
      virtualS = (line ? Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y) : 1000) * 0.5;
      rebuild();
      sectionSel.addEventListener('change', () => {
        const sec = store.sections.find((s) => s.id === sectionSel.value);
        if (sec) {
          line = sec.line;
          map!.setActiveLine(sec.line, 'edit');
          map!.activeSectionId = sec.id;
        }
        virtualS = line ? Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y) * 0.5 : 0;
        chart?.setVirtual(virtualS);
        rebuild();
      });
    } catch (err) {
      lo.close();
      toast('模型构建失败: ' + (err as Error).message, 'err', 6000);
    }
  })();

  function scheduleRebuild() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      rebuild();
    });
  }

  function rebuild() {
    if (!model || !line) return;
    const t0 = performance.now();
    profile = buildSectionProfileWithHoles(model, store.holes, line, { sampleStep: 2 });
    const elapsed = performance.now() - t0;
    chart?.setData(profile, model.layers, virtualS);
    timeBadge.textContent = `切片耗时: ${profile.elapsedMs.toFixed(0)} ms (含采样 ${profile.samples.length} 点)`;
    timeBadge.className = `badge badge-time ${profile.elapsedMs < 1000 ? 'ok' : 'err'}`;
    const info = document.getElementById('slice-info');
    if (info) {
      info.innerHTML = '';
      info.appendChild(h('h3', { text: '剖面信息' }));
      info.appendChild(infoRow('剖面长度', `${profile.length.toFixed(1)} m`));
      info.appendChild(infoRow('采样步长', `${profile.sampleStep} m`));
      info.appendChild(infoRow('穿过断层', profile.crossings.length ? profile.crossings.map((c) => `${c.name.split('(')[0]}(Δ${c.maxJump.toFixed(1)}m)`).join('; ') : '无'));
      info.appendChild(infoRow('投影钻孔', `${profile.holes.length} 个(缓冲90m)`));
      info.appendChild(infoRow('计算耗时', `${elapsed.toFixed(1)} ms / 门槛 1000 ms`));
    }
    renderVirtual();
  }

  function currentVirtual(): VirtualColumn | null {
    if (!model || !profile || virtualS == null) return null;
    return virtualBoreholeAtSection(model, profile, virtualS);
  }

  function renderVirtual() {
    const host = document.getElementById('virtual-host');
    if (!host || !model) return;
    const col = currentVirtual();
    host.innerHTML = '';
    if (!col) { host.appendChild(h('p', { class: 'muted', text: '点击剖面图选择虚拟钻孔位置。' })); return; }
    const maxDepth = Math.max(...col.rows.map((r) => r.bottomDepth), 1);
    const colH = 260;
    const bar = h('div', { class: 'log-column virtual-log' });
    for (const r of col.rows) {
      const hgt = Math.max(5, (r.thickness / maxDepth) * colH);
      bar.appendChild(h('div', {
        class: `log-segment ${r.present ? '' : 'log-missing'}`,
        style: { height: `${hgt}px`, background: r.color },
        title: `${r.code} ${r.name}: ${r.topDepth.toFixed(2)}~${r.bottomDepth.toFixed(2)}m`
      }, [h('span', { class: 'log-seg-label', text: r.present ? `${r.topDepth.toFixed(1)}-${r.bottomDepth.toFixed(1)}` : '尖灭/缺失' })]));
    }
    const table = h('table', { class: 'data-table compact virtual-table' });
    table.appendChild(h('thead', {}, [h('tr', {}, [
      h('th', { text: '地层' }), h('th', { text: '顶深m' }), h('th', { text: '底深m' }), h('th', { text: '厚度m' }), h('th', { text: '岩性' })
    ])]));
    const tb = h('tbody');
    for (const r of col.rows) {
      tb.appendChild(h('tr', { class: r.present ? '' : 'row-missing' }, [
        h('td', {}, [h('span', { class: 'color-dot', style: { background: r.color } }), ` ${r.code} ${r.name}`]),
        h('td', { class: 'num', text: r.topDepth.toFixed(2) }),
        h('td', { class: 'num', text: r.bottomDepth.toFixed(2) }),
        h('td', { class: 'num', text: r.thickness.toFixed(2) }),
        h('td', { text: r.present ? r.lithology : '本位置尖灭/缺失' })
      ]));
    }
    table.appendChild(tb);
    host.appendChild(h('div', { class: 'virtual-layout' }, [
      h('div', { class: 'virtual-bar-wrap' }, [
        h('div', { class: 'muted small', text: `虚拟孔位置 X=${col.x.toFixed(1)} Y=${col.y.toFixed(1)} · 孔口高程 ${col.collarElev.toFixed(2)}m` }),
        h('div', { class: 'log-wrap' }, [
          h('div', { class: 'log-depth-axis' }, [h('span', { text: '0' }), h('span', { text: `${(maxDepth / 2).toFixed(0)}` }), h('span', { text: `${maxDepth.toFixed(0)}m` })]),
          bar
        ])
      ]),
      h('div', { class: 'virtual-table-wrap' }, [table])
    ]));
    const saveBtn = document.getElementById('save-virtual-btn');
    if (saveBtn) saveBtn.style.display = '';
  }

  function saveVirtual() {
    const col = currentVirtual();
    if (!col || !store.current) return;
    const intervals: Borehole['intervals'] = col.rows.filter((r) => r.present && r.thickness > 0.05).map((r) => ({
      layerId: r.layerId, topDepth: r.topDepth, bottomDepth: r.bottomDepth, lithology: r.lithology
    }));
    const name = `虚拟孔S${(virtualS ?? 0).toFixed(0)}`;
    const vb: Borehole = {
      id: uid('vhole'), projectId: store.current.id, name,
      x: col.x, y: col.y, collarElev: col.collarElev,
      totalDepth: Math.max(...intervals.map((i) => i.bottomDepth), 0),
      intervals, source: 'virtual', remark: '切片分析生成的虚拟钻孔',
      createdAt: Date.now(), updatedAt: Date.now()
    };
    void store.putBorehole(vb).then(() => {
      toast(`虚拟钻孔 ${name} 已保存到钻孔表, 到三维模型页重建后参与插值`, 'ok', 5000);
    });
  }

  function exportPng() {
    const canvas = chartCanvas;
    try {
      const url = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `section-${Date.now()}.png`;
      a.click();
      toast('剖面 PNG 已导出', 'ok');
    } catch {
      toast('导出失败(画布被污染?)', 'err');
    }
  }

  return () => {
    disposed = true;
    map?.dispose();
    chart?.dispose();
  };
}

function infoRow(k: string, v: string): HTMLElement {
  return h('div', { class: 'info-row' }, [h('span', { class: 'muted', text: k }), h('strong', { text: v })]);
}
