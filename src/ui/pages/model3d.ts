// 三维模型页: WebGL2 地质体渲染 + 图层显隐/透明度/剥层 + 视角预设 +
// 过孔精度报告 + 体积表 + OBJ/JSON/CSV 导出 + 标准量化验收 + 剖面帘。
import { h, toast, modal, loadingOverlay, fmt } from '../dom';
import { store } from '../state';
import { GeoScene, type SceneState, type LayerViewState } from '../../render/scene3d';
import { evaluateFidelity } from '../../core/geo/fidelity';
import { computeVolumes, formatVolume } from '../../core/geo/volume';
import { buildSectionProfileWithHoles } from '../../core/geo/slice';
import { exportObj, exportProjectJson, volumesToCsv, downloadTextFile } from '../../core/io/exportModel';
import { runDemoAcceptance } from '../../core/acceptance';
import type { GeologicalModel } from '../../core/geo/model';

export function mountModel(root: HTMLElement): () => void {
  let scene: GeoScene | null = null;
  let model: GeologicalModel | null = null;
  let disposed = false;

  root.innerHTML = '';
  const page = h('div', { class: 'model-page' });

  // ---------- 左控制栏 ----------
  const left = h('div', { class: 'panel model-controls' });
  left.appendChild(h('div', { class: 'panel-head' }, [h('h2', { text: '模型控制' })]));

  const modeSel = h('select', { class: 'input' }, [
    h('option', { attrs: { value: 'surface' } }, ['层面实体(光滑)']),
    h('option', { attrs: { value: 'voxel' } }, ['体素模型(离散)'])
  ]) as HTMLSelectElement;
  left.appendChild(controlBlock('渲染模式', modeSel));

  const layerList = h('div', { class: 'layer-list' });
  left.appendChild(controlBlock('地层(按岩性着色)', layerList));

  const masterAlpha = h('input', { type: 'range', min: '0.15', max: '1', step: '0.05', value: '1', class: 'range' }) as HTMLInputElement;
  const alphaVal = h('span', { class: 'range-val', text: '100%' });
  masterAlpha.addEventListener('input', () => {
    alphaVal.textContent = `${Math.round(Number(masterAlpha.value) * 100)}%`;
    scene?.updateState({ masterAlpha: Number(masterAlpha.value) });
  });
  left.appendChild(controlBlock('整体透明度', h('div', { class: 'range-row' }, [masterAlpha, alphaVal])));

  const peelEnable = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const peelZ = h('input', { type: 'range', min: '-150', max: '100', step: '1', value: '40', class: 'range' }) as HTMLInputElement;
  const peelVal = h('span', { class: 'range-val', text: 'z=40m' });
  peelEnable.addEventListener('change', () => {
    scene?.updateState({ peelEnabled: peelEnable.checked, peelZ: Number(peelZ.value) });
  });
  peelZ.addEventListener('input', () => {
    peelVal.textContent = `z=${peelZ.value}m`;
    if (!peelEnable.checked) { peelEnable.checked = true; scene?.updateState({ peelEnabled: true }); }
    scene?.updateState({ peelZ: Number(peelZ.value) });
  });
  left.appendChild(controlBlock('剥层(裁去高程以上)', h('div', {}, [
    h('label', { class: 'switch-label' }, [peelEnable, ' 启用水平剥层']),
    h('div', { class: 'range-row' }, [peelZ, peelVal])
  ])));

  const toggles = h('div', { class: 'toggle-grid' }, [
    toggle('显示断层', true, (v) => scene?.updateState({ showFaults: v })),
    toggle('显示钻孔', true, (v) => scene?.updateState({ showHoles: v })),
    toggle('范围线框', true, (v) => scene?.updateState({ showFrame: v })),
    toggle('自动旋转', false, (v) => scene?.updateState({ autoRotate: v }))
  ]);
  left.appendChild(controlBlock('显示要素', toggles));

  const viewRow = h('div', { class: 'btn-row btn-wrap' }, [
    viewBtn('透视', () => scene?.preset('persp')),
    viewBtn('俯视', () => scene?.preset('top')),
    viewBtn('正视X-Z', () => scene?.preset('front')),
    viewBtn('侧视Y-Z', () => scene?.preset('side'))
  ]);
  left.appendChild(controlBlock('视角', viewRow));

  const gridSel = h('select', { class: 'input' }, [
    h('option', { attrs: { value: '10' } }, ['快速(10m栅格)']),
    h('option', { attrs: { value: '6' } }, ['标准(6m栅格)']),
    h('option', { attrs: { value: '3' } }, ['精细(3m栅格, 较慢)'])
  ]) as HTMLSelectElement;
  gridSel.value = String(store.current?.kriging.gridStep ?? 6);
  gridSel.addEventListener('change', () => rebuildWithGrid(Number(gridSel.value)));
  left.appendChild(controlBlock('插值栅格精度', gridSel));

  // 剖面帘
  const sectionSel = h('select', { class: 'input' }, [h('option', { attrs: { value: '' } }, ['选择剖面…']),
    ...store.sections.map((s) => h('option', { attrs: { value: s.id } }, [s.name]))]) as HTMLSelectElement;
  const curtainBtn = h('button', { class: 'btn btn-sm btn-primary', text: '在3D中显示剖面', on: { click: () => showCurtain(sectionSel.value) } });
  const curtainOff = h('button', { class: 'btn btn-sm', text: '清除', on: { click: () => scene?.clearSection() } });
  left.appendChild(controlBlock('任意剖面帘', h('div', { class: 'stack' }, [sectionSel, h('div', { class: 'btn-row' }, [curtainBtn, curtainOff])])));

  const exportRow = h('div', { class: 'btn-row btn-wrap' }, [
    h('button', { class: 'btn btn-sm', text: '导出 OBJ', on: { click: () => exportObjFile() } }),
    h('button', { class: 'btn btn-sm', text: '导出 JSON', on: { click: () => exportJsonFile() } }),
    h('button', { class: 'btn btn-sm', text: '导出体积CSV', on: { click: () => exportVolumeCsv() } })
  ]);
  left.appendChild(controlBlock('成果导出', exportRow));

  const acceptBtn = h('button', { class: 'btn btn-accent', text: '🧪 运行标准验收(60孔/2断层)', on: { click: () => runAcceptanceModal() } });
  left.appendChild(h('div', { class: 'panel-foot' }, [acceptBtn]));

  // ---------- 中间 3D 画布 ----------
  const center = h('div', { class: 'model-center' }, [
    h('div', { class: 'canvas-card' }, [
      h('canvas', { class: 'gl-canvas' }),
      h('div', { class: 'canvas-hint', text: '左键拖动旋转 · 右键/Shift拖动平移 · 滚轮缩放' }),
      h('div', { class: 'canvas-badge', id: 'model-badge', text: '建模中…' })
    ])
  ]);

  // ---------- 右报告栏 ----------
  const right = h('div', { class: 'panel model-report' });
  right.appendChild(h('div', { class: 'panel-head' }, [h('h2', { text: '模型校验与体积' })]));
  const reportBody = h('div', { class: 'report-body' }, [h('p', { class: 'muted', text: '正在计算…' })]);
  right.appendChild(reportBody);

  page.append(left, center, right);
  root.appendChild(page);

  // 初始化场景(先给默认 state, 模型到达后 setModel)
  const canvas = center.querySelector('canvas')! as HTMLCanvasElement;
  let viewState: LayerViewState[] = [];
  const sceneState: SceneState = {
    mode: 'surface',
    layers: viewState,
    masterAlpha: 1,
    showFaults: true,
    showHoles: true,
    showFrame: true,
    peelEnabled: false,
    peelZ: 40,
    autoRotate: false
  };
  try {
    scene = new GeoScene(canvas, sceneState);
  } catch (err) {
    reportBody.innerHTML = '';
    reportBody.appendChild(h('div', { class: 'error-box', text: (err as Error).message }));
    return () => {};
  }
  modeSel.addEventListener('change', () => {
    // 注意: 不能预先改写 sceneState.mode —— GeoScene.updateState 用 patch 与当前 state
    // 的 mode 对比来判断是否需要重建几何; 先改会让 modeChanged 恒为 false。
    scene?.updateState({ mode: modeSel.value as SceneState['mode'] });
    renderLayerList();
  });

  // 建模
  void (async () => {
    const lo = loadingOverlay('正在执行断层分侧克里金插值与栅格化…');
    try {
      model = await store.rebuildModel();
      if (disposed) return;
      viewState = model.layers.map(() => ({ visible: true, alpha: 1 }));
      sceneState.layers = viewState;
      scene?.setModel(model, store.holes);
      renderLayerList();
      renderReport(model);
      const badge = document.getElementById('model-badge');
      if (badge) {
        badge.textContent = `建模 ${model.buildMs.toFixed(0)}ms · 栅格 ${model.gridStep}m · ${model.signatureList.length} 断块`;
        badge.className = 'canvas-badge badge-ok';
      }
      lo.close();
    } catch (err) {
      lo.close();
      const badge = document.getElementById('model-badge');
      if (badge) { badge.textContent = '建模失败'; badge.className = 'canvas-badge badge-err'; }
      reportBody.innerHTML = '';
      reportBody.appendChild(h('div', { class: 'error-box', text: '建模失败: ' + (err as Error).message }));
      toast('建模失败: ' + (err as Error).message, 'err', 6000);
    }
  })();

  function renderLayerList() {
    if (!model) return;
    layerList.innerHTML = '';
    model.layers.forEach((layer, j) => {
      const vs = viewState[j] ?? { visible: true, alpha: 1 };
      const eye = h('input', { type: 'checkbox', checked: vs.visible, attrs: { title: '显示/隐藏该层' } }) as HTMLInputElement;
      eye.addEventListener('change', () => {
        vs.visible = eye.checked;
        if (sceneState.mode === 'voxel') scene?.updateState({ layers: sceneState.layers });
      });
      const op = h('input', { type: 'range', min: '0.08', max: '1', step: '0.02', value: String(vs.alpha), class: 'range range-sm' }) as HTMLInputElement;
      op.addEventListener('input', () => {
        vs.alpha = Number(op.value);
        scene?.updateState({ layers: sceneState.layers });
      });
      layerList.appendChild(h('div', { class: `layer-row ${vs.visible ? '' : 'layer-hidden'}` }, [
        h('span', { class: 'color-dot', style: { background: layer.color } }),
        h('div', { class: 'layer-meta' }, [
          h('div', { class: 'layer-name', text: `${layer.code} ${layer.name}` }),
          h('div', { class: 'layer-op' }, [eye, op])
        ])
      ]));
    });
  }

  function renderReport(m: GeologicalModel) {
    const fidelity = evaluateFidelity(m, store.holes);
    const vol = computeVolumes(m);
    reportBody.innerHTML = '';

    const accCard = h('div', { class: 'report-card' }, [
      h('h3', { text: '过钻孔精度' }),
      h('div', { class: `metric-hero ${fidelity.pass ? 'ok' : 'bad'}` }, [
        h('div', { class: 'metric-value', text: `${(fidelity.maxErr * 100).toFixed(3)} cm` }),
        h('div', { class: 'metric-label', text: `最大分层深度误差 / 门槛 5 cm ${fidelity.pass ? '✓ 通过' : '✗ 超标'}` })
      ]),
      metricRow('平均误差', `${(fidelity.meanErr * 1000).toFixed(4)} mm`),
      metricRow('校验接触点', String(fidelity.totalContacts)),
      metricRow('钻孔数', String(store.holes.length))
    ]);
    const worst = fidelity.reports.slice(0, 6).map((r) => h('tr', {}, [
      h('td', { text: r.name }), h('td', { class: 'num', text: `${(r.maxDepthErr * 100).toFixed(3)} cm` }), h('td', { class: 'num muted', text: r.worstContact.length > 18 ? r.worstContact.slice(0, 18) + '…' : r.worstContact })
    ]));
    accCard.appendChild(h('table', { class: 'data-table compact report-table' }, [
      h('thead', {}, [h('tr', {}, [h('th', { text: '钻孔' }), h('th', { text: '最大误差' }), h('th', { text: '最差点' })])]),
      h('tbody', {}, worst)
    ]));
    reportBody.appendChild(accCard);

    const volCard = h('div', { class: 'report-card' }, [
      h('h3', { text: '分层体积(栅格积分)' }),
      ...vol.volumes.map((v) => h('div', { class: 'vol-row' }, [
        h('span', { class: 'color-dot', style: { background: v.color } }),
        h('span', { class: 'vol-name', text: `${v.code} ${v.name}` }),
        h('span', { class: 'vol-val', text: formatVolume(v.volumeM3) }),
        h('span', { class: 'vol-thick muted', text: `均厚${v.meanThickness.toFixed(1)}m` })
      ])),
      h('div', { class: 'vol-total', text: `总体积 ${formatVolume(vol.totalVolumeM3)}` })
    ]);
    reportBody.appendChild(volCard);

    const infoCard = h('div', { class: 'report-card' }, [
      h('h3', { text: '模型信息' }),
      metricRow('构建耗时', `${m.buildMs.toFixed(0)} ms`),
      metricRow('栅格', `${m.gridNx}×${m.gridNy} @ ${m.gridStep}m`),
      metricRow('断层分区', m.signatureList.join(' / ')),
      metricRow('控制点条目', String(m.controlCounts.reduce((s, c) => s + c.count, 0))),
      ...(m.warnings.length ? [h('div', { class: 'warn-box' }, [h('strong', { text: `告警 ${m.warnings.length} 条` }), ...m.warnings.slice(0, 3).map((w) => h('div', { class: 'small', text: w }))])] : [h('div', { class: 'ok-text small', text: '✓ 无数据告警' })])
    ]);
    reportBody.appendChild(infoCard);
  }

  async function rebuildWithGrid(step: number) {
    if (!store.current) return;
    const lo = loadingOverlay(`以 ${step}m 栅格重建模型…`);
    try {
      model = await store.rebuildModel(step);
      scene?.setModel(model, store.holes);
      renderReport(model);
      const badge = document.getElementById('model-badge');
      if (badge) badge.textContent = `建模 ${model.buildMs.toFixed(0)}ms · 栅格 ${step}m`;
      toast(`已按 ${step}m 栅格重建`, 'ok');
    } catch (err) {
      toast('重建失败: ' + (err as Error).message, 'err');
    } finally {
      lo.close();
    }
  }

  function showCurtain(sectionId: string) {
    if (!model) { toast('模型尚未构建完成', 'warn'); return; }
    const sec = store.sections.find((s) => s.id === sectionId);
    const line = sec?.line ?? store.sections[0]?.line;
    if (!line) { toast('请先在"剖面"页创建剖面', 'warn'); return; }
    const profile = buildSectionProfileWithHoles(model, store.holes, line, { sampleStep: 2 });
    scene?.showSection(profile, model.layers);
    scene?.setSectionVisible(true);
    toast(`剖面帘已加入 3D 场景(切片耗时 ${profile.elapsedMs.toFixed(0)}ms)`, 'ok');
  }

  function exportObjFile() {
    if (!model || !store.current) return;
    downloadTextFile(`geo3d-${store.current.id}-model.obj`, exportObj(store.current, model), 'text/plain');
    toast('OBJ 已导出(含各层实体与断层面)', 'ok');
  }
  function exportJsonFile() {
    if (!model || !store.current) return;
    const vol = computeVolumes(model);
    downloadTextFile(`geo3d-${store.current.id}.json`, exportProjectJson(store.current, store.holes, store.sections, model, vol), 'application/json');
    toast('JSON 工程包已导出', 'ok');
  }
  function exportVolumeCsv() {
    if (!model) return;
    downloadTextFile('layer-volumes.csv', volumesToCsv(computeVolumes(model)), 'text/csv');
    toast('体积 CSV 已导出', 'ok');
  }

  function runAcceptanceModal() {
    const lo = loadingOverlay('运行 60孔/2断层 标准验收(建模+切片+体素+RMSE)…');
    setTimeout(() => {
      try {
        const r = runDemoAcceptance();
        lo.close();
        const body = h('div', { class: 'acceptance-report' }, [
          h('div', { class: `metric-hero ${r.accuracyPass && r.slicePerfPass ? 'ok' : 'bad'}` }, [
            h('div', { class: 'metric-value', text: r.accuracyPass ? '✓ 全部达标' : '✗ 未达标' }),
            h('div', { class: 'metric-label', text: `过孔最大误差 ${(r.maxBoreholeDepthErr * 100).toFixed(4)} cm (<5cm) · 切片 ${r.sliceMs}ms (<1000ms)` })
          ]),
          h('div', { class: 'acc-grid' }, [
            accMetric('钻孔/断层/地层', `${r.boreholeCount} / ${r.faultCount} / ${r.layerCount}`),
            accMetric('建模耗时', `${r.buildMs} ms`),
            accMetric('主剖面采样', `${r.sliceSamples} 点`),
            accMetric('附加切片耗时', `${r.extraSliceMs.join(', ')} ms`),
            accMetric('真值网格RMSE', `${r.truthRmse} m`),
            accMetric('接触点总数', String(r.boreholeReports.reduce((s, b) => s + b.contactCount, 0)))
          ]),
          h('h3', { text: '断层错距恢复' }),
          h('table', { class: 'data-table compact' }, [
            h('thead', {}, [h('tr', {}, [h('th', { text: '断层' }), h('th', { text: '真值断距' }), h('th', { text: '剖面实测' })])]),
            h('tbody', {}, r.faultJumps.map((f) => h('tr', {}, [h('td', { text: f.faultName }), h('td', { text: `${f.expectedThrow} m` }), h('td', { text: `${f.measuredJump} m` })])))
          ]),
          h('h3', { text: '各孔最大误差 Top8' }),
          h('table', { class: 'data-table compact' }, [
            h('thead', {}, [h('tr', {}, [h('th', { text: '钻孔' }), h('th', { text: '最大误差' }), h('th', { text: '平均' })])]),
            h('tbody', {}, r.boreholeReports.slice(0, 8).map((b) => h('tr', {}, [h('td', { text: b.name }), h('td', { text: `${(b.maxDepthErr * 1000).toFixed(6)} mm` }), h('td', { text: `${(b.meanDepthErr * 1000).toFixed(6)} mm` })])))
          ]),
          h('h3', { text: '分层体积' }),
          h('table', { class: 'data-table compact' }, [
            h('thead', {}, [h('tr', {}, [h('th', { text: '层' }), h('th', { text: '体积' }), h('th', { text: '平均厚' })])]),
            h('tbody', {}, r.volumes.map((v) => h('tr', {}, [h('td', { text: `${v.code} ${v.name}` }), h('td', { text: formatVolume(v.volumeM3) }), h('td', { text: `${v.meanThickness.toFixed(2)} m` })])))
          ])
        ]);
        modal('标准量化验收报告 (与 npm run verify 同一管线)', body, { width: 860 });
      } catch (err) {
        lo.close();
        toast('验收运行失败: ' + (err as Error).message, 'err', 6000);
      }
    }, 60);
  }

  return () => {
    disposed = true;
    scene?.dispose();
  };
}

function controlBlock(title: string, content: HTMLElement): HTMLElement {
  return h('div', { class: 'control-block' }, [h('div', { class: 'control-title', text: title }), content]);
}
function viewBtn(text: string, fn: () => void): HTMLElement {
  return h('button', { class: 'btn btn-sm', text, on: { click: fn } });
}
function toggle(label: string, checked: boolean, fn: (v: boolean) => void): HTMLElement {
  const cb = h('input', { type: 'checkbox', checked }) as HTMLInputElement;
  cb.addEventListener('change', () => fn(cb.checked));
  return h('label', { class: 'switch-label toggle-item' }, [cb, ` ${label}`]);
}
function metricRow(k: string, v: string): HTMLElement {
  return h('div', { class: 'metric-row' }, [h('span', { class: 'muted', text: k }), h('strong', { text: v })]);
}
function accMetric(k: string, v: string): HTMLElement {
  return h('div', { class: 'acc-metric' }, [h('div', { class: 'acc-metric-v', text: v }), h('div', { class: 'acc-metric-k', text: k })]);
}
