// 地层层序页: 地层上下关系(排序/颜色/尖灭/缺失)、断层产状与迹线编辑、克里金参数。
// 所有修改即时写入 IndexedDB 并把模型标记为待重建。
import { h, toast, confirmDialog } from '../dom';
import { store } from '../state';
import { PlanMap } from '../../render/map2d';
import { field } from './projects';
import type { Fault, LayerDef } from '../../core/types';

export function mountStrata(root: HTMLElement): () => void {
  let map: PlanMap | null = null;

  const render = () => {
    root.innerHTML = '';
    if (!store.current) {
      root.appendChild(h('div', { class: 'card empty-card' }, [h('h2', { text: '请先选择项目' })]));
      return;
    }
    const p = store.current;
    root.appendChild(h('div', { class: 'page-head' }, [
      h('div', {}, [
        h('h1', { text: '地层层序与构造' }),
        h('p', { class: 'page-sub', text: '层序表决定层面上下关系; 尖灭=厚度可为0, 缺失=该孔不见此层; 断层两侧克里金分开计算' })
      ]),
      h('span', { class: 'badge badge-saved', text: '✓ 自动保存到 IndexedDB' })
    ]));

    const topGrid = h('div', { class: 'strata-grid' });
    // 左: 层序表
    const layerCard = h('div', { class: 'card' }, [
      h('div', { class: 'card-title-row' }, [h('h2', { text: `地层层序 (${p.layers.length} 层, 自上而下)` }),
        h('button', { class: 'btn btn-primary btn-sm', text: '＋ 添加地层', on: { click: () => addLayer() } })])
    ]);
    const layerTableWrap = h('div');
    layerCard.appendChild(layerTableWrap);
    topGrid.appendChild(layerCard);

    // 右: 克里金参数 + 说明
    const krigCard = h('div', { class: 'card' }, [
      h('h2', { text: '克里金插值参数' }),
      krigingForm()
    ]);
    topGrid.appendChild(krigCard);
    root.appendChild(topGrid);

    renderLayerTable(layerTableWrap);

    // 断层区
    const faultCard = h('div', { class: 'card' }, [
      h('div', { class: 'card-title-row' }, [h('h2', { text: `断层 (${p.faults.length} 条)` }),
        h('button', { class: 'btn btn-primary btn-sm', text: '＋ 添加断层', on: { click: () => addFault() } })])
    ]);
    const faultList = h('div', { class: 'fault-list' });
    faultCard.appendChild(faultList);
    const mapWrap = h('div', { class: 'map-wrap', style: { height: '280px', marginTop: '12px' } }, [h('canvas')]);
    faultCard.appendChild(mapWrap);
    root.appendChild(faultCard);
    renderFaultList(faultList);
    map?.dispose();
    map = new PlanMap(mapWrap.querySelector('canvas')!);
    map.setData(p, store.holes, store.sections);

    root.appendChild(h('div', { class: 'card note-card' }, [
      h('h3', { text: '尖灭与缺失是怎么处理的?' }),
      h('p', { text: '每个钻孔按分层记录抽取各标准层面的高程控制点: 某层在孔中缺失时, 上覆层的底界与下伏层的顶界在同一深度, 对应两个相邻层面控制点高程相同, 插值结果自然收敛为零厚度(尖灭); 层序表里勾选"尖灭/缺失"仅用于数据校验与柱状图展示, 不影响精确过孔。' }),
      h('p', { text: '断层处理: 每条断层迹线自动延长到项目范围边界, 把研究区切成若干断块; 每个层面在每个断块内用该块的钻孔(和剖面描线点)单独做普通克里金, 断层处层面不连续并保留断距。' })
    ]));
  };

  function renderLayerTable(wrap: HTMLElement) {
    const p = store.current!;
    wrap.innerHTML = '';
    const ordered = p.layers.slice().sort((a, b) => a.order - b.order);
    const table = h('table', { class: 'data-table strata-table' });
    table.appendChild(h('thead', {}, [h('tr', {}, [
      h('th', { text: '序' }), h('th', { text: '颜色' }), h('th', { text: '代号' }), h('th', { text: '地层名称' }),
      h('th', { text: '岩性' }), h('th', { text: '年代' }), h('th', { text: '尖灭' }), h('th', { text: '缺失' }), h('th', { text: '排序' }), h('th', { text: '操作' })
    ])]));
    const tb = h('tbody');
    ordered.forEach((layer, idx) => {
      const color = h('input', { class: 'input color-input', type: 'color', value: layer.color, attrs: { 'aria-label': '颜色' } }) as HTMLInputElement;
      color.addEventListener('input', () => { layer.color = color.value; void persist(); });
      const code = h('input', { class: 'input input-sm', value: layer.code }) as HTMLInputElement;
      code.addEventListener('change', () => { layer.code = code.value.trim() || layer.code; void persist(); });
      const name = h('input', { class: 'input input-sm', value: layer.name }) as HTMLInputElement;
      name.addEventListener('change', () => { layer.name = name.value.trim() || layer.name; void persist(); });
      const lith = h('input', { class: 'input input-sm', value: layer.lithology }) as HTMLInputElement;
      lith.addEventListener('change', () => { layer.lithology = lith.value; void persist(); });
      const age = h('input', { class: 'input input-sm', value: layer.age ?? '' }) as HTMLInputElement;
      age.addEventListener('change', () => { layer.age = age.value; void persist(); });
      const pinch = h('input', { type: 'checkbox', checked: layer.pinchout, attrs: { 'aria-label': '允许尖灭' } }) as HTMLInputElement;
      pinch.addEventListener('change', () => { layer.pinchout = pinch.checked; void persist(); });
      const miss = h('input', { type: 'checkbox', checked: layer.missing, attrs: { 'aria-label': '允许缺失' } }) as HTMLInputElement;
      miss.addEventListener('change', () => { layer.missing = miss.checked; void persist(); });
      const up = h('button', { class: 'btn btn-sm', text: '↑', disabled: idx === 0, on: { click: () => moveLayer(layer, -1) } });
      const down = h('button', { class: 'btn btn-sm', text: '↓', disabled: idx === ordered.length - 1, on: { click: () => moveLayer(layer, 1) } });
      const del = h('button', {
        class: 'btn btn-sm btn-danger-text', text: '删',
        on: { click: async () => {
          if (p.layers.length <= 1) { toast('至少保留一个地层', 'warn'); return; }
          const used = store.holes.some((hh) => hh.intervals.some((iv) => iv.layerId === layer.id));
          const ok = await confirmDialog(`删除地层「${layer.name}」?${used ? ' 注意: 已有钻孔分层引用该地层, 相关分层将无法着色。' : ''}`, '删除地层');
          if (!ok) return;
          p.layers = p.layers.filter((l) => l.id !== layer.id);
          reorderLayers();
          await persist();
          render();
        } }
      });
      tb.appendChild(h('tr', {}, [
        h('td', { class: 'order-cell', text: String(idx) }),
        h('td', {}, [color]),
        h('td', {}, [code]), h('td', {}, [name]), h('td', {}, [lith]), h('td', {}, [age]),
        h('td', { class: 'center' }, [pinch]), h('td', { class: 'center' }, [miss]),
        h('td', {}, [h('div', { class: 'btn-row btn-row-tight' }, [up, down])]),
        h('td', {}, [del])
      ]));
    });
    table.appendChild(tb);
    wrap.appendChild(table);
  }

  function krigingForm(): HTMLElement {
    const k = store.current!.kriging;
    const modelSel = h('select', { class: 'input' }, [
      opt('spherical', '球状模型(推荐)'), opt('gaussian', '高斯模型'), opt('exponential', '指数模型')
    ]) as HTMLSelectElement;
    modelSel.value = k.model;
    const range = h('input', { class: 'input input-num', type: 'number', value: String(k.range || 0), min: '0' }) as HTMLInputElement;
    const grid = h('input', { class: 'input input-num', type: 'number', value: String(k.gridStep), min: '1', step: '1' }) as HTMLInputElement;
    const neighbors = h('input', { class: 'input input-num', type: 'number', value: String(k.neighbors ?? 12), min: '0', max: '60' }) as HTMLInputElement;
    const note = h('p', { class: 'muted small', text: '变程填 0 自动估计; 基台自动按观测方差估计; 块金固定 0 以保证模型精确过孔; 邻域点数 0 表示全局克里金。栅格步长越小越精细, 建模越慢。' });
    const save = h('button', {
      class: 'btn btn-primary', text: '保存插值参数',
      on: { click: async () => {
        k.model = modelSel.value as typeof k.model;
        k.range = Number(range.value) || 0;
        k.gridStep = Math.max(1, Number(grid.value) || 6);
        k.neighbors = Math.max(0, Number(neighbors.value) || 0);
        await persist();
        toast('插值参数已保存, 下次建模生效', 'ok');
      } }
    });
    return h('div', { class: 'form-grid' }, [
      field('变异函数模型', modelSel), field('变程 a (m, 0=自动)', range),
      field('层面栅格步长 (m)', grid), field('局部邻域点数', neighbors),
      h('div', { class: 'field field-wide' }, [note]),
      h('div', { class: 'field field-wide' }, [save])
    ]);
  }

  function renderFaultList(wrap: HTMLElement) {
    const p = store.current!;
    wrap.innerHTML = '';
    if (p.faults.length === 0) {
      wrap.appendChild(h('p', { class: 'muted', text: '暂无断层。点击右上角"添加断层", 或载入演示数据查看 2 条交叉断层。' }));
      return;
    }
    for (const f of p.faults) wrap.appendChild(faultCard(f));
  }

  function faultCard(f: Fault): HTMLElement {
    const name = h('input', { class: 'input input-sm', value: f.name }) as HTMLInputElement;
    const color = h('input', { class: 'input color-input', type: 'color', value: f.color }) as HTMLInputElement;
    const dipDir = h('input', { class: 'input input-num', type: 'number', value: String(f.dipDirection), min: '0', max: '360' }) as HTMLInputElement;
    const dipAng = h('input', { class: 'input input-num', type: 'number', value: String(f.dipAngle), min: '1', max: '89' }) as HTMLInputElement;
    const thr = h('input', { class: 'input input-num', type: 'number', value: String(f.throw), min: '0', step: '0.5' }) as HTMLInputElement;
    const down = h('select', { class: 'input input-sm' }, [opt('left', '走向左侧下降'), opt('right', '走向右侧下降')]) as HTMLSelectElement;
    down.value = f.downSide;
    const trace = h('textarea', { class: 'input textarea trace-input', rows: 3, placeholder: '迹线折点, 每行 x,y (项目坐标米)', value: f.trace.map((pt) => `${pt.x},${pt.y}`).join('\n') }) as HTMLTextAreaElement;
    const msg = h('span', { class: 'muted small' });

    const collect = (): string | null => {
      f.name = name.value.trim() || f.name;
      f.color = color.value;
      f.dipDirection = Number(dipDir.value) || 0;
      f.dipAngle = Math.min(89, Math.max(1, Number(dipAng.value) || 70));
      f.throw = Math.max(0, Number(thr.value) || 0);
      f.downSide = down.value as Fault['downSide'];
      const pts: { x: number; y: number }[] = [];
      for (const line of trace.value.split(/\r?\n/)) {
        const m = line.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,，\t]\s*(-?\d+(?:\.\d+)?)$/);
        if (m) pts.push({ x: Number(m[1]), y: Number(m[2]) });
      }
      if (pts.length < 2) return '迹线至少需要 2 个有效折点(每行 x,y)';
      f.trace = pts;
      return null;
    };

    const saveBtn = h('button', {
      class: 'btn btn-sm btn-primary', text: '保存断层',
      on: { click: async () => {
        const err = collect();
        if (err) { msg.textContent = '⚠ ' + err; return; }
        msg.textContent = '✓ 已保存';
        await persist();
        map?.setData(store.current!, store.holes, store.sections);
        toast(`断层 ${f.name} 已保存`, 'ok');
      } }
    });
    const delBtn = h('button', {
      class: 'btn btn-sm btn-danger-text', text: '删除断层',
      on: { click: async () => {
        const ok = await confirmDialog(`删除断层「${f.name}」?`, '删除断层');
        if (!ok) return;
        store.current!.faults = store.current!.faults.filter((x) => x.id !== f.id);
        await persist();
        render();
      } }
    });
    return h('div', { class: 'fault-card' }, [
      h('div', { class: 'fault-head' }, [h('span', { class: 'color-dot', style: { background: f.color } }), name, color, saveBtn, delBtn]),
      h('div', { class: 'form-grid fault-grid' }, [
        field('倾向方位角(度,0=北)', dipDir),
        field('倾角(度)', dipAng),
        field('垂直断距(m)', thr),
        field('下降盘', down),
        field('地表迹线折点', trace, { wide: true })
      ]),
      msg
    ]);
  }

  async function addLayer() {
    const p = store.current!;
    const order = p.layers.reduce((m2, l) => Math.max(m2, l.order), -1) + 1;
    p.layers.push({
      id: `L-new-${Date.now().toString(36)}`, code: `L${order + 1}`, name: `新地层${order + 1}`,
      lithology: '待描述岩性', color: ['#a3e635', '#22d3ee', '#f472b6', '#fbbf24'][order % 4],
      age: '?', order, pinchout: true, missing: true
    });
    await persist();
    render();
    toast('已添加地层, 请填写代号和名称', 'ok');
  }

  async function addFault() {
    const p = store.current!;
    const cx = (p.extent.xmin + p.extent.xmax) / 2;
    const cy = (p.extent.ymin + p.extent.ymax) / 2;
    p.faults.push({
      id: `F-new-${Date.now().toString(36)}`, projectId: p.id, name: `F${p.faults.length + 1}断层`,
      trace: [{ x: cx - 200, y: cy - 120 }, { x: cx, y: cy }, { x: cx + 200, y: cy + 120 }],
      dipDirection: 110, dipAngle: 70, throw: 8, downSide: 'left', color: '#e05252'
    });
    await persist();
    render();
    toast('已添加断层, 请编辑产状与迹线', 'ok');
  }

  function moveLayer(layer: LayerDef, dir: -1 | 1) {
    const ordered = store.current!.layers.slice().sort((a, b) => a.order - b.order);
    const i = ordered.findIndex((l) => l.id === layer.id);
    const j = i + dir;
    if (j < 0 || j >= ordered.length) return;
    const oi = ordered[i].order;
    ordered[i].order = ordered[j].order;
    ordered[j].order = oi;
    reorderLayers();
    void persist().then(render);
  }

  function reorderLayers() {
    store.current!.layers.sort((a, b) => a.order - b.order).forEach((l, i) => { l.order = i; });
  }

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  async function persist() {
    // 输入过程中高频触发时做简单合并
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      await store.saveCurrentProject();
    }, 250);
    // 关键动作(按钮)需要立即落盘
    await store.saveCurrentProject();
  }

  render();
  return () => map?.dispose();
}

function opt(value: string, label: string): HTMLOptionElement {
  return h('option', { attrs: { value } }, [label]) as HTMLOptionElement;
}
