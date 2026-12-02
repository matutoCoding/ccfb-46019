// WebGL2 基础封装: 着色器程序、网格上传、纹理。
import type { MeshData, LineData } from '../core/geo/mesh';

export const MESH_VS = `#version 300 es
precision highp float;
in vec3 aPos;
in vec3 aNormal;
in vec3 aColor;
in vec2 aUV;
uniform mat4 uVP;
out vec3 vN;
out vec3 vColor;
out vec3 vWorld;
out vec2 vUV;
void main() {
  vN = aNormal;
  vColor = aColor;
  vWorld = aPos;
  vUV = aUV;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

export const MESH_FS = `#version 300 es
precision highp float;
in vec3 vN;
in vec3 vColor;
in vec3 vWorld;
in vec2 vUV;
uniform float uAlpha;
uniform float uPeelEnabled;
uniform float uPeelZ;
uniform float uUseTex;
uniform sampler2D uTex;
uniform vec3 uLightDir;
out vec4 frag;
void main() {
  if (uPeelEnabled > 0.5 && vWorld.y > uPeelZ) discard;
  vec3 base = vColor;
  float alpha = uAlpha;
  if (uUseTex > 0.5) {
    // 剖面贴图自带配色与明暗, 直接使用
    vec4 tex = texture(uTex, vUV);
    base = tex.rgb * vColor;
    alpha = tex.a * uAlpha;
    frag = vec4(base, alpha);
    return;
  }
  // 法线由几何构建器按各面朝向正确提供(含底面/壁面/体素面), 双面绘制时不再按绕序翻转
  vec3 n = normalize(vN);
  vec3 L = normalize(uLightDir);
  float diff = max(dot(n, L), 0.0);
  float hemi = 0.5 + 0.5 * n.y;
  vec3 lit = base * (0.42 + 0.5 * diff + 0.14 * hemi);
  // 轻微高光, 增强层理立体感
  vec3 V = vec3(0.0, 0.0, 1.0);
  float spec = pow(max(dot(reflect(-L, n), V), 0.0), 24.0) * 0.07;
  frag = vec4(lit + spec, alpha);
}`;

export const LINE_VS = `#version 300 es
precision highp float;
in vec3 aPos;
in vec3 aColor;
uniform mat4 uVP;
out vec3 vColor;
void main() {
  vColor = aColor;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

export const LINE_FS = `#version 300 es
precision highp float;
in vec3 vColor;
uniform float uAlpha;
out vec4 frag;
void main() { frag = vec4(vColor, uAlpha); }`;

export interface Program {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
  attribs: Record<string, number>;
}

export function createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string, uniformNames: string[], attribNames: string[], bindLocations?: Record<string, number>): Program {
  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader 编译失败: ${log}\n${src}`);
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  if (bindLocations) {
    for (const [name, loc] of Object.entries(bindLocations)) gl.bindAttribLocation(prog, loc, name);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Program 链接失败: ${gl.getProgramInfoLog(prog)}`);
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const n of uniformNames) uniforms[n] = gl.getUniformLocation(prog, n);
  const attribs: Record<string, number> = {};
  for (const n of attribNames) attribs[n] = gl.getAttribLocation(prog, n);
  return { gl, prog, uniforms, attribs };
}

export interface GpuMesh {
  vao: WebGLVertexArrayObject;
  count: number;
  indexType: number;
  hasUV: boolean;
}

function makeBuffer(gl: WebGL2RenderingContext, data: ArrayBufferView): WebGLBuffer {
  const b = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return b;
}

export function uploadMesh(gl: WebGL2RenderingContext, mesh: MeshData): GpuMesh {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);

  const posBuf = makeBuffer(gl, mesh.positions);
  gl.enableVertexAttribArray(0);
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

  const norBuf = makeBuffer(gl, mesh.normals);
  gl.enableVertexAttribArray(1);
  gl.bindBuffer(gl.ARRAY_BUFFER, norBuf);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

  const colBuf = makeBuffer(gl, mesh.colors);
  gl.enableVertexAttribArray(2);
  gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);

  const uvData = mesh.uvs ?? new Float32Array((mesh.positions.length / 3) * 2);
  const uvBuf = makeBuffer(gl, uvData);
  gl.enableVertexAttribArray(3);
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
  gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0);

  const idxBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

  gl.bindVertexArray(null);
  return { vao, count: mesh.indices.length, indexType: gl.UNSIGNED_INT, hasUV: !!mesh.uvs };
}

export interface GpuLines {
  vao: WebGLVertexArrayObject;
  count: number;
}

export function uploadLines(gl: WebGL2RenderingContext, lines: LineData): GpuLines {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  const posBuf = makeBuffer(gl, lines.positions);
  gl.enableVertexAttribArray(0);
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  // 颜色属性位置 1(line program 里 aColor 也是 location? 我们用 getAttribLocation, 这里硬绑 1 与程序属性顺序一致:
  // line program attribs 通过名字获取; 为稳妥, 调用方使用 attribs.aColor 的 location 绑定。
  const colorData = lines.colors ?? new Float32Array((lines.positions.length / 3) * 3).fill(0.75);
  const colBuf = makeBuffer(gl, colorData);
  gl.enableVertexAttribArray(1);
  gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return { vao, count: lines.positions.length / 3 };
}

export function createCanvasTexture(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

export function updateCanvasTexture(gl: WebGL2RenderingContext, tex: WebGLTexture, canvas: HTMLCanvasElement): void {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
}

export function checkWebGL2(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  return canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
}
