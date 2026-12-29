import { WHITE } from "../lib/codeLogo";

// Thousands of letters at once, which only the graphics card keeps up with. Every letter is
// drawn once, with its glow, on a sheet that all the others are copied from.

export type Colour = [number, number, number];

const EACH = 14;
const MOST = 24_000;
const SIDE = 1024;
const PAD = 7;

const CORNERS = `#version 300 es
layout(location=0) in vec4 box; layout(location=1) in vec2 turn; layout(location=2) in vec4 cut; layout(location=3) in vec4 ink;
uniform vec2 size; out vec2 at; out vec4 colour;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = (c - .5) * box.zw;
  p = vec2(p.x * turn.x - p.y * turn.y, p.x * turn.y + p.y * turn.x) + box.xy;
  at = cut.xy + c * cut.zw;
  colour = ink;
  gl_Position = vec4(p.x / size.x * 2. - 1., 1. - p.y / size.y * 2., 0, 1);
}`;
const DOTS = `#version 300 es
precision mediump float; in vec2 at; in vec4 colour; uniform sampler2D sheet; out vec4 o;
void main() { o = texture(sheet, at) * vec4(colour.rgb * colour.a, colour.a); }`;

export class Sheet {
  private gl: WebGL2RenderingContext;
  private size: WebGLUniformLocation | null;
  private load = new Float32Array(EACH * MOST);
  private count = 0;
  private sheet = document.createElement("canvas");
  private paper: CanvasRenderingContext2D;
  private letters: WebGLTexture;
  private photo: WebGLTexture;
  private known = new Map<string, Map<string, number[]>>();
  private pen = { x: 0, y: 0, tall: 0 };
  /** A letter was added that the graphics card does not have yet. */
  private stale = false;
  private sharp = Math.min(devicePixelRatio || 1, 2) * 1.2;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) throw new Error("there is no graphics card to draw with");
    this.gl = gl;
    this.sheet.width = this.sheet.height = SIDE;
    this.paper = this.sheet.getContext("2d")!;
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, CORNERS], [gl.FRAGMENT_SHADER, DOTS]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    this.size = gl.getUniformLocation(program, "size");
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, this.load.byteLength, gl.DYNAMIC_DRAW);
    for (const [at, size, from] of [[0, 4, 0], [1, 2, 4], [2, 4, 6], [3, 4, 10]]) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, EACH * 4, from * 4);
      gl.vertexAttribDivisor(at, 1);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.letters = this.texture();
    this.photo = this.texture();
  }

  private texture() {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    return texture;
  }

  /** The picture that pieces are cut from. */
  bring(photo: HTMLCanvasElement) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.photo);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photo);
  }

  clear(width: number, height: number) {
    const { gl } = this;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.size, width, height);
  }

  /** Has a letter ready before it is needed. Where it is on the sheet, and how big it is drawn. */
  glyph(ch: string, font: string) {
    let of = this.known.get(font);
    if (!of) this.known.set(font, (of = new Map()));
    const before = of.get(ch);
    if (before) return before;
    const { paper, pen, sharp } = this;
    const px = parseFloat(font.match(/([\d.]+)px/)?.[1] ?? "12");
    const h = Math.ceil((px * 1.4 + PAD * 2) * sharp);
    paper.setTransform(1, 0, 0, 1, 0, 0);
    paper.font = font;
    const w = Math.ceil((paper.measureText(ch).width + PAD * 2) * sharp);
    if (pen.x + w > SIDE) {
      pen.x = 0;
      pen.y += pen.tall;
      pen.tall = 0;
    }
    if (pen.y + h > SIDE) {
      // Full: a page in many languages. It turns into code all the same.
      const other = this.known.values().next().value?.values().next().value ?? [0, 0, 0, 0, 0, 0];
      of.set(ch, other);
      return other;
    }
    paper.setTransform(sharp, 0, 0, sharp, pen.x + w / 2, pen.y + h / 2);
    paper.textAlign = "center";
    paper.textBaseline = "middle";
    paper.fillStyle = "#fff";
    paper.shadowColor = "#ffffffb0";
    paper.shadowBlur = 5 * sharp;
    paper.fillText(ch, 0, 0);
    paper.shadowColor = "transparent";
    paper.fillText(ch, 0, 0);
    const glyph = [pen.x / SIDE, pen.y / SIDE, w / SIDE, h / SIDE, w / sharp, h / sharp];
    pen.x += w;
    pen.tall = Math.max(pen.tall, h);
    of.set(ch, glyph);
    this.stale = true;
    return glyph;
  }

  put(ch: string, font: string, colour: Colour, x: number, y: number, alpha: number, big = 1, cos = 1, sin = 0) {
    const g = this.glyph(ch, font);
    this.add(x, y, g[4] * big, g[5] * big, cos, sin, g[0], g[1], g[2], g[3], colour, alpha);
  }

  add(x: number, y: number, w: number, h: number, cos: number, sin: number, u: number, v: number, across: number, down: number, colour: Colour, alpha: number) {
    if (this.count >= MOST) return;
    this.load.set([x, y, w, h, cos, sin, u, v, across, down, colour[0], colour[1], colour[2], alpha], this.count++ * EACH);
  }

  /** Draws everything that was put down since the last time. */
  send(from: "letters" | "photo") {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this[from]);
    if (from === "letters" && this.stale) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.sheet);
      this.stale = false;
    }
    if (!this.count) return;
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.load, 0, this.count * EACH);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    this.count = 0;
  }
}

const eye = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
const seen = new Map<string, Colour>();
/** Any colour as three numbers. */
export function rgb(colour: string): Colour {
  let found = seen.get(colour);
  if (!found) {
    eye.clearRect(0, 0, 1, 1);
    eye.fillStyle = colour;
    eye.fillRect(0, 0, 1, 1);
    const dot = eye.getImageData(0, 0, 1, 1).data;
    seen.set(colour, (found = [dot[0] / 255, dot[1] / 255, dot[2] / 255]));
  }
  return found;
}

export const PURE = rgb(WHITE);
