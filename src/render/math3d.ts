// 最小 4x4 矩阵与轨道相机(WebGL2, column-major)。
export type Mat4 = Float32Array;

export function mat4Identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function mat4Perspective(fovyRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovyRad / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

export function mat4LookAt(eye: [number, number, number], center: [number, number, number], up: [number, number, number]): Mat4 {
  let zx = eye[0] - center[0];
  let zy = eye[1] - center[1];
  let zz = eye[2] - center[2];
  let zl = Math.hypot(zx, zy, zz) || 1;
  zx /= zl; zy /= zl; zz /= zl;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  let xl = Math.hypot(xx, xy, xz) || 1;
  xx /= xl; xy /= xl; xz /= xl;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const m = new Float32Array(16);
  m[0] = xx; m[1] = yx; m[2] = zx; m[3] = 0;
  m[4] = xy; m[5] = yy; m[6] = zy; m[7] = 0;
  m[8] = xz; m[9] = yz; m[10] = zz; m[11] = 0;
  m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  m[15] = 1;
  return m;
}

export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      let s = 0;
      for (let k = 0; k < 4; k += 1) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

export interface OrbitState {
  target: [number, number, number];
  radius: number;
  theta: number; // 绕 Y 轴方位角
  phi: number; // 与 +Y 轴夹角
}

export class OrbitCamera {
  state: OrbitState;
  fov = (42 * Math.PI) / 180;
  near = 1;
  far = 20000;
  eye: [number, number, number] = [0, 0, 0];
  view: Mat4 = mat4Identity();
  proj: Mat4 = mat4Identity();
  vp: Mat4 = mat4Identity();
  aspect = 1;

  constructor(target: [number, number, number], radius = 1800, theta = 0.7, phi = 1.05) {
    this.state = { target: [target[0], target[1], target[2]], radius, theta, phi };
    this.update();
  }

  setAspect(a: number) {
    this.aspect = a;
    this.proj = mat4Perspective(this.fov, a, this.near, this.far);
    this.update();
  }

  update() {
    const { target, radius, theta, phi } = this.state;
    const sp = Math.sin(phi);
    this.eye = [
      target[0] + radius * sp * Math.sin(theta),
      target[1] + radius * Math.cos(phi),
      target[2] + radius * sp * Math.cos(theta)
    ];
    this.view = mat4LookAt(this.eye, target, [0, 1, 0]);
    this.proj = mat4Perspective(this.fov, this.aspect, this.near, this.far);
    this.vp = mat4Multiply(this.proj, this.view);
  }

  rotate(dx: number, dy: number) {
    this.state.theta -= dx * 0.0052;
    this.state.phi = Math.min(Math.PI - 0.08, Math.max(0.08, this.state.phi - dy * 0.0052));
    this.update();
  }

  zoom(factor: number) {
    this.state.radius = Math.min(9000, Math.max(120, this.state.radius * factor));
    this.update();
  }

  pan(dx: number, dy: number) {
    // 相机右向量与上向量(世界)
    const { target } = this.state;
    const e = this.eye;
    let zx = e[0] - target[0], zy = e[1] - target[1], zz = e[2] - target[2];
    const zl = Math.hypot(zx, zy, zz) || 1;
    zx /= zl; zy /= zl; zz /= zl;
    // view 矩阵的 x/y 轴即相机右/上向量(行主序存储的列主矩阵中取 m[0,4,8] 与 m[1,5,9])
    const m = this.view;
    const rx = m[0], ry = m[4], rz = m[8];
    const ux = m[1], uy = m[5], uz = m[9];
    const scale = this.state.radius * 0.0016;
    target[0] += (-rx * dx + ux * dy) * scale;
    target[1] += (-ry * dx + uy * dy) * scale;
    target[2] += (-rz * dx + uz * dy) * scale;
    this.update();
  }

  reset(target: [number, number, number], radius = 1800, theta = 0.7, phi = 1.05) {
    this.state.target = [target[0], target[1], target[2]];
    this.state.radius = radius;
    this.state.theta = theta;
    this.state.phi = phi;
    this.update();
  }
}
