// 平面地图 Canvas 组件: 项目范围/坐标网格/断层迹线/钻孔点位/剖面线,
// 支持剖面线的绘制(draw)与端点拖拽(edit), 供钻孔页、剖面页、切片页复用。
import type { Borehole, Project, Pt, Section, SectionLine } from '../core/types';
import { FaultClassifier } from '../core/geo/faults';
import { hexToRgb01 } from '../core/geo/mesh';

export type MapMode = 'view' | 'edit' | 'draw';

export interface PlanMapCallbacks {
  onCoordinate?: (p: Pt | null) => void;
  onLineChange?: (line: SectionLine) => void;
  onDrawComplete?: (line: SectionLine) => void;
  onHoleClick?: (hole: Borehole) => void;
}

export class PlanMap {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private ro: ResizeObserver;
  private cb: PlanMapCallbacks;
  project: Project | null = null;
  holes: Borehole[] = [];
  sections: Section[] = [];
  activeLine: SectionLine | null = null;
  activeSectionId: string | null = null;
  mode: MapMode = 'view';
  private drawFirst: Pt | null = null;
  private mouse: Pt | null = null;
  private dragHandle: 0 | 1 | null = null;
  private dpr = 1;
  private view = { scale: 1, ox: 0, oy: 0, w: 0, h: 0 };
  private classifier: FaultClassifier | null = null;
  private selectedHoleId: string | null = null;

