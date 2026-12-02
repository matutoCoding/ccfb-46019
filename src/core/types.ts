// 领域模型类型定义 —— 整个系统(核心算法 / IndexedDB / UI / WebGL)共享。
// 本文件不依赖 DOM, 可被 Node 下的验收脚本直接编译使用。

/** 平面坐标点(项目坐标系, 单位米) */
export interface Pt {
  x: number;
  y: number;
}

/** 高程/深度相关一律用米; z 为海拔高程(向上为正), depth 为孔口以下深度(向下为正) */

export type CrsKind = 'local' | 'cgcs2000-gk' | 'wgs84-utm' | 'custom';

export interface ProjectCrs {
  kind: CrsKind;
  /** 坐标系名称, 如 "CGCS2000 / 3-degree Gauss-Kruger CM 114E" */
  name: string;
  /** 坐标单位, 目前固定米 */
  unit: 'm';
  /** 坐标原点/中央子午线等备注 */
  remark?: string;
}

export interface ProjectExtent {
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
  zmin: number;
  zmax: number;
}

export type VariogramModel = 'spherical' | 'gaussian' | 'exponential';

export interface KrigingConfig {
  model: VariogramModel;
  /** 变程 a (m), 0 表示按数据跨度自动估计 */
  range: number;
  /** 基台值 sill (方差量级), 0 表示自动按观测方差估计 */
  sill: number;
  /** 块金值 nugget; 过孔精度要求下建模固定使用 0(精确插值) */
  nugget: number;
  /** 层面栅格步长 (m), 用于网格面/体积/体素 */
  gridStep: number;
  /** 局部克里金邻域点数; 0 = 用全部控制点(全局OK)。断层分侧后建议 12~20 */
  neighbors?: number;
}

export interface VoxelConfig {
  stepX: number;
  stepY: number;
  stepZ: number;
}

export interface Project {
  id: string;
  name: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
  crs: ProjectCrs;
  extent: ProjectExtent;
  kriging: KrigingConfig;
  voxel: VoxelConfig;
  /** 地层层序, 按从上到下(order 从小到大) */
  layers: LayerDef[];
  /** 断层 */
  faults: Fault[];
  /** 演示数据种子(可复现) */
  seed?: number;
}

/** 地层(岩性层)定义 */
export interface LayerDef {
  id: string;
  /** 地层代号, 如 Qml、K1z */
  code: string;
  /** 名称, 如 粉质黏土 */
  name: string;
  /** 岩性, 如 可塑状粉质黏土 */
  lithology: string;
  /** 模型着色(hex) */
  color: string;
  /** 地质年代 */
  age?: string;
  /** 上下关系序号: 0 = 最表层, 越大越深 */
  order: number;
  /** 允许尖灭(厚度可变为 0) */
  pinchout: boolean;
  /** 允许在部分钻孔缺失 */
  missing: boolean;
  remark?: string;
}

/** 钻孔中的一个分层区间 */
export interface LayerInterval {
  /** 对应 LayerDef.id */
  layerId: string;
  /** 顶深 (孔口以下, m) */
  topDepth: number;
  /** 底深 (孔口以下, m) */
  bottomDepth: number;
  lithology: string;
  /** 描述(风化程度/状态等) */
  description?: string;
}

export type BoreholeSource = 'manual' | 'csv' | 'demo' | 'virtual';

export interface Borehole {
  id: string;
  projectId: string;
  /** 钻孔编号, 如 ZK01 */
  name: string;
  x: number;
  y: number;
  /** 孔口高程 (m) */
  collarElev: number;
  /** 终孔深度 (m) */
  totalDepth: number;
  /** 分层, 按深度从上到下、首尾相接 */
  intervals: LayerInterval[];
  source: BoreholeSource;
  remark?: string;
  createdAt: number;
  updatedAt: number;
}

/** 断层: 平面迹线(折线) + 产状 + 断距 */
export interface Fault {
  id: string;
  projectId: string;
  name: string;
  /** 地表迹线折点(项目平面坐标) */
  trace: Pt[];
  /** 倾向方位角(度, 0=正北, 顺时针) */
  dipDirection: number;
  /** 倾角(度, 0..90) */
  dipAngle: number;
  /** 垂直断距 (m), 两侧层面高程差 */
  throw: number;
  /** 沿迹线走向(首点->末点)看, 哪一侧下降: 'left' | 'right' */
  downSide: 'left' | 'right';
  color: string;
  remark?: string;
}

/** 剖面图上描出的一条层界线(剖面局部坐标: s=沿剖面线距离 m, z=高程 m) */
export interface SectionBoundary {
  id: string;
  /** 对应标准层面索引 H[horizonIndex]: 0=地表, k=第 k 层顶面, L=最下层基底 */
  horizonIndex: number;
  /** 关联地层 id(horizonIndex<L 时为该层; 基底为最下层) */
  layerId: string;
  /** 界线名称, 如 "K1j2 中风化砂岩顶界" */
  label?: string;
  /** 描线点, 按 s 递增 */
  points: { s: number; z: number }[];
  /** 是否把描线点作为额外控制点参与克里金建模 */
  includeInModel: boolean;
  source: 'digitized' | 'demo';
}

/** 剖面图像标定: 图像像素坐标 <-> 剖面局部坐标(s,z) 的轴对齐仿射 */
export interface SectionCalibration {
  /** 图像上两个标定点点位(像素坐标) */
  pA: Pt;
  pB: Pt;
  /** 标定点点对应的真实 (s, z) */
  sA: number;
  zA: number;
  sB: number;
  zB: number;
}

export interface SectionLine {
  /** 剖面线在项目平面坐标中的端点(直线剖面) */
  a: Pt;
  b: Pt;
}

export interface Section {
  id: string;
  projectId: string;
  name: string;
  /** 剖面线(平面) */
  line: SectionLine;
  /** 导入的剖面图片 dataURL(演示剖面为程序生成) */
  imageDataUrl?: string;
  imageName?: string;
  imageWidth?: number;
  imageHeight?: number;
  calibration?: SectionCalibration;
  boundaries: SectionBoundary[];
  createdAt: number;
  updatedAt: number;
  remark?: string;
}

/** 体积统计条目 */
export interface LayerVolume {
  layerId: string;
  code: string;
  name: string;
  color: string;
  /** 栅格积分体积 m^3 */
  volumeM3: number;
  /** 平均厚度 m */
  meanThickness: number;
  /** 分布面积 m^2 */
  areaM2: number;
  /** 体素法交叉校核体积 m^3 */
  voxelVolumeM3?: number;
}

/** 单孔过孔误差报告 */
export interface BoreholeFidelity {
  boreholeId: string;
  name: string;
  /** 该孔所有接触点的最大深度误差 m */
  maxDepthErr: number;
  meanDepthErr: number;
  contactCount: number;
  /** 最大误差对应的接触描述 */
  worstContact: string;
}

export interface AcceptanceReport {
  generatedAt: number;
  boreholeCount: number;
  faultCount: number;
  layerCount: number;
  buildMs: number;
  sliceMs: number;
  sliceSamples: number;
  maxBoreholeDepthErr: number;
  meanBoreholeDepthErr: number;
  boreholeReports: BoreholeFidelity[];
  /** 指标门槛: 过孔误差 < 0.05m */
  accuracyPass: boolean;
  /** 指标门槛: 切剖面 < 1000ms */
  slicePerfPass: boolean;
  volumes: LayerVolume[];
  faultJumps: { faultName: string; expectedThrow: number; measuredJump: number }[];
  warnings: string[];
}
