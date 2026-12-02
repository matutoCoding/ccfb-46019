// 应用全局状态: IndexedDB 数据访问 + 当前项目/钻孔/剖面 + 模型缓存与失效。
import { GeoDB } from '../db/database';
import type { Borehole, Project, Section } from '../core/types';
import {
  createDemoProject,
  generateDemoBoreholes,
  createDemoSection,
  DEMO_PROJECT_ID
} from '../core/demo/demoData';
import { buildModel, type GeologicalModel } from '../core/geo/model';
import { generateDemoSectionImage } from '../render/section2d';

type Listener = () => void;

export interface NewProjectInput {
  name: string;
  description?: string;
  crsName: string;
  crsKind: Project['crs']['kind'];
  xmin: number; xmax: number; ymin: number; ymax: number; zmin: number; zmax: number;
  gridStep: number;
}

function blankLayers(): Project['layers'] {
  return [
    { id: 'L0', code: 'Q', name: '覆盖层', lithology: '素填土/粉质黏土', color: '#c9a15a', age: 'Q', order: 0, pinchout: true, missing: true },
    { id: 'L1', code: 'L1', name: '砂层', lithology: '砂层', color: '#e7d38c', age: 'Q', order: 1, pinchout: true, missing: true },
    { id: 'L2', code: 'L2', name: '风化岩层', lithology: '强-中风化岩', color: '#8fa3b8', age: 'K', order: 2, pinchout: false, missing: false },
    { id: 'L3', code: 'L3', name: '基岩', lithology: '微风化基岩', color: '#6d7480', age: 'K', order: 3, pinchout: false, missing: false }
  ];
}

export class AppStore {
  readonly db = new GeoDB();
  projects: Project[] = [];
  current: Project | null = null;
  holes: Borehole[] = [];
  sections: Section[] = [];
  model: GeologicalModel | null = null;
  modelDirty = true;
  modelBuilding = false;
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit() {
    for (const fn of Array.from(this.listeners)) fn();
  }

  async init(): Promise<void> {
    await this.db.open();
    this.projects = await this.db.listProjects();
    if (this.projects.length === 0) {
      await this.bootstrapDemo();
      return;
    }
    const lastId = await this.db.kvGet<string>('lastProjectId');
    const target = this.projects.find((p) => p.id === lastId) ?? this.projects.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (target) await this.selectProject(target.id);
    this.emit();
  }

  /** 首启/手动: 播种 60 孔 2 断层演示工程(含程序生成的剖面图片与预描界线) */
  async bootstrapDemo(): Promise<Project> {
    const existing = await this.db.getProject(DEMO_PROJECT_ID);
    if (existing) {
      this.projects = await this.db.listProjects();
      await this.selectProject(DEMO_PROJECT_ID);
      return existing;
    }
    const project = createDemoProject();
    const holes = generateDemoBoreholes(project, 60);
    const section = createDemoSection(project);
    try {
      const asset = generateDemoSectionImage(section, project, holes);
      section.imageDataUrl = asset.dataUrl;
      section.imageWidth = asset.width;
      section.imageHeight = asset.height;
      section.calibration = asset.calibration;
    } catch (err) {
      console.warn('演示剖面图片生成失败(不影响建模)', err);
    }
    await this.db.putProject(project);
    await this.db.bulkPutBoreholes(holes);
    await this.db.putSection(section);
    await this.db.kvSet('lastProjectId', project.id);
    await this.db.kvSet('bootstrapped-v1', true);
    this.projects = await this.db.listProjects();
    await this.selectProject(project.id);
    return project;
  }

  async createProject(input: NewProjectInput): Promise<Project> {
    const now = Date.now();
    const project: Project = {
      id: `proj-${now.toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
      name: input.name,
      description: input.description,
      createdAt: now,
      updatedAt: now,
      crs: { kind: input.crsKind, name: input.crsName || '地方独立坐标系(米)', unit: 'm' },
      extent: { xmin: input.xmin, xmax: input.xmax, ymin: input.ymin, ymax: input.ymax, zmin: input.zmin, zmax: input.zmax },
      kriging: { model: 'spherical', range: 0, sill: 0, nugget: 0, gridStep: input.gridStep || 6, neighbors: 12 },
      voxel: { stepX: 6, stepY: 6, stepZ: 3 },
      layers: blankLayers(),
      faults: []
    };
    await this.db.putProject(project);
    this.projects = await this.db.listProjects();
    await this.selectProject(project.id);
    return project;
  }

  async selectProject(id: string): Promise<void> {
    const p = await this.db.getProject(id);
    if (!p) return;
    this.current = p;
    this.holes = await this.db.listBoreholes(id);
    this.sections = await this.db.listSections(id);
    this.model = null;
    this.modelDirty = true;
    await this.db.kvSet('lastProjectId', id);
    this.emit();
  }

  async saveCurrentProject(): Promise<void> {
    if (!this.current) return;
    this.current.updatedAt = Date.now();
    await this.db.putProject(this.current);
    this.projects = await this.db.listProjects();
    this.modelDirty = true;
    this.emit();
  }

  async deleteProject(id: string): Promise<void> {
    await this.db.deleteProject(id);
    this.projects = await this.db.listProjects();
    if (this.current?.id === id) {
      this.current = null;
      this.holes = [];
      this.sections = [];
      this.model = null;
      this.modelDirty = true;
    }
    this.emit();
  }

  async putBoreholes(hs: Borehole[]): Promise<void> {
    await this.db.bulkPutBoreholes(hs);
    if (this.current) this.holes = await this.db.listBoreholes(this.current.id);
    this.modelDirty = true;
    this.emit();
  }

  async putBorehole(h: Borehole): Promise<void> {
    h.projectId = this.current!.id;
    h.updatedAt = Date.now();
    if (!h.createdAt) h.createdAt = Date.now();
    await this.db.putBorehole(h);
    this.holes = await this.db.listBoreholes(this.current!.id);
    this.modelDirty = true;
    this.emit();
  }

  async removeBorehole(id: string): Promise<void> {
    await this.db.deleteBorehole(id);
    this.holes = await this.db.listBoreholes(this.current!.id);
    this.modelDirty = true;
    this.emit();
  }

  async putSection(s: Section): Promise<void> {
    s.projectId = this.current!.id;
    s.updatedAt = Date.now();
    if (!s.createdAt) s.createdAt = Date.now();
    await this.db.putSection(s);
    this.sections = await this.db.listSections(this.current!.id);
    this.modelDirty = true;
    this.emit();
  }

  async removeSection(id: string): Promise<void> {
    await this.db.deleteSection(id);
    this.sections = await this.db.listSections(this.current!.id);
    this.modelDirty = true;
    this.emit();
  }

  /** 构建(或重建)模型; 同步 CPU 密集, 调用方应先显示 loading */
  async rebuildModel(gridStep?: number): Promise<GeologicalModel> {
    if (!this.current) throw new Error('未选择项目');
    this.modelBuilding = true;
    this.emit();
    await new Promise((r) => setTimeout(r, 40)); // 让遮罩先绘制
    try {
      this.model = buildModel(this.current, this.holes, this.sections, gridStep ? { gridStep } : {});
      this.modelDirty = false;
      return this.model;
    } finally {
      this.modelBuilding = false;
      this.emit();
    }
  }

  async ensureModel(gridStep?: number): Promise<GeologicalModel> {
    if (this.model && !this.modelDirty && !gridStep) return this.model;
    return this.rebuildModel(gridStep);
  }
}

export const store = new AppStore();
