// 极简 DOM 构建 helper 与通用 UI 反馈(toast/modal/confirm)。

export type Child = Node | string | number | false | null | undefined;

interface HProps {
  id?: string;
  class?: string;
  text?: string;
  html?: string;
  style?: string | Partial<CSSStyleDeclaration>;
  attrs?: Record<string, string | number | boolean | undefined>;
  dataset?: Record<string, string>;
  on?: Record<string, EventListenerOrEventListenerObject>;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  type?: string;
  placeholder?: string;
  title?: string;
  for?: string;
  rows?: number;
  accept?: string;
  multiple?: boolean;
  min?: number | string;
  max?: number | string;
  step?: number | string;
}

const SVG_TAGS = new Set(['svg', 'path', 'circle', 'line', 'polyline', 'polygon', 'g', 'rect']);

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: HProps | null = null, children: Child[] | Child = []): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    if (props.id) el.id = props.id;
    if (props.class) el.className = props.class;
    if (props.text !== undefined) el.textContent = String(props.text);
    if (props.html !== undefined) el.innerHTML = props.html;
    if (props.style) {
      if (typeof props.style === 'string') el.setAttribute('style', props.style);
      else Object.assign(el.style, props.style);
    }
    if (props.attrs) {
      for (const [k, v] of Object.entries(props.attrs)) {
        if (v === undefined || v === false) continue;
        el.setAttribute(k, String(v === true ? '' : v));
      }
    }
    if (props.dataset) Object.assign(el.dataset, props.dataset);
    if (props.on) {
      for (const [ev, fn] of Object.entries(props.on)) el.addEventListener(ev, fn);
    }
    const inputLike = el as HTMLInputElement;
    if (props.value !== undefined && 'value' in el) inputLike.value = props.value;
    if (props.checked !== undefined && 'checked' in el) (el as HTMLInputElement).checked = props.checked;
    if (props.disabled) (el as HTMLButtonElement).disabled = true;
    if (props.type) el.setAttribute('type', props.type);
    if (props.placeholder) el.setAttribute('placeholder', props.placeholder);
    if (props.title) el.setAttribute('title', props.title);
    if (props.for) el.setAttribute('for', props.for);
    if (props.rows !== undefined && 'rows' in el) (el as HTMLTextAreaElement).rows = props.rows;
    if (props.accept) el.setAttribute('accept', props.accept);
    if (props.multiple) (el as HTMLInputElement).multiple = true;
    if (props.min !== undefined) el.setAttribute('min', String(props.min));
    if (props.max !== undefined) el.setAttribute('max', String(props.max));
    if (props.step !== undefined) el.setAttribute('step', String(props.step));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const c of list) {
    if (c === false || c === null || c === undefined) continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

/** SVG 元素 helper(地图/图标用) */
export function svg(tag: string, attrs: Record<string, string | number>, children: SVGElement[] = []): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of children) el.appendChild(c);
  return el;
}

export function clear(el: HTMLElement): void {
  el.innerHTML = '';
}

// ---------- Toast ----------
let toastRoot: HTMLDivElement | null = null;
function getToastRoot(): HTMLDivElement {
  if (!toastRoot) {
    toastRoot = h('div', { class: 'toast-root', id: 'toast-root' });
    document.body.appendChild(toastRoot);
  }
  return toastRoot;
}

export function toast(message: string, kind: 'info' | 'ok' | 'err' | 'warn' = 'info', ms = 3600): void {
  const root = getToastRoot();
  const t = h('div', { class: `toast toast-${kind}`, text: message });
  root.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

// ---------- Modal ----------
export interface ModalHandle {
  close: () => void;
  body: HTMLElement;
}

export function modal(title: string, content: HTMLElement | string, opts: { width?: number; footer?: HTMLElement; onClose?: () => void } = {}): ModalHandle {
  const overlay = h('div', { class: 'modal-overlay' });
  const box = h('div', { class: 'modal-box', style: { width: `${opts.width ?? 560}px`, maxWidth: '94vw' } });
  const head = h('div', { class: 'modal-head' }, [
    h('h3', { text: title }),
    h('button', { class: 'icon-btn', text: '✕', attrs: { 'aria-label': '关闭' }, on: { click: () => handle.close() } })
  ]);
  const body = h('div', { class: 'modal-body' }, typeof content === 'string' ? [content] : [content]);
  box.appendChild(head);
  box.appendChild(body);
  if (opts.footer) box.appendChild(h('div', { class: 'modal-foot' }, [opts.footer]));
  overlay.appendChild(box);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) handle.close();
  });
  document.body.appendChild(overlay);
  const handle: ModalHandle = {
    body,
    close() {
      overlay.classList.add('closing');
      setTimeout(() => overlay.remove(), 160);
      opts.onClose?.();
    }
  };
  return handle;
}

export function confirmDialog(message: string, title = '确认操作'): Promise<boolean> {
  return new Promise((resolve) => {
    const footer = h('div', { class: 'btn-row' });
    const cancel = h('button', { class: 'btn', text: '取消' });
    const ok = h('button', { class: 'btn btn-danger', text: '确认' });
    footer.append(cancel, ok);
    const m = modal(title, h('p', { class: 'confirm-text', text: message }), {
      footer,
      onClose: () => resolve(false)
    });
    cancel.addEventListener('click', () => m.close());
    ok.addEventListener('click', () => {
      m.close();
      resolve(true);
    });
  });
}

/** 加载遮罩(建模/导入等耗时操作) */
export function loadingOverlay(text: string): { el: HTMLDivElement; setText: (t: string) => void; close: () => void } {
  const label = h('div', { class: 'loading-label', text });
  const el = h('div', { class: 'loading-overlay' }, [h('div', { class: 'loading-card' }, [h('div', { class: 'spinner' }), label])]);
  document.body.appendChild(el);
  return {
    el,
    setText(t: string) {
      label.textContent = t;
    },
    close() {
      el.remove();
    }
  };
}

/** 触发文件选择, 返回 File(取消返回 null) */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    // 窗口失焦/取消时 input 仍可能留空; 简单处理: 1 分钟后 resolve null 由 change 主导
    input.click();
  });
}

export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error);
    r.readAsText(file, 'utf-8');
  });
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
