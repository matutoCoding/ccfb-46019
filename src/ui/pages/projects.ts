// 项目页: 项目列表、按坐标系/范围新建项目、一键播种 60 孔 2 断层演示数据、删除、存储用量。
import { h, toast, confirmDialog, modal, loadingOverlay, fmt } from '../dom';
import { store, type NewProjectInput } from '../state';
import { go } from '../router';
import type { Project } from '../../core/types';

export function mountProjects(root: HTMLElement): () => void {
  const render = () => {
    root.innerHTML = '';
    const header = h('div', { class: 'page-head' }, [
      h('div', {}, [
        h('h1', { text: '项目管理' }),
        h('p', { class: 'page-sub', text: '按坐标系和建模范围建立项目; 所有数据保存在浏览器 IndexedDB, 离线可用' })
      ]),
      h('div', { class: 'btn-row' }, [
        h('button', {
          class: 'btn btn-primary', text: '⚡ 载入演示数据(60钻孔·2断层)',
          on: { click: async () => {
            const lo = loadingOverlay('正在生成 60 个钻孔与 2 条断层的演示工程…');
            try {
              await store.bootstrapDemo();
              lo.close();
              toast('演示工程已就绪: 60钻孔 / 2断层 / 6地层', 'ok', 5000);
              go('model');
            } catch (err) {
              lo.close();
              toast('演示数据生成失败: ' + (err as Error).message, 'err', 6000);
            }
          } }
        })
      ])
    ]);
    root.appendChild(header);

    const grid = h('div', { class: 'projects-grid' });

    // 当前项目
    if (store.current) {
      grid.appendChild(projectCard(store.current, true));
    }
    // 其余项目
    for (const p of store.projects) {
      if (store.current && p.id === store.current.id) continue;
      grid.appendChild(projectCard(p, false));
    }
    root.appendChild(grid);

    // 新建项目表单
    root.appendChild(createForm());

    // 存储用量
    void store.db.estimate().then((est) => {
      if (!est) return;
      const bar = root.querySelector<HTMLElement>('#storage-info');
      if (bar) {
        const usedMB = (est.usage / 1024 / 1024).toFixed(1);
        const quotaGB = (est.quota / 1024 / 1024 / 1024).toFixed(1);
        bar.textContent = `IndexedDB 已用 ${usedMB} MB / 配额约 ${quotaGB} GB`;
      }
    });
  };

  const unsub = store.subscribe(render);
  render();
  return () => unsub();
}

function projectCard(p: Project, isCurrent: boolean): HTMLElement {
  const ext = p.extent;
  const card = h('div', { class: `card project-card ${isCurrent ? 'current' : ''}` }, [
    h('div', { class: 'project-card-head' }, [
      h('div', { class: 'project-icon', text: '◈' }),
      h('div', { class: 'project-title' }, [
        h('h3', { text: p.name }),
        h('div', { class: 'muted small', text: p.crs.name })
      ]),
      isCurrent ? h('span', { class: 'badge badge-live', text: '当前项目' }) : null
    ]),
    p.description ? h('p', { class: 'project-desc', text: p.description }) : null,
    h('div', { class: 'project-meta' }, [
      metaItem('范围 X', `${fmt(ext.xmin, 0)} ~ ${fmt(ext.xmax, 0)} m`),
      metaItem('范围 Y', `${fmt(ext.ymin, 0)} ~ ${fmt(ext.ymax, 0)} m`),
      metaItem('高程 Z', `${fmt(ext.zmin, 0)} ~ ${fmt(ext.zmax, 0)} m`),
      metaItem('地层层序', `${p.layers.length} 层`),
      metaItem('断层', `${p.faults.length} 条`),
      metaItem('钻孔', `${store.holes.length && isCurrent ? store.holes.length : '-'} 个`)
    ]),
    h('div', { class: 'btn-row project-actions' }, [
      h('button', {
        class: 'btn btn-primary btn-sm', text: '进入三维模型',
        on: { click: async () => { await store.selectProject(p.id); go('model'); } }
      }),
      h('button', {
        class: 'btn btn-sm', text: '钻孔数据',
        on: { click: async () => { await store.selectProject(p.id); go('boreholes'); } }
      }),
      h('button', {
        class: 'btn btn-sm', text: '地层层序',
        on: { click: async () => { await store.selectProject(p.id); go('strata'); } }
      }),
      h('button', {
        class: 'btn btn-ghost btn-sm btn-danger-text', text: '删除',
        on: { click: async () => {
          const ok = await confirmDialog(`确定删除项目「${p.name}」及其全部钻孔、剖面数据? 此操作不可恢复。`, '删除项目');
          if (!ok) return;
          await store.deleteProject(p.id);
          toast('项目已删除', 'ok');
        } }
      })
    ])
  ]);
  return card;
}

