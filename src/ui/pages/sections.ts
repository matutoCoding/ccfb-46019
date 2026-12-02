// 剖面页: 导入剖面图片 -> 两点标定像素/真实坐标 -> 描层界线(存为 SectionBoundary)
// -> 描线点可参与克里金; 钻孔按剖面线投影后以柱状叠加在图上, 实现"剖面-钻孔联动"。
// 无图片的剖面线使用直接 (s,z) 矢量画布。
import { h, toast, modal, pickFile, readFileAsDataUrl, confirmDialog } from '../dom';
import { store } from '../state';
import { PlanMap } from '../../render/map2d';
import { go } from '../router';
import { field } from './projects';
import { uid } from '../../core/rng';
import type { Borehole, LayerDef, Pt, Section, SectionBoundary, SectionCalibration, SectionLine } from '../../core/types';

type Tool = 'trace' | 'select' | 'calibrate';

interface Projected { hole: Borehole; s: number; lateral: number }

function projectHoles(line: SectionLine, holes: Borehole[], buffer = 90): Projected[] {
  const dx = line.b.x - line.a.x;
  const dy = line.b.y - line.a.y;
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
  const out: Projected[] = [];
  for (const hh of holes) {
    const rx = hh.x - line.a.x;
    const ry = hh.y - line.a.y;
    const s = rx * ux + ry * uy;
    const lat = rx * nx + ry * ny;
    if (s >= -buffer && s <= L + buffer && Math.abs(lat) <= buffer) out.push({ hole: hh, s: Math.max(0, Math.min(L, s)), lateral: lat });
  }
  return out.sort((a, b) => a.s - b.s);
}

/** 标定仿射: 真实(s,z) -> 图像像素 */
function calToPixel(cal: SectionCalibration, s: number, z: number): Pt {
  const kx = (cal.pB.x - cal.pA.x) / (cal.sB - cal.sA || 1);
  const ky = (cal.pB.y - cal.pA.y) / (cal.zB - cal.zA || 1);
  return { x: cal.pA.x + (s - cal.sA) * kx, y: cal.pA.y + (z - cal.zA) * ky };
}
/** 图像像素 -> 真实(s,z) */
function pixelToCal(cal: SectionCalibration, px: number, py: number): { s: number; z: number } {
  const kx = (cal.sB - cal.sA) / (cal.pB.x - cal.pA.x || 1);
  const ky = (cal.zB - cal.zA) / (cal.pB.y - cal.pA.y || 1);
  return { s: cal.sA + (px - cal.pA.x) * kx, z: cal.zA + (py - cal.pA.y) * ky };
}

