import './styles.css';
import { h } from './ui/dom';
import { store } from './ui/state';
import { PAGES, pageFromHash, type PageId } from './ui/router';
import { mountProjects } from './ui/pages/projects';
import { mountBoreholes } from './ui/pages/boreholes';
import { mountSections } from './ui/pages/sections';
import { mountStrata } from './ui/pages/strata';
import { mountModel } from './ui/pages/model3d';
import { mountSlice } from './ui/pages/slice';

const MOUNTS: Record<PageId, (root: HTMLElement) => (() => void) | void> = {
  projects: mountProjects,
  boreholes: mountBoreholes,
  sections: mountSections,
  strata: mountStrata,
  model: mountModel,
  slice: mountSlice
};

const app = document.getElementById('app');
if (!app) throw new Error('#app 不存在');

// 外壳
const brand = h('div', { class: 'brand' }, [
  h('div', { class: 'brand-mark', text: '⛰' }),
  h('div', { class: 'brand-text' }, [
    h('div', { class: 'brand-title', text: '钻孔三维地质建模系统' }),
    h('div', { class: 'brand-sub', text: 'TypeScript + WebGL2 · 克里金 · 体素化 · IndexedDB' })
  ])
]);
const nav = h('nav', { class: 'main-nav', id: 'main-nav' });
const projectChip = h('div', { class: 'project-chip', id: 'project-chip' }, [
  h('span', { class: 'chip-dot' }), h('span', { id: 'project-chip-name', text: '未打开项目' })
]);
const header = h('header', { class: 'app-header' }, [brand, nav, projectChip]);
const page = h('main', { class: 'app-main', id: 'page' });
app.append(header, page);

// 导航按钮
const navButtons = new Map<PageId, HTMLButtonElement>();
for (const p of PAGES) {
  const btn = h('button', {
    class: 'nav-btn',
    dataset: { page: p.id },
    title: p.desc,
    on: { click: () => { window.location.hash = `#/${p.id}`; } }
  }, [h('span', { class: 'nav-icon', text: p.icon }), h('span', { class: 'nav-label', text: p.label })]);
  nav.appendChild(btn);
  navButtons.set(p.id, btn);
}

let cleanup: (() => void) | null = null;

function syncChrome() {
  const id = pageFromHash();
  for (const [pid, btn] of navButtons) btn.classList.toggle('active', pid === id);
  const nameEl = document.getElementById('project-chip-name');
  if (nameEl) nameEl.textContent = store.current ? store.current.name : '未打开项目';
  projectChip.classList.toggle('has-project', !!store.current);
}

function route() {
  cleanup?.();
  cleanup = null;
  page.innerHTML = '';
  syncChrome();
  const id = pageFromHash();
  try {
    const ret = MOUNTS[id](page);
    cleanup = typeof ret === 'function' ? ret : null;
  } catch (err) {
    console.error(err);
    page.appendChild(h('div', { class: 'card error-card' }, [
      h('h2', { text: '页面初始化失败' }),
      h('pre', { class: 'error-pre', text: (err as Error).stack ?? String(err) }),
      h('button', { class: 'btn btn-primary', text: '刷新页面', on: { click: () => location.reload() } })
    ]));
  }
}

window.addEventListener('hashchange', route);

// 启动: 打开 DB, 首次自动播种演示工程, 然后进入默认页(三维模型)
page.appendChild(h('div', { class: 'boot-screen' }, [
  h('div', { class: 'spinner spinner-lg' }),
  h('div', { class: 'boot-text', text: '正在打开 IndexedDB, 首次启动将自动生成 60 钻孔 / 2 断层演示工程…' })
]));

store.init().then(() => {
  syncChrome();
  if (!window.location.hash) {
    window.location.hash = '#/model'; // 触发 hashchange -> route
  } else {
    route();
  }
  // 项目切换后刷新顶栏 chip
  store.subscribe(() => syncChrome());
}).catch((err) => {
  console.error(err);
  page.innerHTML = '';
  page.appendChild(h('div', { class: 'card error-card' }, [
    h('h2', { text: 'IndexedDB 初始化失败' }),
    h('pre', { class: 'error-pre', text: (err as Error).stack ?? String(err) }),
    h('p', { class: 'muted', text: '请使用现代浏览器并允许站点数据存储。' }),
    h('button', { class: 'btn btn-primary', text: '重试', on: { click: () => location.reload() } })
  ]));
});