function metaItem(k: string, v: string): HTMLElement {
  return h('div', { class: 'meta-item' }, [h('span', { class: 'meta-k', text: k }), h('span', { class: 'meta-v', text: v })]);
}

function createForm(): HTMLElement {
  const name = h('input', { class: 'input', placeholder: '例如: XX园区勘察项目', value: '' });
  const crsKind = h('select', { class: 'input' }, [
    option('local', '地方独立坐标系(米)'),
    option('cgcs2000-gk', 'CGCS2000 高斯-克吕格(米)'),
    option('wgs84-utm', 'WGS84 / UTM(米)'),
    option('custom', '自定义坐标系')
  ]);
  const crsName = h('input', { class: 'input', value: '地方独立坐标系(单位:米)' });
  const num = (v: string) => h('input', { class: 'input input-num', type: 'number', step: '1', value: v });
  const xmin = num('0'), xmax = num('1200'), ymin = num('0'), ymax = num('900'), zmin = num('-150'), zmax = num('100');
  const gridStep = h('input', { class: 'input input-num', type: 'number', step: '1', value: '6' });

  const formCard = h('div', { class: 'card form-card' }, [
    h('h2', { text: '新建项目' }),
    h('div', { class: 'form-grid' }, [
      field('项目名称 *', name, { wide: true }),
      field('坐标系类型', crsKind),
      field('坐标系名称/备注', crsName),
      field('X 最小值 (m)', xmin),
      field('X 最大值 (m)', xmax),
      field('Y 最小值 (m)', ymin),
      field('Y 最大值 (m)', ymax),
      field('高程 Z 最小值 (m)', zmin),
      field('高程 Z 最大值 (m)', zmax),
      field('层面栅格步长 (m)', gridStep)
    ]),
    h('p', { class: 'muted small', text: '新建项目自带 4 个示例地层(可在"地层层序"页调整); 建立后请先到"钻孔"页导入 CSV 或手工录入。' }),
    h('div', { class: 'btn-row' }, [
      h('button', {
        class: 'btn btn-primary', text: '创建项目并去导入钻孔',
        on: { click: async () => {
          const nm = name.value.trim();
          if (!nm) { toast('请填写项目名称', 'warn'); return; }
          const input: NewProjectInput = {
            name: nm,
            crsKind: crsKind.value as NewProjectInput['crsKind'],
            crsName: crsName.value.trim(),
            xmin: Number(xmin.value), xmax: Number(xmax.value),
            ymin: Number(ymin.value), ymax: Number(ymax.value),
            zmin: Number(zmin.value), zmax: Number(zmax.value),
            gridStep: Number(gridStep.value) || 6
          };
          if ([input.xmax - input.xmin, input.ymax - input.ymin, input.zmax - input.zmin].some((d) => d <= 0)) {
            toast('范围最大值必须大于最小值', 'warn'); return;
          }
          const lo = loadingOverlay('正在创建项目…');
          try {
            const p = await store.createProject(input);
            lo.close();
            toast(`项目「${p.name}」已创建`, 'ok');
            go('boreholes');
          } catch (err) {
            lo.close();
            toast('创建失败: ' + (err as Error).message, 'err');
          }
        } }
      })
    ])
  ]);
  crsKind.addEventListener('change', () => {
    const map: Record<string, string> = {
      local: '地方独立坐标系(单位:米)',
      'cgcs2000-gk': 'CGCS2000 / 3-degree Gauss-Kruger',
      'wgs84-utm': 'WGS84 / UTM zone',
      custom: '自定义坐标系'
    };
    crsName.value = map[crsKind.value] ?? '';
  });
  return formCard;
}

function option(value: string, label: string): HTMLOptionElement {
  return h('option', { attrs: { value } }, [label]) as HTMLOptionElement;
}

export function field(label: string, input: HTMLElement, opts: { wide?: boolean } = {}): HTMLElement {
  return h('label', { class: `field ${opts.wide ? 'field-wide' : ''}` }, [h('span', { class: 'field-label', text: label }), input]);
}

/** 供其他页面复用的简单信息弹窗 */
export function showInfoModal(title: string, html: string): void {
  modal(title, h('div', { class: 'info-html', html }), { width: 720 });
}