export function mountSections(root: HTMLElement): () => void {
  let map: PlanMap | null = null;
  let currentId: string | null = store.sections[0]?.id ?? null;
  let digitizer: Digitizer | null = null;

  const render = () => {
    root.innerHTML = '';
    if (!store.current) {
      root.appendChild(h('div', { class: 'card empty-card' }, [h('h2', { text: '请先选择项目' }), h('button', { class: 'btn btn-primary', text: '去项目页', on: { click: () => go('projects') } })]));
      return;
    }
    if (!currentId && store.sections.length > 0) currentId = store.sections[0].id;

    const head = h('div', { class: 'page-head' }, [
      h('div', {}, [h('h1', { text: '剖面图与层界线描图' }), h('p', { class: 'page-sub', text: '导入勘探剖面图, 标定后描层界线; 描线与钻孔投影联动, 勾选后作为控制点参与克里金' })]),
      h('div', { class: 'btn-row' }, [
        h('button', { class: 'btn btn-primary', text: '＋ 导入剖面图', on: { click: () => uploadImage() } })
      ])
    ]);
    root.appendChild(head);

    const layout = h('div', { class: 'sections-layout' });
    // 左栏
    const left = h('div', { class: 'sections-left' });
    const listCard = h('div', { class: 'card' }, [h('h2', { text: `剖面列表 (${store.sections.length})` })]);
    const listEl = h('div', { class: 'section-list' });
    listCard.appendChild(listEl);
    left.appendChild(listCard);

    const mapCard = h('div', { class: 'card' }, [
      h('div', { class: 'card-title-row' }, [h('h2', { text: '剖面线平面位置' }),
        h('button', { class: 'btn btn-sm', text: '在地图上画线', on: { click: () => map?.setMode('draw') } })])
    ]);
    const mapWrap = h('div', { class: 'map-wrap', style: { height: '240px' } }, [h('canvas')]);
    mapCard.appendChild(mapWrap);
    left.appendChild(mapCard);

    const linkCard = h('div', { class: 'card' }, [h('h2', { text: '钻孔联动(投影到剖面线)' }), h('div', { class: 'link-table-wrap' })]);
    left.appendChild(linkCard);
    layout.appendChild(left);

    // 右栏: 描图器
    const right = h('div', { class: 'sections-right' });
    layout.appendChild(right);
    root.appendChild(layout);

    renderList(listEl);
    map?.dispose();
    map = new PlanMap(mapWrap.querySelector('canvas')!, {
      onDrawComplete: (line) => {
        void createVectorSection(line);
      },
      onLineChange: (line) => {
        const sec = store.sections.find((s) => s.id === currentId);
        if (sec) { sec.line = line; void store.putSection(sec); digitizer?.setSection(sec); renderLinkTable(linkCard.querySelector('.link-table-wrap')!); }
      },
      onHoleClick: (hole) => { map?.selectHole(hole.id); toast(`钻孔 ${hole.name}: X=${hole.x.toFixed(1)} Y=${hole.y.toFixed(1)} 高程=${hole.collarElev.toFixed(2)}`, 'info'); }
    });
    map.setData(store.current, store.holes, store.sections);
    const cur = store.sections.find((s) => s.id === currentId) ?? null;
    if (cur) { map.setActiveLine(cur.line, 'edit'); map.activeSectionId = cur.id; }

    renderLinkTable(linkCard.querySelector('.link-table-wrap')!);
    renderDigitizer(right, cur);
  };

  function renderList(el: HTMLElement) {
    el.innerHTML = '';
    if (store.sections.length === 0) {
      el.appendChild(h('p', { class: 'muted small', text: '还没有剖面。可导入图片, 或在地图上画一条剖面线。' }));
      return;
    }
    for (const sec of store.sections) {
      const active = sec.id === currentId;
      el.appendChild(h('div', {
        class: `section-item ${active ? 'active' : ''}`,
        on: { click: () => { currentId = sec.id; render(); } }
      }, [
        h('div', { class: 'section-item-name', text: sec.name }),
        h('div', { class: 'section-item-meta', text: `${sec.boundaries.length} 条界线 · ${sec.imageDataUrl ? '含图片' : '矢量'}${sec.calibration ? ' · 已标定' : ''}` }),
        h('button', {
          class: 'icon-btn danger', text: '🗑', title: '删除剖面',
          on: { click: async (e) => {
            e.stopPropagation();
            const ok = await confirmDialog(`删除剖面「${sec.name}」?`, '删除剖面');
            if (!ok) return;
            await store.removeSection(sec.id);
            if (currentId === sec.id) currentId = store.sections[0]?.id ?? null;
            render();
          } }
        })
      ]));
    }
  }

  function renderLinkTable(wrap: HTMLElement) {
    wrap.innerHTML = '';
    const sec = store.sections.find((s) => s.id === currentId);
    if (!sec) { wrap.appendChild(h('p', { class: 'muted small', text: '选择一条剖面查看联动钻孔。' })); return; }
    const projected = projectHoles(sec.line, store.holes);
    if (projected.length === 0) { wrap.appendChild(h('p', { class: 'muted small', text: '剖面线 90m 缓冲内没有钻孔。' })); return; }
    const table = h('table', { class: 'data-table compact' });
    table.appendChild(h('thead', {}, [h('tr', {}, [h('th', { text: '钻孔' }), h('th', { text: '桩号s(m)' }), h('th', { text: '偏距(m)' }), h('th', { text: '分层' })])]));
    const tb = h('tbody');
    for (const pr of projected) {
      tb.appendChild(h('tr', { class: 'clickable', on: { click: () => map?.selectHole(pr.hole.id) } }, [
        h('td', { text: pr.hole.name }), h('td', { text: pr.s.toFixed(0) }), h('td', { text: pr.lateral.toFixed(0) }), h('td', { text: String(pr.hole.intervals.length) })
      ]));
    }
    table.appendChild(tb);
    wrap.appendChild(table);
  }

  function renderDigitizer(container: HTMLElement, sec: Section | null) {
    container.innerHTML = '';
    if (!sec) {
      container.appendChild(h('div', { class: 'card empty-card' }, [
        h('h2', { text: '剖面描图区' }),
        h('p', { text: '从左侧选择剖面, 或导入一张剖面图(支持 jpg/png), 也可以在平面地图上直接画剖面线。' })
      ]));
      return;
    }
    const toolbar = h('div', { class: 'digitizer-toolbar' });
    const horizonOpts = [
      ...store.current!.layers.map((l, i) => ({ value: String(i), label: `H${i} ${l.code} ${l.name}顶界`, color: l.color })),
      { value: String(store.current!.layers.length), label: `H${store.current!.layers.length} 基底`, color: '#e2e8f0' }
    ];
    const horizonSel = h('select', { class: 'input input-sm' }, horizonOpts.map((o) => h('option', { attrs: { value: o.value }, style: { color: o.color } }, [o.label])));
    horizonSel.value = '0';
    const toolBtns: Record<Tool, HTMLButtonElement> = {} as Record<Tool, HTMLButtonElement>;
    const setTool = (t: Tool) => {
      digitizer?.setTool(t);
      for (const k of Object.keys(toolBtns) as Tool[]) toolBtns[k].classList.toggle('btn-active', k === t);
    };
    toolBtns.trace = h('button', { class: 'btn btn-sm btn-active', text: '✏ 描界线', on: { click: () => setTool('trace') } });
    toolBtns.select = h('button', { class: 'btn btn-sm', text: '◧ 选界线', on: { click: () => setTool('select') } });
    toolBtns.calibrate = h('button', { class: 'btn btn-sm', text: '⊕ 标定', on: { click: () => setTool('calibrate') } });
    const undoBtn = h('button', { class: 'btn btn-sm', text: '↶ 撤点', on: { click: () => digitizer?.undo() } });
    const finishBtn = h('button', { class: 'btn btn-sm btn-primary', text: '✓ 完成界线', on: { click: () => digitizer?.finishDraft() } });
    const linkToggle = h('label', { class: 'switch-label' }, [h('input', { type: 'checkbox', checked: true, on: { change: (e) => digitizer?.setLinkage((e.target as HTMLInputElement).checked) } }), ' 钻孔联动叠加']);
    toolbar.append(horizonSel, toolBtns.trace, toolBtns.select, toolBtns.calibrate, undoBtn, finishBtn, linkToggle);
    container.appendChild(toolbar);

    if (sec.imageDataUrl && !sec.calibration) {
      container.appendChild(h('div', { class: 'warn-banner', text: '⚠ 该剖面图尚未标定: 点"标定"后在图上依次点两个已知坐标点, 并输入对应的桩号/高程。' }));
    }

    const canvasWrap = h('div', { class: 'digitizer-canvas-wrap' }, [h('canvas', { class: 'digitizer-canvas' })]);
    container.appendChild(canvasWrap);

    const boundaryPanel = h('div', { class: 'card boundary-panel' }, [
      h('h2', { text: `已描层界线 (${sec.boundaries.length})` }),
      h('div', { class: 'boundary-list' })
    ]);
    container.appendChild(boundaryPanel);

    digitizer = new Digitizer(canvasWrap.querySelector('canvas')!, sec, store.current!.layers, {
      getHorizon: () => Number(horizonSel.value),
      onSaved: async () => {
        await store.putSection(sec);
        renderBoundaryList(boundaryPanel.querySelector('.boundary-list')!, sec);
        renderList(root.querySelector('.section-list')!);
        map?.setData(store.current!, store.holes, store.sections);
      },
      onCalibrateNeeded: (pA: Pt, pB: Pt) => openCalibrationModal(sec, pA, pB, () => render())
    });
    renderBoundaryList(boundaryPanel.querySelector('.boundary-list')!, sec);
  }

  function renderBoundaryList(el: HTMLElement, sec: Section) {
    el.innerHTML = '';
    if (sec.boundaries.length === 0) { el.appendChild(h('p', { class: 'muted small', text: '还没有描线。选择层位后在图上逐点单击, 双击或点"完成界线"提交。' })); return; }
    const layers = store.current!.layers;
    for (const b of sec.boundaries) {
      const color = b.horizonIndex < layers.length ? layers[b.horizonIndex].color : '#e2e8f0';
      const cb = h('input', { type: 'checkbox', checked: b.includeInModel, attrs: { title: '参与克里金建模' } }) as HTMLInputElement;
      cb.addEventListener('change', async () => { b.includeInModel = cb.checked; await store.putSection(sec); toast(cb.checked ? `界线「${b.label}」将参与建模` : `界线「${b.label}」不参与建模`, 'info'); });
      el.appendChild(h('div', { class: 'boundary-item' }, [
        h('span', { class: 'color-dot', style: { background: color } }),
        h('span', { class: 'boundary-label', text: b.label ?? `H${b.horizonIndex}` }),
        h('span', { class: 'muted small', text: `${b.points.length}点` }),
        h('label', { class: 'switch-label small', title: '作为控制点参与克里金' }, [cb, ' 建模']),
        h('button', {
          class: 'icon-btn danger', text: '🗑', title: '删除界线',
          on: { click: async () => {
            sec.boundaries = sec.boundaries.filter((x) => x.id !== b.id);
            await store.putSection(sec);
            toast('界线已删除', 'ok');
            render();
          } }
        })
      ]));
    }
  }

  async function uploadImage() {
    const file = await pickFile('image/*');
    if (!file) return;
    const dataUrl = await readFileAsDataUrl(file);
    const img = new Image();
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = reject; img.src = dataUrl; });
    const p = store.current!;
    const cx = (p.extent.xmin + p.extent.xmax) / 2;
    const cy = (p.extent.ymin + p.extent.ymax) / 2;
    const L = Math.min(p.extent.xmax - p.extent.xmin, 900) * 0.7;
    const sec: Section = {
      id: uid('sec'), projectId: p.id, name: file.name.replace(/\.[^.]+$/, '').slice(0, 40) || '导入剖面',
      line: { a: { x: cx - L / 2, y: cy }, b: { x: cx + L / 2, y: cy } },
      imageDataUrl: dataUrl, imageName: file.name, imageWidth: img.naturalWidth, imageHeight: img.naturalHeight,
      boundaries: [], createdAt: Date.now(), updatedAt: Date.now()
    };
    await store.putSection(sec);
    currentId = sec.id;
    toast('图片已导入, 请先标定再描线', 'ok', 5000);
    render();
  }

  async function createVectorSection(line: SectionLine) {
    const sec: Section = {
      id: uid('sec'), projectId: store.current!.id, name: `地图画线剖面 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`,
      line, boundaries: [], createdAt: Date.now(), updatedAt: Date.now()
    };
    await store.putSection(sec);
    currentId = sec.id;
    toast('剖面线已创建, 可在右侧矢量画布描线', 'ok');
    render();
  }

  function openCalibrationModal(sec: Section, pA: Pt, pB: Pt, onDone: () => void) {
    const pAx = h('input', { class: 'input input-num', value: String(Math.round(pA.x)), disabled: true });
    const pAy = h('input', { class: 'input input-num', value: String(Math.round(pA.y)), disabled: true });
    const pBx = h('input', { class: 'input input-num', value: String(Math.round(pB.x)), disabled: true });
    const pBy = h('input', { class: 'input input-num', value: String(Math.round(pB.y)), disabled: true });
    const L = Math.hypot(sec.line.b.x - sec.line.a.x, sec.line.b.y - sec.line.a.y);
    const sA = h('input', { class: 'input input-num', value: '0' });
    const zA = h('input', { class: 'input input-num', value: String(store.current!.extent.zmin) });
    const sB = h('input', { class: 'input input-num', value: String(Math.round(L)) });
    const zB = h('input', { class: 'input input-num', value: String(store.current!.extent.zmax) });
    const body = h('div', { class: 'form-grid' }, [
      h('p', { class: 'field-wide muted small', text: '已在图上取两个标定点点位(像素, 只读)。请填写它们对应的真实桩号 s(m) 与高程 z(m)。通常点A取剖面左端/左下角, 点B取右端/右上角。' }),
      field('A 像素X', pAx), field('A 像素Y', pAy), field('B 像素X', pBx), field('B 像素Y', pBy),
      field('A 桩号 sA', sA), field('A 高程 zA', zA), field('B 桩号 sB', sB), field('B 高程 zB', zB)
    ]);
    const footer = h('div', { class: 'btn-row' }, [
      h('button', { class: 'btn', text: '取消', on: { click: () => m.close() } }),
      h('button', { class: 'btn btn-primary', text: '保存标定', on: { click: async () => {
        sec.calibration = {
          pA: { x: pA.x, y: pA.y }, pB: { x: pB.x, y: pB.y },
          sA: Number(sA.value) || 0, zA: Number(zA.value) || 0,
          sB: Number(sB.value) || L, zB: Number(zB.value) || 0
        };
        await store.putSection(sec);
        m.close();
        toast('标定已保存, 可以开始描线', 'ok');
        onDone();
      } } })
    ]);
    const m = modal('剖面标定', body, { width: 720, footer });
  }

  render();
  return () => map?.dispose();
}

