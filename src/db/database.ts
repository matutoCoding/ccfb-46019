// IndexedDB 持久层: projects / boreholes / sections / kv 四个 store。
// 项目文档内含地层层序与断层; 钻孔与剖面按 projectId 索引。
import type { Borehole, Project, Section } from '../core/types';

const DB_NAME = 'geo3d-borehole-db';
const DB_VERSION = 1;

export const STORE = {
  projects: 'projects',
  boreholes: 'boreholes',
  sections: 'sections',
  kv: 'kv'
} as const;

export class GeoDB {
  private db: IDBDatabase | null = null;

  open(): Promise<void> {
    if (this.db) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE.projects)) db.createObjectStore(STORE.projects, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE.boreholes)) {
          const s = db.createObjectStore(STORE.boreholes, { keyPath: 'id' });
          s.createIndex('projectId', 'projectId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE.sections)) {
          const s = db.createObjectStore(STORE.sections, { keyPath: 'id' });
          s.createIndex('projectId', 'projectId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE.kv)) db.createObjectStore(STORE.kv, { keyPath: 'key' });
      };
      req.onsuccess = () => {
        this.db = req.result;
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }

  private tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.db) throw new Error('DB not open');
      const t = this.db.transaction(store, mode);
      const s = t.objectStore(store);
      const req = run(s);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      t.onabort = () => reject(t.error);
    });
  }

  async putProject(p: Project): Promise<void> {
    await this.tx(STORE.projects, 'readwrite', (s) => s.put(p));
  }
  async getProject(id: string): Promise<Project | undefined> {
    return this.tx(STORE.projects, 'readonly', (s) => s.get(id) as IDBRequest<Project | undefined>);
  }
  async listProjects(): Promise<Project[]> {
    return this.tx(STORE.projects, 'readonly', (s) => s.getAll() as IDBRequest<Project[]>);
  }
  async deleteProject(id: string): Promise<void> {
    await this.tx(STORE.projects, 'readwrite', (s) => s.delete(id));
    const holes = await this.listBoreholes(id);
    await Promise.all(holes.map((h) => this.deleteBorehole(h.id)));
    const secs = await this.listSections(id);
    await Promise.all(secs.map((x) => this.deleteSection(x.id)));
  }

  async putBorehole(h: Borehole): Promise<void> {
    await this.tx(STORE.boreholes, 'readwrite', (s) => s.put(h));
  }
  async bulkPutBoreholes(hs: Borehole[]): Promise<void> {
    if (hs.length === 0) return;
    await new Promise<void>((resolve, reject) => {
      if (!this.db) return reject(new Error('DB not open'));
      const t = this.db.transaction(STORE.boreholes, 'readwrite');
      const s = t.objectStore(STORE.boreholes);
      for (const h of hs) s.put(h);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }
  async listBoreholes(projectId: string): Promise<Borehole[]> {
    return new Promise((resolve, reject) => {
      if (!this.db) return reject(new Error('DB not open'));
      const t = this.db.transaction(STORE.boreholes, 'readonly');
      const idx = t.objectStore(STORE.boreholes).index('projectId');
      const req = idx.getAll(projectId);
      req.onsuccess = () => resolve((req.result as Borehole[]).sort((a, b) => a.name.localeCompare(b.name, 'zh')));
      req.onerror = () => reject(req.error);
    });
  }
  async deleteBorehole(id: string): Promise<void> {
    await this.tx(STORE.boreholes, 'readwrite', (s) => s.delete(id));
  }

  async putSection(sec: Section): Promise<void> {
    await this.tx(STORE.sections, 'readwrite', (s) => s.put(sec));
  }
  async listSections(projectId: string): Promise<Section[]> {
    return new Promise((resolve, reject) => {
      if (!this.db) return reject(new Error('DB not open'));
      const t = this.db.transaction(STORE.sections, 'readonly');
      const idx = t.objectStore(STORE.sections).index('projectId');
      const req = idx.getAll(projectId);
      req.onsuccess = () => resolve(req.result as Section[]);
      req.onerror = () => reject(req.error);
    });
  }
  async deleteSection(id: string): Promise<void> {
    await this.tx(STORE.sections, 'readwrite', (s) => s.delete(id));
  }

  async kvGet<T = unknown>(key: string): Promise<T | undefined> {
    const row = await this.tx<{ key: string; value: T } | undefined>(STORE.kv, 'readonly', (s) => s.get(key) as IDBRequest<{ key: string; value: T } | undefined>);
    return row?.value;
  }
  async kvSet(key: string, value: unknown): Promise<void> {
    await this.tx(STORE.kv, 'readwrite', (s) => s.put({ key, value }));
  }

  /** 估算 IndexedDB 占用(字节, 仅用于页面展示) */
  async estimate(): Promise<{ usage: number; quota: number } | null> {
    if (navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        return { usage: est.usage ?? 0, quota: est.quota ?? 0 };
      } catch {
        return null;
      }
    }
    return null;
  }
}
