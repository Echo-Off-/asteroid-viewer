// Draws every object with WebGL2. Orbits are solved in the vertex shader, so a
// frame only needs a new date; nothing is uploaded after the catalogue loads.
import { NEAR } from './camera.js';
import { GROUPS } from './groups.js';
import {
  EDGE, GAUSS_DEG, JUPITER_MOTION, KNEE, SWAY_RATE, jupiterLongitude,
} from './orbits.js';

const STRIDE = 16;
const TRAIL_SEGMENTS = 14;
const MAX_TRAILS = 60000;
const PICK_RADIUS = 9; // CSS pixels

const glsl = (number) => (Number.isInteger(number) ? `${number}.0` : `${number}`);

const CAMPS = GROUPS.map((group) => glsl((group.camp ?? 0) / 360)).join(', ');

const ORBIT = `#version 300 es
precision highp float;
layout(location = 0) in float aAxis;
layout(location = 1) in vec4 aShape;  // sqrt(1 - e), i / 180, node / 360, peri / 360
layout(location = 2) in float aPhase; // signed square root of the mean anomaly
layout(location = 3) in uvec2 aInfo;  // log diameter, group
uniform float uDays;
uniform float uJupiter;    // Jupiter's mean longitude on day 0, in turns
uniform vec3 uFocus;       // the camera; see camera.js
uniform mat3 uTurn;
uniform float uPerspective;
uniform float uScale;      // device pixels per map unit at the focus
uniform vec2 uOrigin;      // the focus, in device pixels from the viewport's middle
uniform float uDepth;      // 0 flat map, 1 solid; see toMap in orbits.js
uniform float uReal;       // 0 compressed distances, 1 true
uniform vec2 uViewport;    // device pixels
uniform int uGroups;       // bit mask of visible groups
const float TAU = 6.283185307179586;
const float LOG_EDGE = log(1.0 + ${glsl(EDGE)} / ${glsl(KNEE)});

const float CAMPS[${GROUPS.length}] = float[](${CAMPS});
const vec4 OFFSCREEN = vec4(2.0, 2.0, 2.0, 1.0);

bool hiddenGroup() { return (uGroups >> int(aInfo.y) & 1) == 0; }
float logKm() { return float(aInfo.x) / 255.0 * 7.0 - 3.0; }
float dotSize(float pixel) { return clamp(exp2(logKm() * 0.85 - 0.2), 0.8, 8.0) * pixel; }

// Turns covered since day 0. Trojans sway around their camp; see orbits.js.
float advance(float start) {
  float rate = ${glsl(GAUSS_DEG / 360)} / (aAxis * sqrt(aAxis));
  float camp = CAMPS[aInfo.y];
  if (camp == 0.0) return uDays * rate;
  float offset = start + aShape.z + aShape.w - uJupiter - camp;
  offset -= round(offset);
  float phase = uDays * ${glsl(SWAY_RATE / 360)} * TAU;
  return uDays * ${glsl(JUPITER_MOTION / 360)} + offset * (cos(phase) - 1.0)
    + (rate - ${glsl(JUPITER_MOTION / 360)}) / (${glsl(SWAY_RATE / 360)} * TAU) * sin(phase);
}

// Heliocentric position, with the mean anomaly moved back by 'lag' turns.
vec3 orbit(float lag) {
  float phase = aPhase * 2.0 - 1.0;
  float start = 0.5 * phase * abs(phase);
  float turns = start + advance(start) - lag;
  float M = (turns - round(turns)) * TAU;
  float s = aShape.x;
  float e = 1.0 - s * s;
  float E = M + 0.85 * e * sign(M);
  for (int k = 0; k < 6; k++) {
    float es = e * sin(E), ec = e * cos(E);
    float f = E - es - M, f1 = 1.0 - ec;
    E -= f / (f1 - 0.5 * f * es / f1);
  }
  float x = aAxis * (cos(E) - e);
  float y = aAxis * s * sqrt(1.0 + e) * sin(E);
  float i = aShape.y * TAU * 0.5, n = aShape.z * TAU, w = aShape.w * TAU;
  float cw = cos(w), sw = sin(w), cn = cos(n), sn = sin(n), ci = cos(i), si = sin(i);
  return vec3(
    x * (cw * cn - sw * sn * ci) - y * (sw * cn + cw * sn * ci),
    x * (cw * sn + sw * cn * ci) - y * (sw * sn - cw * cn * ci),
    (x * sw + y * cw) * si);
}

// The w of the result is the depth: 1 at the focus, less nearer, more beyond.
vec4 project(vec3 p) {
  float distance = max(length(p), 1e-9);
  float radius = mix(log(1.0 + distance / ${glsl(KNEE)}) / LOG_EDGE, distance / ${glsl(EDGE)}, uReal);
  vec3 flatMap = vec3(p.xy / max(length(p.xy), 1e-9), 0.0);
  vec3 seen = uTurn * (mix(flatMap, p / distance, uDepth) * radius - uFocus);
  float w = 1.0 - uPerspective * seen.z;
  float z = w < ${glsl(NEAR)} ? abs(w) + 1.0 : 0.0;  // clipped when too near
  return vec4((seen.xy * uScale + uOrigin * w) * 2.0 / uViewport, z, w);
}

float closeness() { return 1.0 / max(gl_Position.w, ${glsl(NEAR)}); }
`;