/** 描图器: 负责画布绘制与鼠标交互 */
class Digitizer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private sec: Section;
  private layers: LayerDef[];
  private cb: { getHorizon: () => number; onSaved: () => void; onCalibrateNeeded: (pA: Pt, pB: Pt) => void };
  private tool: Tool = 'trace';
  private draft: { s: number; z: number }[] = [];
  private hover: Pt | null = null;
  private image: HTMLImageElement | null = null;
  private showLinkage = true;
  private calPoints: Pt[] = [];
  private selectedBoundaryId: string | null = null;
  private vectorMapper = { W: 1400, H: 820, ml: 70, mr: 30, mt: 30, mb: 50 };

  constructor(canvas: HTMLCanvasElement, sec: Section, layers: LayerDef[], cb: Digitizer['cb']) {
    this.canvas = canvas;
    this.sec = sec;
    this.layers = layers;
    this.cb = cb;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 不可用');
    this.ctx = ctx;
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('dblclick', this.onDbl);
    if (sec.imageDataUrl) {
      const img = new Image();
      img.onload = () => { this.image = img; this.setupSize(); this.redraw(); };
      img.src = sec.imageDataUrl;
    } else {
      this.setupSize();
    }
  }

  setSection(sec: Section) { this.sec = sec; this.redraw(); }
  setTool(t: Tool) { this.tool = t; this.draft = []; this.calPoints = []; this.redraw(); }
  setLinkage(v: boolean) { this.showLinkage = v; this.redraw(); }
  undo() { this.draft.pop(); this.redraw(); }

  finishDraft() {
    if (this.draft.length < 2) { toast('至少需要 2 个点才能成线', 'warn'); return; }
    this.commitDraft();
  }

  dispose() {
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('dblclick', this.onDbl);
  }

  private setupSize() {
    if (this.image) {
      this.canvas.width = this.sec.imageWidth || this.image.naturalWidth;
      this.canvas.height = this.sec.imageHeight || this.image.naturalHeight;
    } else {
      this.canvas.width = this.vectorMapper.W;
      this.canvas.height = this.vectorMapper.H;
    }
    this.redraw();
  }

  /** 客户端坐标 -> 画布像素坐标 */
  private eventPixel(e: MouseEvent | PointerEvent): Pt {
    const rect = this.canvas.getBoundingClientRect();
    return { x: (e.clientX - rect.left) * (this.canvas.width / rect.width), y: (e.clientY - rect.top) * (this.canvas.height / rect.height) };
  }

  /** 画布像素 -> 真实(s,z) */
  private pixelToSZ(px: Pt): { s: number; z: number } | null {
    const L = Math.hypot(this.sec.line.b.x - this.sec.line.a.x, this.sec.line.b.y - this.sec.line.a.y);
    if (this.sec.calibration) return pixelToCal(this.sec.calibration, px.x, px.y);
    if (this.image) return null; // 图片未标定
    // 矢量模式
    const m = this.vectorMapper;
    const zr = this.vectorZRange();
    const s = ((px.x - m.ml) / (m.W - m.ml - m.mr)) * L;
    const z = zr.zMax - ((px.y - m.mt) / (m.H - m.mt - m.mb)) * (zr.zMax - zr.zMin);
    return { s, z };
  }

  private szToPixel(s: number, z: number): Pt {
    if (this.sec.calibration) return calToPixel(this.sec.calibration, s, z);
    const m = this.vectorMapper;
    const zr = this.vectorZRange();
    return {
      x: m.ml + (s / this.lineLength()) * (m.W - m.ml - m.mr),
      y: m.mt + ((zr.zMax - z) / (zr.zMax - zr.zMin)) * (m.H - m.mt - m.mb)
    };
  }

  private lineLength(): number {
    return Math.hypot(this.sec.line.b.x - this.sec.line.a.x, this.sec.line.b.y - this.sec.line.a.y) || 1;
  }
  private vectorZRange(): { zMin: number; zMax: number } {
    // 由已有界线与项目范围推断
    let lo = store.current?.extent.zmin ?? -100;
    let hi = store.current?.extent.zmax ?? 100;
    for (const b of this.sec.boundaries) for (const p of b.points) { lo = Math.min(lo, p.z - 10); hi = Math.max(hi, p.z + 10); }
    return { zMin: lo, zMax: hi };
  }

  private onMove = (e: PointerEvent) => {
    this.hover = this.eventPixel(e);
    this.redraw();
  };

  private onDown = (e: PointerEvent) => {
    const px = this.eventPixel(e);
    if (this.tool === 'calibrate') {
      this.calPoints.push(px);
      if (this.calPoints.length === 2) {
        const [pA, pB] = this.calPoints;
        this.calPoints = [];
        this.cb.onCalibrateNeeded(pA, pB);
      }
      this.redraw();
      return;
    }
    if (this.tool === 'select') {
      const hit = this.pickBoundary(px);
      this.selectedBoundaryId = hit?.id ?? null;
      this.redraw();
      return;
    }
    // trace
    const sz = this.pixelToSZ(px);
    if (!sz) { toast('图片未标定: 请先用"标定"工具', 'warn'); return; }
    this.draft.push({ s: Math.max(0, Math.min(this.lineLength(), sz.s)), z: sz.z });
    this.redraw();
  };

  private onDbl = () => {
    if (this.tool === 'trace' && this.draft.length >= 2) this.commitDraft();
  };

  private pickBoundary(px: Pt): SectionBoundary | null {
    // 把界线点转到像素, 找最近距离 < 12px(画布像素)
    let best: SectionBoundary | null = null;
    let bestD = 14;
    for (const b of this.sec.boundaries) {
      for (const p of b.points) {
        const sp = this.szToPixel(p.s, p.z);
        const d = Math.hypot(sp.x - px.x, sp.y - px.y);
        if (d < bestD) { bestD = d; best = b; }
      }
    }
    return best;
  }

  private commitDraft() {
    const horizonIndex = this.cb.getHorizon();
    const L = this.layers.length;
    const layer = this.layers[Math.min(horizonIndex, L - 1)];
    const points = this.draft.slice().sort((a, b) => a.s - b.s);
    const boundary: SectionBoundary = {
      id: uid('b'),
      horizonIndex,
      layerId: layer.id,
      label: horizonIndex < L ? `${layer.code} ${layer.name}顶界` : `${layer.code} 基底`,
      points,
      includeInModel: true,
      source: 'digitized'
    };
    this.sec.boundaries.push(boundary);
    this.draft = [];
    this.cb.onSaved();
    toast(`已保存界线「${boundary.label}」(${points.length}点)`, 'ok');
    this.redraw();
  }

  private redraw() {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (this.image) {
      ctx.drawImage(this.image, 0, 0, W, H);
      if (!this.sec.calibration) {
        ctx.fillStyle = 'rgba(120,53,15,0.85)';
        ctx.font = `${Math.round(W / 60)}px sans-serif`;
        ctx.fillText('未标定 — 请使用"标定"工具', 20, 40);
      }
    } else {
      this.drawVectorAxes(ctx, W, H);
    }

    // 钻孔联动叠加
    if (this.showLinkage) this.drawLinkage(ctx);

    // 已存界线
    for (const b of this.sec.boundaries) this.drawBoundary(ctx, b, b.id === this.selectedBoundaryId);

    // 标定取点
    for (const p of this.calPoints) {
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
    }

    // 草稿
    if (this.draft.length > 0) {
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = Math.max(2, W / 700);
      ctx.beginPath();
      this.draft.forEach((p, i) => {
        const sp = this.szToPixel(p.s, p.z);
        if (i === 0) ctx.moveTo(sp.x, sp.y); else ctx.lineTo(sp.x, sp.y);
      });
      ctx.stroke();
      for (const p of this.draft) {
        const sp = this.szToPixel(p.s, p.z);
        ctx.fillStyle = '#22d3ee';
        ctx.beginPath(); ctx.arc(sp.x, sp.y, Math.max(4, W / 350), 0, Math.PI * 2); ctx.fill();
      }
      if (this.hover && this.tool === 'trace' && this.pixelToSZ(this.hover)) {
        const sz = this.pixelToSZ(this.hover)!;
        const sp = this.szToPixel(sz.s, sz.z);
        ctx.strokeStyle = 'rgba(34,211,238,0.6)';
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        const last = this.draft[this.draft.length - 1];
        const lp = this.szToPixel(last.s, last.z);
        ctx.moveTo(lp.x, lp.y); ctx.lineTo(sp.x, sp.y); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  private drawVectorAxes(ctx: CanvasRenderingContext2D, W: number, H: number) {
    const m = this.vectorMapper;
    const zr = this.vectorZRange();
    ctx.fillStyle = '#0b1426';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(148,163,184,0.25)';
    ctx.strokeRect(m.ml, m.mt, W - m.ml - m.mr, H - m.mt - m.mb);
    ctx.fillStyle = '#8aa0c0';
    ctx.font = '16px ui-monospace, monospace';
    const L = this.lineLength();
    for (let s = 0; s <= L; s += Math.max(50, Math.round(L / 10 / 50) * 50)) {
      const x = m.ml + (s / L) * (W - m.ml - m.mr);
      ctx.fillText(String(Math.round(s)), x - 10, H - 18);
    }
    for (let z = Math.ceil(zr.zMin / 20) * 20; z <= zr.zMax; z += 20) {
      const y = m.mt + ((zr.zMax - z) / (zr.zMax - zr.zMin)) * (H - m.mt - m.mb);
      ctx.fillText(String(z), 8, y + 5);
    }
    ctx.fillStyle = '#aab6cc';
    ctx.font = '16px sans-serif';
    ctx.fillText('矢量剖面画布 (s 沿剖面线 m, z 高程 m) — 选择层位后单击描点, 双击完成', m.ml, H - m.mb - 12);
  }

  private drawLinkage(ctx: CanvasRenderingContext2D) {
    const projected = projectHoles(this.sec.line, store.holes);
    const scaleW = this.canvas.width / 1600;
    for (const pr of projected) {
      const hh = pr.hole;
      const x = this.szToPixel(pr.s, hh.collarElev).x;
      const w = 12 * scaleW;
      for (const iv of hh.intervals) {
        const j = this.layers.findIndex((l) => l.id === iv.layerId);
        const color = j >= 0 ? this.layers[j].color : '#94a3b8';
        const pTop = this.szToPixel(pr.s, hh.collarElev - iv.topDepth);
        const pBot = this.szToPixel(pr.s, hh.collarElev - iv.bottomDepth);
        ctx.fillStyle = color;
        ctx.globalAlpha = Math.abs(pr.lateral) > 45 ? 0.45 : 0.9;
        ctx.fillRect(x - w / 2, Math.min(pTop.y, pBot.y), w, Math.max(2, Math.abs(pBot.y - pTop.y)));
        ctx.globalAlpha = 1;
      }
      const collar = this.szToPixel(pr.s, hh.collarElev);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `${13 * scaleW}px ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.fillText(hh.name, x, collar.y - 8 * scaleW);
    }
    ctx.textAlign = 'left';
  }

  private drawBoundary(ctx: CanvasRenderingContext2D, b: SectionBoundary, selected: boolean) {
    const color = b.horizonIndex < this.layers.length ? this.layers[b.horizonIndex].color : '#e2e8f0';
    ctx.strokeStyle = selected ? '#ffffff' : color;
    ctx.lineWidth = (selected ? 4 : 2.6) * (this.canvas.width / 1600 + 0.4);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    b.points.forEach((p, i) => {
      const sp = this.szToPixel(p.s, p.z);
      if (i === 0) ctx.moveTo(sp.x, sp.y); else ctx.lineTo(sp.x, sp.y);
    });
    ctx.stroke();
    if (selected) {
      for (const p of b.points) {
        const sp = this.szToPixel(p.s, p.z);
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
}
