/**
 * Silk hold: the site's one visual signature.
 *
 * Real footage of weavers and of the days sarees are worn for is shown in
 * black and white, and only the silk keeps its colour. A pixel keeps its
 * colour when its hue is near one of the scene's silk hues AND it is
 * saturated enough to be dyed cloth rather than skin or a warm wall.
 *
 * HOLD_GLSL is shared by the hero (two textures, weft wipe) and by the small
 * single-source renderer below, used by the occasion cards.
 */

export const HOLD_GLSL = `
  vec3 hsv(vec3 c) {
    float mx = max(c.r, max(c.g, c.b));
    float mn = min(c.r, min(c.g, c.b));
    float d = mx - mn + 1e-5;
    float h;
    if (mx == c.r) h = mod((c.g - c.b) / d, 6.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    return vec3(h / 6.0, d / (mx + 1e-5), mx);
  }

  float near(float h, float c) {
    if (c < 0.0) return 0.0;
    float d = abs(h - c);
    d = min(d, 1.0 - d);
    return 1.0 - smoothstep(0.03, 0.065, d);
  }

  // hues: up to two silk hues (0..1, < 0 = unused); sat: how saturated a
  // pixel must be to count as silk; amt: how much colour has come back.
  vec3 hold(vec3 c, vec2 hues, float sat, float amt) {
    vec3 k = hsv(c);
    float w = max(near(k.x, hues.x), near(k.x, hues.y));
    w *= smoothstep(sat - 0.13, sat + 0.1, k.y) * smoothstep(0.1, 0.26, k.z);
    float y = dot(c, vec3(0.299, 0.587, 0.114));
    y = clamp((y - 0.5) * 1.18 + 0.5, 0.0, 1.0);
    vec3 silk = mix(c, c * 1.12, 0.6);
    return mix(vec3(y), silk, w * amt);
  }
`;

export type HoldOptions = {
  hues: number[];
  sat?: number;
  /* Where the picture is anchored when cropped, 0–1. */
  focus?: [number, number];
};

const VERT = `
  attribute vec2 p;
  varying vec2 uv;
  void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAG = `
  precision mediump float;
  varying vec2 uv;
  uniform sampler2D uTex;
  uniform vec2 uRes, uSize, uFoc, uHue;
  uniform float uSat, uAmt, uZoom;
  ${HOLD_GLSL}
  void main() {
    float rc = uRes.x / uRes.y;
    float rm = uSize.x / uSize.y;
    vec2 s = rc > rm ? vec2(1.0, rm / rc) : vec2(rc / rm, 1.0);
    s /= uZoom;
    vec2 st = clamp((1.0 - s) * uFoc + uv * s, 0.0, 1.0);
    gl_FragColor = vec4(hold(texture2D(uTex, st).rgb, uHue, uSat, uAmt), 1.0);
  }
`;

/**
 * Draws one image or video into a canvas with the silk held in colour.
 * Returns null when WebGL is unavailable, so callers can fall back to a
 * CSS greyscale filter. `amount` (0–1) is read every frame.
 */
export function mountSilkHold(
  canvas: HTMLCanvasElement,
  source: HTMLImageElement | HTMLVideoElement,
  opts: HoldOptions,
) {
  const gl = canvas.getContext("webgl", { premultipliedAlpha: false, antialias: false });
  if (!gl) return null;

  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "shader");
    return sh;
  };

  let prog: WebGLProgram;
  try {
    prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
  } catch {
    return null;
  }
  gl.useProgram(prog);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const U = (n: string) => gl.getUniformLocation(prog, n);
  const u = {
    res: U("uRes"), size: U("uSize"), foc: U("uFoc"), hue: U("uHue"),
    sat: U("uSat"), amt: U("uAmt"), zoom: U("uZoom"),
  };

  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([20, 20, 20, 255]));

  const focus = opts.focus ?? [0.5, 0.5];
  gl.uniform2f(u.foc, focus[0], 1 - focus[1]);
  gl.uniform2f(u.hue, opts.hues[0] ?? -1, opts.hues[1] ?? -1);
  gl.uniform1f(u.sat, opts.sat ?? 0.45);

  const isVideo = source instanceof HTMLVideoElement;
  let uploaded = false;
  const state = { amount: 0, zoom: 1 };

  const draw = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.uniform2f(u.res, w, h);

    const ready = isVideo
      ? (source as HTMLVideoElement).readyState >= 2
      : (source as HTMLImageElement).complete && (source as HTMLImageElement).naturalWidth > 0;
    if (ready && (isVideo || !uploaded)) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      const sw = isVideo ? (source as HTMLVideoElement).videoWidth : (source as HTMLImageElement).naturalWidth;
      const sh = isVideo ? (source as HTMLVideoElement).videoHeight : (source as HTMLImageElement).naturalHeight;
      gl.uniform2f(u.size, sw, sh);
      uploaded = true;
    }
    if (!uploaded) return;
    gl.uniform1f(u.amt, state.amount);
    gl.uniform1f(u.zoom, state.zoom);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  return { draw, state };
}