const COLOR = `
uniform vec3 uColors[${GROUPS.length}];
out vec4 vColor;
`;

const POINT_VS = `${ORBIT}${COLOR}
uniform float uPixel;  // device pixels per CSS pixel, times a zoom boost
out float vSize;
void main() {
  if (hiddenGroup()) { gl_Position = OFFSCREEN; gl_PointSize = 1.0; return; }
  gl_Position = project(orbit(0.0));
  float size = dotSize(uPixel) * clamp(closeness(), 0.6, 2.2);
  gl_PointSize = max(size, 1.0);
  vSize = gl_PointSize;
  float light = mix(0.45, 1.0, smoothstep(-1.0, 1.5, logKm())) * min(size, 1.0)
    * clamp(closeness(), 0.35, 1.3);
  vColor = vec4(uColors[aInfo.y], light);
}`;

const POINT_FS = `#version 300 es
precision highp float;
in vec4 vColor;
in float vSize;
out vec4 color;
void main() {
  float edge = length(gl_PointCoord - 0.5) * vSize;
  float cover = vSize < 2.0 ? 1.0 : clamp(vSize * 0.5 - edge + 0.25, 0.0, 1.0);
  float light = vColor.a * cover;
  color = vec4(vColor.rgb * light, light);
}`;

const TRAIL_VS = `${ORBIT}${COLOR}
uniform float uTrailLight;
void main() {
  if (hiddenGroup()) { gl_Position = OFFSCREEN; return; }
  // A trail is about 0.4 times as long as the distance from the Sun, so objects
  // moving fast at the near end of a long orbit get far less time than others.
  float reach = length(orbit(0.0)) / aAxis;
  float speed = sqrt(max(2.0 / reach - 1.0, 0.01));
  float turns = 0.07 * min(1.0, reach / speed);
  float back = float(gl_VertexID) / ${glsl(TRAIL_SEGMENTS)};
  gl_Position = project(orbit(back * turns));
  float fade = (1.0 - back) * (1.0 - back);
  vColor = vec4(uColors[aInfo.y], uTrailLight * fade * mix(0.35, 1.0, smoothstep(0.0, 2.3, logKm()))
    * clamp(closeness(), 0.35, 1.3));
}`;

const TRAIL_FS = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 color;
void main() { color = vec4(vColor.rgb * vColor.a, vColor.a); }`;

// Earlier objects are the more prominent ones, so they win overlaps.
const PICK_VS = `${ORBIT}
uniform float uPixel;
flat out uint vId;
void main() {
  if (hiddenGroup()) { gl_Position = OFFSCREEN; gl_PointSize = 1.0; return; }
  gl_Position = project(orbit(0.0));
  if (gl_Position.z == 0.0) gl_Position.z = (float(gl_VertexID) / 8388608.0 - 1.0) * gl_Position.w;
  gl_PointSize = max(dotSize(uPixel) * clamp(closeness(), 0.6, 2.2), 1.0);
  vId = uint(gl_VertexID + 1);
}`;

const PICK_FS = `#version 300 es
precision highp float;
flat in uint vId;
out vec4 color;
void main() {
  color = vec4(vId & 255u, vId >> 8 & 255u, vId >> 16 & 255u, 255u) / 255.0;
}`;

const TONE_VS = `#version 300 es
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

