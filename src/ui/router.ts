// 极简 hash 路由: #/projects #/boreholes #/sections #/strata #/model #/slice
export type PageId = 'projects' | 'boreholes' | 'sections' | 'strata' | 'model' | 'slice';

export const PAGES: { id: PageId; label: string; icon: string; desc: string }[] = [
  { id: 'projects', label: '项目', icon: '◈', desc: '坐标系与范围' },
  { id: 'boreholes', label: '钻孔', icon: '⛏', desc: '孔口/分层/岩性' },
  { id: 'sections', label: '剖面', icon: '〰', desc: '描线与联动' },
  { id: 'strata', label: '地层层序', icon: '▤', desc: '上下关系/断层' },
  { id: 'model', label: '三维模型', icon: '🧊', desc: 'WebGL2 地质体' },
  { id: 'slice', label: '切片分析', icon: '✂', desc: '任意剖面/虚拟孔' }
];

export function pageFromHash(): PageId {
  const h = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return (PAGES.some((p) => p.id === h) ? h : 'model') as PageId;
}

export function go(page: PageId): void {
  if (pageFromHash() === page) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = `#/${page}`;
  }
}