  constructor(canvas: HTMLCanvasElement, cb: PlanMapCallbacks = {}) {
    this.canvas = canvas;
    this.cb = cb;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 不可用');
    this.ctx = ctx;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas.parentElement ?? canvas);
    this.bindEvents();
    this.resize();
  }

  dispose() {
    this.ro.disconnect();
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointerleave', this.onLeave);
  }

  private bindEvents() {
    this.canvas.addEventListener('pointerdown', this.onDown);
    this.canvas.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    this.canvas.addEventListener('pointerleave', this.onLeave);
  }

  setData(project: Project | null, holes: Borehole[], sections: Section[]) {
    this.project = project;
    this.holes = holes;
    this.sections = sections;
    this.classifier = project ? new FaultClassifier(project.faults, project.extent) : null;
    this.redraw();
  }

  setActiveLine(line: SectionLine | null, mode: MapMode = 'edit') {
    this.activeLine = line ? { a: { ...line.a }, b: { ...line.b } } : null;
    this.mode = line ? mode : 'view';
    this.drawFirst = null;
    this.redraw();
  }

  setMode(mode: MapMode) {
    this.mode = mode;
    this.drawFirst = null;
    this.canvas.style.cursor = mode === 'draw' ? 'crosshair' : mode === 'edit' ? 'default' : 'grab';
    this.redraw();
  }

  selectHole(id: string | null) {
    this.selectedHoleId = id;
    this.redraw();
  }

  private resize() {
    const parent = this.canvas.parentElement;
    const w = parent?.clientWidth ?? this.canvas.clientWidth;
    const h = parent?.clientHeight ?? this.canvas.clientHeight;
    if (w === 0 || h === 0) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.redraw();
  }

  /** 世界坐标(项目米) -> CSS 像素 */
  toScreen(p: Pt): Pt {
    const { scale, ox, oy } = this.view;
    return { x: ox + p.x * scale, y: oy - p.y * scale };
  }

  private toWorld(sx: number, sy: number): Pt {
    const { scale, ox, oy } = this.view;
    return { x: (sx - ox) / scale, y: (oy - sy) / scale };
  }

  private computeView() {
    if (!this.project) return;
    const ext = this.project.extent;
    const w = this.canvas.clientWidth || 800;
    const h = this.canvas.clientHeight || 500;
    const padL = 58, padR = 18, padT = 18, padB = 40;
    const W = ext.xmax - ext.xmin;
    const H = ext.ymax - ext.ymin;
    const scale = Math.min((w - padL - padR) / W, (h - padT - padB) / H);
    const drawW = W * scale;
    const drawH = H * scale;
    const ox = padL + (w - padL - padR - drawW) / 2 - ext.xmin * scale;
    const oyTop = padT + (h - padT - padB - drawH) / 2; // 世界 ymax 对应的屏幕 y
    const oy = oyTop + ext.ymax * scale; // sy = oy - y*scale
    this.view = { scale, ox, oy, w, h };
  }

  redraw() {
    const ctx = this.ctx;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // 背景
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0b1426');
    bg.addColorStop(1, '#0a1020');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    if (!this.project) return;
    this.computeView();
    const ext = this.project.extent;

    // 范围底
    const p0 = this.toScreen({ x: ext.xmin, y: ext.ymin });
    const p1 = this.toScreen({ x: ext.xmax, y: ext.ymax });
    ctx.fillStyle = 'rgba(30,41,59,0.35)';
    ctx.fillRect(p0.x, p1.y, p1.x - p0.x, p0.y - p1.y);
    ctx.strokeStyle = 'rgba(148,163,184,0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(p0.x, p1.y, p1.x - p0.x, p0.y - p1.y);

    // 坐标网格 + 刻度
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = '#64748b';
    ctx.strokeStyle = 'rgba(148,163,184,0.12)';
    ctx.lineWidth = 1;
    const grid = 100;
    for (let x = Math.ceil(ext.xmin / grid) * grid; x <= ext.xmax; x += grid) {
      const a = this.toScreen({ x, y: ext.ymin });
      const b = this.toScreen({ x, y: ext.ymax });
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(String(x), a.x, h - 12);
    }
    for (let y = Math.ceil(ext.ymin / grid) * grid; y <= ext.ymax; y += grid) {
      const a = this.toScreen({ x: ext.xmin, y });
      const b = this.toScreen({ x: ext.xmax, y });
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(String(y), 52, a.y + 3);
    }
    ctx.save();
    ctx.translate(16, h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#7c8aa5';
    ctx.fillText('Y / 北方向 (m)', 0, 0);
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#7c8aa5';
    ctx.fillText('X / 东方向 (m)', w / 2, h - 0);

    // 断层(延长分界 + 原始迹线)
    if (this.classifier) {
      this.project.faults.forEach((f, fi) => {
        const info = this.classifier!.sideInfo({ x: (ext.xmin + ext.xmax) / 2, y: (ext.ymin + ext.ymax) / 2 })[fi];
        const boundary = info?.boundary ?? f.trace;
        const [r, g, b] = hexToRgb01(f.color);
        ctx.strokeStyle = `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},0.95)`;
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        ctx.shadowColor = f.color;
        ctx.shadowBlur = 8;
        this.strokeWorldPolyline(boundary);
        ctx.shadowBlur = 0;
        // 原始迹线(虚线)
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([7, 5]);
        this.strokeWorldPolyline(f.trace);
        ctx.setLineDash([]);
        // 名称
        const mid = boundary[Math.floor(boundary.length / 2)];
        const sp = this.toScreen(mid);
        ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.fillStyle = f.color;
        ctx.textAlign = 'center';
        ctx.fillText(f.name.split('(')[0], sp.x, sp.y - 8);
      });
    }

    // 已保存剖面线
    for (const sec of this.sections) {
      const isActive = this.activeSectionId === sec.id || (this.activeLine && sameLine(sec.line, this.activeLine));
      this.drawLine(sec.line, isActive ? '#22d3ee' : '#94a3b8', isActive ? 3 : 1.6, isActive ? [10, 6] : [6, 5]);
      const mid = this.toScreen({ x: (sec.line.a.x + sec.line.b.x) / 2, y: (sec.line.a.y + sec.line.b.y) / 2 });
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillStyle = isActive ? '#67e8f9' : '#aab6cc';
      ctx.textAlign = 'center';
      ctx.fillText(sec.name.length > 18 ? sec.name.slice(0, 18) + '…' : sec.name, mid.x, mid.y - 8);
    }

    // 当前编辑/绘制中的线
    if (this.activeLine && this.mode !== 'draw') {
      this.drawLine(this.activeLine, '#22d3ee', 3.5, []);
      this.drawHandle(this.activeLine.a);
      this.drawHandle(this.activeLine.b);
    }
    if (this.mode === 'draw' && this.drawFirst) {
      const a = this.toScreen(this.drawFirst);
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath(); ctx.arc(a.x, a.y, 6, 0, Math.PI * 2); ctx.fill();
      if (this.mouse) {
        ctx.strokeStyle = 'rgba(34,211,238,0.8)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 5]);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(this.mouse.x, this.mouse.y); ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 钻孔
    for (const hole of this.holes) {
      const sp = this.toScreen({ x: hole.x, y: hole.y });
      const selected = this.selectedHoleId === hole.id;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, selected ? 6 : 4, 0, Math.PI * 2);
      ctx.fillStyle = selected ? '#fde047' : '#7dd3fc';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#082f49';
      ctx.stroke();
      ctx.font = `${selected ? 'bold ' : ''}10px ui-monospace, monospace`;
      ctx.fillStyle = selected ? '#fde047' : 'rgba(226,232,240,0.92)';
      ctx.textAlign = 'left';
      ctx.shadowColor = '#000';
      ctx.shadowBlur = 3;
      ctx.fillText(hole.name, sp.x + 6, sp.y + 3);
      ctx.shadowBlur = 0;
    }
  }

  private strokeWorldPolyline(points: Pt[]) {
    if (points.length < 2) return;
    const ctx = this.ctx;
    ctx.beginPath();
    points.forEach((p, i) => {
      const s = this.toScreen(p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.stroke();
  }

  private drawLine(line: SectionLine, color: string, width: number, dash: number[]) {
    const ctx = this.ctx;
    const a = this.toScreen(line.a);
    const b = this.toScreen(line.b);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawHandle(p: Pt) {
    const ctx = this.ctx;
    const s = this.toScreen(p);
    ctx.beginPath();
    ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#0e7490';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#a5f3fc';
    ctx.stroke();
  }

  private eventPos(e: PointerEvent): Pt {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onDown = (e: PointerEvent) => {
    const pos = this.eventPos(e);
    const world = this.toWorld(pos.x, pos.y);
    if (this.mode === 'draw') {
      if (!this.drawFirst) {
        this.drawFirst = world;
        this.redraw();
      } else {
        const line: SectionLine = { a: this.drawFirst, b: world };
        this.drawFirst = null;
        this.mode = 'edit';
        this.activeLine = line;
        this.cb.onDrawComplete?.(line);
        this.cb.onLineChange?.(line);
        this.redraw();
      }
      return;
    }
    if (this.mode === 'edit' && this.activeLine) {
      const ha = this.toScreen(this.activeLine.a);
      const hb = this.toScreen(this.activeLine.b);
      if (Math.hypot(pos.x - ha.x, pos.y - ha.y) < 12) this.dragHandle = 0;
      else if (Math.hypot(pos.x - hb.x, pos.y - hb.y) < 12) this.dragHandle = 1;
      else {
        // 点中钻孔则回调
        const hit = this.pickHole(pos);
        if (hit) this.cb.onHoleClick?.(hit);
      }
      if (this.dragHandle !== null) this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    const hit = this.pickHole(pos);
    if (hit) this.cb.onHoleClick?.(hit);
  };

  private onMove = (e: PointerEvent) => {
    const pos = this.eventPos(e);
    this.mouse = pos;
    const world = this.toWorld(pos.x, pos.y);
    this.cb.onCoordinate?.(world);
    if (this.dragHandle !== null && this.activeLine) {
      const ext = this.project!.extent;
      const w = {
        x: Math.min(ext.xmax, Math.max(ext.xmin, world.x)),
        y: Math.min(ext.ymax, Math.max(ext.ymin, world.y))
      };
      if (this.dragHandle === 0) this.activeLine.a = w;
      else this.activeLine.b = w;
      this.cb.onLineChange?.(this.activeLine);
      this.redraw();
      return;
    }
    this.redraw();
  };

  private onUp = () => {
    if (this.dragHandle !== null) {
      this.dragHandle = null;
      if (this.activeLine) this.cb.onLineChange?.(this.activeLine);
    }
  };

  private onLeave = () => {
    this.mouse = null;
    this.cb.onCoordinate?.(null);
    this.redraw();
  };

  private pickHole(pos: Pt): Borehole | null {
    let best: Borehole | null = null;
    let bestD = 12;
    for (const h of this.holes) {
      const s = this.toScreen({ x: h.x, y: h.y });
      const d = Math.hypot(pos.x - s.x, pos.y - s.y);
      if (d < bestD) {
        bestD = d;
        best = h;
      }
    }
    return best;
  }
}

function sameLine(a: SectionLine, b: SectionLine): boolean {
  const eq = (p: Pt, q: Pt) => Math.abs(p.x - q.x) < 0.5 && Math.abs(p.y - q.y) < 0.5;
  return (eq(a.a, b.a) && eq(a.b, b.b)) || (eq(a.a, b.b) && eq(a.b, b.a));
}