// Crowded pixels add up to far more light than a screen can show. Alpha holds
// the total, so dividing by it gives the average group colour, and a log scale
// of the total gives the brightness.
const TONE_FS = `#version 300 es
precision highp float;
uniform sampler2D uLight;
uniform vec3 uBackground;
uniform float uWhite;
out vec4 color;
void main() {
  vec4 light = texelFetch(uLight, ivec2(gl_FragCoord.xy), 0);
  float shown = min(log(1.0 + 3.0 * light.a) / log(1.0 + 3.0 * uWhite), 1.0);
  vec3 hue = light.rgb / max(light.a, 1e-4);
  color = vec4(mix(uBackground, hue * (0.9 + 0.35 * shown), shown), 1.0);
}`;

export const hexToRgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255);

export class Renderer {
  constructor(canvas, catalog, background) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl) throw new Error('This browser or graphics driver does not support WebGL2.');
    this.gl = gl;
    this.canvas = canvas;
    this.catalog = catalog;
    this.background = hexToRgb(background);
    this.colors = new Float32Array(GROUPS.flatMap((g) => hexToRgb(g.color)));
    this.highRange = Boolean(gl.getExtension('EXT_color_buffer_float')
      || gl.getExtension('EXT_color_buffer_half_float'));

    this.points = this.program(POINT_VS, POINT_FS);
    this.trails = this.program(TRAIL_VS, TRAIL_FS);
    this.picker = this.program(PICK_VS, PICK_FS);
    this.tone = this.program(TONE_VS, TONE_FS);

    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, catalog.count * STRIDE, gl.STATIC_DRAW);
    this.perVertex = this.layout(0);
    this.perInstance = this.layout(1);
    this.empty = gl.createVertexArray();

    this.light = gl.createTexture();
    this.lightTarget = gl.createFramebuffer();
    this.lightSize = [0, 0];
    this.pickSize = 0;
    this.pickTarget = gl.createFramebuffer();
    this.pickColor = gl.createRenderbuffer();
    this.pickDepth = gl.createRenderbuffer();
    gl.disable(gl.DITHER);
  }

  program(vertex, fragment) {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(`Shader failed to compile: ${gl.getShaderInfoLog(shader)}`);
      }
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Shader failed to link: ${gl.getProgramInfoLog(program)}`);
    }
    const uniforms = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) ?? 0;
    for (let k = 0; k < count; k++) {
      const { name } = gl.getActiveUniform(program, k);
      uniforms[name.replace('[0]', '')] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }

  layout(divisor) {
    const { gl } = this;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.vertexAttribPointer(0, 1, gl.FLOAT, false, STRIDE, 0);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_SHORT, true, STRIDE, 4);
    gl.vertexAttribPointer(2, 1, gl.UNSIGNED_SHORT, true, STRIDE, 12);
    gl.vertexAttribIPointer(3, 2, gl.UNSIGNED_BYTE, STRIDE, 14);
    for (let k = 0; k < 4; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribDivisor(k, divisor);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  upload(start, end) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, start, this.catalog.bytes, start, end - start);
  }

  resizeLight(width, height) {
    if (this.lightSize[0] === width && this.lightSize[1] === height) return;
    const { gl } = this;
    this.lightSize = [width, height];
    gl.bindTexture(gl.TEXTURE_2D, this.light);
    if (this.highRange) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lightTarget);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.light, 0);
  }

  /** How many of the first `count` objects are in visible groups. */
  countVisible(count, groups) {
    const key = `${count} ${groups}`;
    if (key !== this.visibleFor) {
      const { bytes } = this.catalog;
      let visible = 0;
      for (let at = 15; at < count * STRIDE; at += STRIDE) visible += groups >> bytes[at] & 1;
      this.visible = visible;
      this.visibleFor = key;
    }
    return this.visible;
  }

  /** Set up a program. The focus lands `origin` device pixels from the middle. */
  use({ program, uniforms }, scene, viewport, origin) {
    const { gl } = this;
    const { view, camera } = scene;
    gl.useProgram(program);
    gl.uniform1f(uniforms.uDays, scene.days);
    gl.uniform1f(uniforms.uJupiter, (jupiterLongitude(this.catalog.meta.epoch) / 360) % 1);
    gl.uniform3fv(uniforms.uFocus, camera.focus);
    gl.uniformMatrix3fv(uniforms.uTurn, false, camera.turn);
    gl.uniform1f(uniforms.uPerspective, camera.perspective);
    gl.uniform1f(uniforms.uScale, camera.scale * view.ratio);
    gl.uniform2fv(uniforms.uOrigin, origin);
    gl.uniform1f(uniforms.uDepth, view.depth);
    gl.uniform1f(uniforms.uReal, view.real);
    gl.uniform2fv(uniforms.uViewport, viewport);
    gl.uniform1i(uniforms.uGroups, scene.groups);
    if (uniforms.uPixel) gl.uniform1f(uniforms.uPixel, view.ratio * Math.min(view.zoom, 40) ** 0.22);
    if (uniforms.uColors) gl.uniform3fv(uniforms.uColors, this.colors);
  }

  draw(scene) {
    const { gl, canvas } = this;
    const { view, camera } = scene;
    const size = [canvas.width, canvas.height];
    const origin = [0, (camera.height / 2 - camera.center[1]) * view.ratio];
    const count = Math.min(scene.count, this.catalog.loaded);

    this.resizeLight(...size);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lightTarget);
    gl.viewport(0, 0, ...size);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    if (scene.trails) {
      const trails = Math.min(count, MAX_TRAILS);
      this.use(this.trails, scene, size, origin);
      gl.uniform1f(this.trails.uniforms.uTrailLight, 0.3);
      gl.bindVertexArray(this.perInstance);
      gl.drawArraysInstanced(gl.LINE_STRIP, 0, TRAIL_SEGMENTS + 1, trails);
    }
    this.use(this.points, scene, size, origin);
    gl.bindVertexArray(this.perVertex);
    gl.drawArrays(gl.POINTS, 0, count);

    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.tone.program);
    gl.bindTexture(gl.TEXTURE_2D, this.light);
    gl.uniform1i(this.tone.uniforms.uLight, 0);
    gl.uniform3fv(this.tone.uniforms.uBackground, this.background);
    // Roughly the light in the densest part of the belt, so it never clips.
    // Seen edge on, the same objects fill a smaller part of the screen.
    const visible = this.countVisible(count, scene.groups);
    gl.uniform1f(this.tone.uniforms.uWhite, 1.3
      + ((4 + 4 * Math.sin(view.pitch)) * visible) / (camera.scale * view.ratio) ** 2);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Index of the object nearest a point in CSS pixels, or -1 if none is close. */
  pick(scene, x, y) {
    const { gl } = this;
    const { view, camera } = scene;
    const size = Math.ceil(PICK_RADIUS * view.ratio) * 2 + 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickTarget);
    if (size !== this.pickSize) {
      this.pickSize = size;
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickColor);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, size, size);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.pickColor);
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, size, size);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.pickDepth);
    }
    gl.viewport(0, 0, size, size);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    const origin = [(camera.center[0] - x) * view.ratio, (y - camera.center[1]) * view.ratio];
    this.use(this.picker, scene, [size, size], origin);
    gl.bindVertexArray(this.perVertex);
    gl.drawArrays(gl.POINTS, 0, Math.min(scene.count, this.catalog.loaded));
    gl.disable(gl.DEPTH_TEST);

    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const middle = (size - 1) / 2;
    let best = -1;
    let bestDistance = middle * middle + 1;
    for (let k = 0; k < size * size; k++) {
      const id = pixels[k * 4] | (pixels[k * 4 + 1] << 8) | (pixels[k * 4 + 2] << 16);
      if (!id) continue;
      const distance = (k % size - middle) ** 2 + (Math.floor(k / size) - middle) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = id - 1;
      }
    }
    return best;
  }
}
