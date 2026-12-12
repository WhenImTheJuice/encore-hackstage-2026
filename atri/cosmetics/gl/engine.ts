// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE SCENE ENGINE (WebGL2): every layer of a cosmetic scene (skies, aurora,
 * nebula, stars, mountains, water, rain on glass, the synthwave floor, god
 * rays, grain, AND the particles) renders on the GPU in ONE run per frame:
 * full-screen shader passes ping-pong between two RGBA8 textures, and
 * sprite passes (particles, sparks, ribbons) draw thousands of instanced
 * quads straight into the current one with a single call each.
 *
 * WHY ONE RUN: Canvas2D is replayed on the browser's GPU thread one call at a
 * time. A particle layer drawn in 2D was ~600 calls a frame, and every 2D
 * layer between two shader layers forced the picture across the 2D/GL border
 * twice (an upload and a copy back). Measured, that was what saturated the
 * GPU thread in the Theater, the Market and on Home. Now a scene is one run
 * and one copy out; a rare 2D-only layer (a koi pond, lanterns) is painted to
 * a scratch canvas and composited in the same run.
 *
 * TWO KINDS OF ENGINE:
 *   shared     one context for every small canvas on the page (market tiles,
 *              cards, banners); it renders into a sub-rectangle of its own
 *              canvas, which the caller copies out with one drawImage.
 *   dedicated  a big canvas (Home's background, the Theater's two layers)
 *              owns a context and the engine renders straight into it: no
 *              copy at all, the compositor shows the result.
 */
import type { Music } from '../music'

export interface GLFrame {
  /** box in CSS px and the backing scale */
  w: number; h: number; dpr: number
  /** seconds */
  t: number
  /** 0..1 music drive (0 when quiet) */
  beat: number; energy: number
  bass?: number; mid?: number; high?: number
  /** 0..1 a drop just landed (spring), a build is under way */
  drop?: number; build?: number
  /** 0..1 how loud the picture may get with the music (a theater show: 1) */
  react?: number
  /** her centre in box fractions (0..1, y from the top) */
  focus?: [number, number]
  /** per-instance variation */
  seed: number
  /** hue shift in degrees (a show's section colour) */
  hue?: number
  /** everything the sphere hears (see cosmetics/music.ts) */
  m?: Music
  /** the object stateful layers (particle fields) belong to: one per canvas */
  owner?: object
  /** the integrated music clock */
  flow?: number
  /** a dedicated engine may draw its slow layers a few times a second and blend between (no music: see RUNS) */
  cache?: boolean
}

export type Uniforms = Record<string, number | number[] | Float32Array>

export interface Pass {
  /** fragment body: must define `vec4 layer(vec2 fc)` returning PREMULTIPLIED colour */
  src?: string
  /** layer data -> uniforms */
  uniforms?: (l: any, f: GLFrame) => Uniforms
  /** reads uPrev in a non-trivial way (refraction, reflection) */
  readsPrev?: boolean
  /**
   * A SPRITE pass instead of a full-screen one: draws instanced quads (see
   * Engine.sprites) straight onto the picture so far. `alpha` is the layer's.
   */
  draw?: (eng: Engine, l: any, f: GLFrame, alpha: number) => void
  /** A 2D pass: paints into the scratch canvas it is given, which is then composited */
  paint2d?: (ctx: CanvasRenderingContext2D, l: any, f: GLFrame) => void
  /**
   * Pictures this pass samples, bound as uPhoto (unit 2) and uPhoto2 (unit 3).
   * Uploaded once per context (mipmapped); a null is bound as plain white, so
   * the shader must check it has a picture (the photo pass is told its sizes).
   */
  images?: (l: any, f: GLFrame) => (TexImageSource | null)[]
  /**
   * Numbers this pass reads (a tree's skeleton): an RGBA32F texture, 256
   * texels a row, bound as uData (unit 4) and read with texelFetch. Uploaded
   * once per array (the same array object is the same texture).
   */
  data?: (l: any, f: GLFrame) => Float32Array | null
  /**
   * A STILL layer too costly to draw every frame (a raymarched landscape):
   * rendered once per box size and layer data into its own texture, a few
   * strips a frame so no frame stalls, then composited from that texture.
   * It sees no uPrev (it is drawn on transparent) and a fixed uT.
   */
  bake?: boolean
  /**
   * A SOFT layer (an aurora, a nebula) drawn every frame at this fraction of
   * the resolution into its own texture, then scaled up as it is composited:
   * a quarter of the pixels at 0.5, and nothing in it has a hard edge to lose.
   */
  lowres?: number
  /**
   * A baked layer that changes slowly with something outside its data (the
   * clock: a live sky): this string joins its bake key, so a new value bakes
   * it again. The last whole bake keeps showing until the new one is whole.
   */
  bakeKey?: (l: any, f: GLFrame) => string
  /**
   * The pass also sees the picture so far BLURRED (bound as uBlur, unit 5, sampled at
   * gl_FragCoord.xy / (the picture's size in px)): a frosted glass, a depth of field.
   * The value is the blur's radius in css px. Made by a cheap chain: a quarter-size copy,
   * then a separable Gaussian there.
   */
  blurPrev?: (l: any) => number
  /**
   * HOW LONG A PICTURE OF THIS LAYER STANDS IN FOR IT, in seconds, while no
   * music drives it: drawn that often and blended between (see RUNS). Only a
   * layer that drifts smoothly may say so, after its blend has been measured
   * against the true frame. Absent: drawn every frame.
   */
  tempo?: number | ((l: any) => number)
  /** the layer has a fast moment (a shooting star) somewhere in [t0, t1]: it is drawn live then */
  busy?: (l: any, t0: number, t1: number) => boolean
  /** costly enough that a run of it alone is worth a blend pass */
  heavy?: boolean
  /**
   * A SOFT layer whose costly part does not hear the music (the aurora: a
   * march of 45 steps x 6 ribbons a pixel), in two halves. `bake` defines
   * `void splitBake(vec2 fc)`, which fills `splitOut[0..layers-1]` with what
   * the march gathers with the music silent; it is drawn at the ticks of
   * `tempo` on the stage's own clock (GLFrame.flow), a tick ahead as RUNS
   * does. `apply` defines `vec4 splitApply(vec2 fc, vec4 X[layers])`: the
   * layer's frame from that (the two ticks around now, blended), with the
   * music and the colours put on it every frame. Only with `lowres` (both
   * halves draw at that size).
   */
  split?: { bake: string; apply: string; layers: number }
}

export interface Item {
  pass: Pass; key: string; l: any; blend: number; alpha: number
  /**
   * Render this layer as if the box were `h` css px tall (anchored at the
   * top) instead of the canvas height: the Theater lays a show's set out so
   * its ground meets her floor, which can be below the bottom of the screen.
   */
  box?: { h: number }
}

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`

/** GLSL shared by every pass */
export const COMMON = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragOut;
uniform sampler2D uPrev;
uniform vec2 uRes;          // backing px of the box
uniform float uDpr, uT, uBeat, uEnergy, uBass, uMid, uHigh, uDrop, uBuild, uReact, uSeed, uAlpha, uBlend, uHue;
uniform vec2 uFocus;        // box fractions, y from the top
uniform vec3 uCols[8];
uniform float uColA[8];
uniform int uNCols;
uniform vec4 uP0, uP1, uP2, uP3;
uniform vec2 uOff;          // the box's offset from the render target, device px
uniform vec2 uTexSz;        // the ping-pong textures' size, device px
// THE MUSIC (cosmetics/music.ts): envelopes 0..1, and hit COUNTERS (+1 per
// hit: hash one to choose WHICH star glints this time)
uniform vec4 uM0;   // kick, snare, hats, voice
uniform vec4 uM1;   // sparkle (a struck tone), wash (a cymbal), bloom (a pad), impact (a drop)
uniform vec4 uM2;   // tension (a build), slide (808 glide -1..1), busy, phase (0..1 inside the beat)
uniform vec4 uM3;   // kickN, snareN, hatN, sparkN
uniform vec4 uM4;   // bass note (0..1 around the octave, -1 none), harmony 0..1, bass body, on
uniform vec4 uM5;   // washN, sectionN, dropN, beatN
uniform vec4 uM6;   // seconds since the last kick, snare, hat, struck tone
uniform vec4 uM7;   // seconds since the last cymbal, drop, section, bass-note change
uniform vec4 uM8;   // the ages of the 2nd and 3rd most recent kick, and snare (waves that travel)
#define mKick uM0.x
#define mSnare uM0.y
#define mHats uM0.z
#define mVoice uM0.w
#define mSpark uM1.x
#define mWash uM1.y
#define mBloom uM1.z
#define mImpact uM1.w
#define mTension uM2.x
#define mSlide uM2.y
#define mBusy uM2.z
#define mPhase uM2.w
#define mKickN uM3.x
#define mSnareN uM3.y
#define mHatN uM3.z
#define mSparkN uM3.w
#define mNote uM4.x
#define mHarm uM4.y
#define mBassB uM4.z
#define mOn uM4.w
#define mWashN uM5.x
#define mSectN uM5.y
#define mDropN uM5.z
#define mBeatN uM5.w
#define mKickT uM6.x
#define mSnareT uM6.y
#define mHatT uM6.z
#define mSparkT uM6.w
#define mWashT uM7.x
#define mDropT uM7.y
#define mSectT uM7.z
#define mNoteT uM7.w
#define mKickT2 uM8.x
#define mKickT3 uM8.y
#define mSnareT2 uM8.z
#define mSnareT3 uM8.w

#define PI 3.14159265
#define TAU 6.2831853

// ---- hashes and noise ------------------------------------------------------
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
vec3 hash32(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yzz) * p3.zyx); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash12(i), b = hash12(i + vec2(1, 0)), c = hash12(i + vec2(0, 1)), d = hash12(i + vec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
// gradient noise, -1..1
float gnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 ga = hash22(i) * 2.0 - 1.0, gb = hash22(i + vec2(1, 0)) * 2.0 - 1.0, gc = hash22(i + vec2(0, 1)) * 2.0 - 1.0, gd = hash22(i + vec2(1, 1)) * 2.0 - 1.0;
  float va = dot(ga, f), vb = dot(gb, f - vec2(1, 0)), vc = dot(gc, f - vec2(0, 1)), vd = dot(gd, f - vec2(1, 1));
  return (mix(mix(va, vb, u.x), mix(vc, vd, u.x), u.y)) * 1.4;
}
float fbm(vec2 p, int oct) {
  float s = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 7; i++) { if (i >= oct) break; s += a * gnoise(p); p = m * p; a *= 0.5; }
  return s;
}
float ridged(vec2 p, int oct) {
  float s = 0.0, a = 0.5, w = 1.0;
  mat2 m = mat2(1.7, 1.1, -1.1, 1.7);
  for (int i = 0; i < 7; i++) { if (i >= oct) break; float n = 1.0 - abs(gnoise(p)); n *= n; s += a * n * w; w = clamp(n * 1.6, 0.0, 1.0); p = m * p; a *= 0.5; }
  return s;
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float sat(float x) { return clamp(x, 0.0, 1.0); }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// where box coordinate fcb (0..1, y up) sits in the picture so far
vec2 prevUV(vec2 fcb) { return (fcb * uRes - uOff) / uTexSz; }

// ---- music helpers -------------------------------------------------------------
// is the thing with this id one of the "share" chosen by hit number n? (a new
// handful every hit)
float picked(vec2 id, float n, float share) { return step(hash12(id * 1.13 + vec2(n * 7.31, n * 1.73)), share); }
// a hit's flash: 1 at the hit, gone after about 1/rate seconds
float hitEnv(float age, float rate) { return age < 20.0 ? exp(-age * rate) : 0.0; }
// how much a layer with reaction k shows the music (0 when nothing plays)
float mk(float k) { return mOn * min(1.0, k * 2.8); }
// the beat clock as motion: a quick surge right after the beat that settles
// before the next; used as a FRACTION of a repeat, so the wrap from one beat
// to the next is invisible
float surge() { return 1.0 - pow(1.0 - mPhase, 3.0); }
// the bass note as a colour: twelve semitones round the wheel
vec3 noteCol(float note) { return 0.55 + 0.45 * cos(TAU * (note + vec3(0.0, 0.33, 0.67))); }

// ---- colour ------------------------------------------------------------------
vec3 hueRot(vec3 c, float deg) {
  if (abs(deg) < 0.01) return c;
  float a = deg * PI / 180.0; float co = cos(a), si = sin(a);
  mat3 m = mat3(0.213 + co * 0.787 - si * 0.213, 0.213 - co * 0.213 + si * 0.143, 0.213 - co * 0.213 - si * 0.787,
                0.715 - co * 0.715 - si * 0.715, 0.715 + co * 0.285 + si * 0.140, 0.715 - co * 0.715 + si * 0.715,
                0.072 - co * 0.072 + si * 0.928, 0.072 - co * 0.072 - si * 0.283, 0.072 + co * 0.928 + si * 0.072);
  return clamp(m * c, 0.0, 1.0);
}
vec3 col(int i) { return hueRot(uCols[clamp(i, 0, 7)], uHue); }
float cola(int i) { return uColA[clamp(i, 0, 7)]; }
// sample the layer's colour list as a smooth ramp, t in 0..1
vec3 ramp(float t) {
  int n = max(uNCols, 1);
  if (n == 1) return col(0);
  float x = clamp(t, 0.0, 1.0) * float(n - 1);
  int i = int(min(floor(x), float(n - 2)));
  return mix(col(i), col(i + 1), smoothstep(0.0, 1.0, x - float(i)));
}
float rampA(float t) {
  int n = max(uNCols, 1);
  if (n == 1) return cola(0);
  float x = clamp(t, 0.0, 1.0) * float(n - 1);
  int i = int(min(floor(x), float(n - 2)));
  return mix(cola(i), cola(i + 1), x - float(i));
}

// ---- coordinates -------------------------------------------------------------
// fc: 0..1 across the box, y UP. top(): y from the TOP (the data's convention).
// P(): centred, in box heights (x spans +-aspect/2): what a resize must not move.
float aspect() { return uRes.x / uRes.y; }
vec2 P(vec2 fc) { return (fc - 0.5) * vec2(aspect(), 1.0); }
vec2 top(vec2 fc) { return vec2(fc.x, 1.0 - fc.y); }
// one CSS px in box heights
float cssPx() { return uDpr / uRes.y; }

// ---- composition -------------------------------------------------------------
vec4 compose(vec4 prev, vec4 src) {
  src *= uAlpha;
  if (uBlend < 0.5) return src + prev * (1.0 - src.a);                       // normal (over)
  if (uBlend < 1.5) return vec4(1.0 - (1.0 - prev.rgb) * (1.0 - src.rgb), prev.a + src.a * (1.0 - prev.a));  // screen
  if (uBlend < 2.5) return vec4(prev.rgb + src.rgb, min(1.0, prev.a + src.a));  // lighter (add)
  if (uBlend < 3.5) return vec4(mix(prev.rgb, prev.rgb * (src.rgb / max(src.a, 1e-4)), src.a), prev.a);  // multiply
  // overlay / soft-light: approximate as soft light
  vec3 s = src.rgb / max(src.a, 1e-4);
  vec3 sl = mix(2.0 * prev.rgb * s + prev.rgb * prev.rgb * (1.0 - 2.0 * s), sqrt(max(prev.rgb, 0.0)) * (2.0 * s - 1.0) + 2.0 * prev.rgb * (1.0 - s), step(0.5, s));
  return vec4(mix(prev.rgb, sl, src.a), prev.a);
}
// blue-noise-ish dither against banding
float dither(vec2 fc) { return (hash12(fc * uRes + fract(uT * 7.0) * 17.0) - 0.5) / 255.0; }
`

const COPY = `${COMMON}
void main() { fragOut = texture(uPrev, vUv); }`
/** the last step of every run: the finished picture onto the canvas */
const COPY_OUT = `${COMMON}\nuniform vec2 uUvScale;\nvoid main() { fragOut = texture(uPrev, (gl_FragCoord.xy / uRes) * uUvScale); }`

/* ---- sprites: instanced quads -------------------------------------------------
 * One instance = 12 floats:
 *   x, y, hw, hh     centre and half-extents in DEVICE px, y from the top
 *                    (a negative hw mirrors a texture)
 *   angle, alpha, add, shape
 *                    add 0 = normal, 1 = pure light (premultiplied output with
 *                    alpha 0 adds), so both mix in one draw
 *   r, g, b, p       tint (a texture is multiplied by it) and a shape parameter
 * Shapes: 0 texture, 1 soft glow, 2 disc, 3 streak (x along, head at +1; p =
 * tail fade), 4 four-point glint, 5 ring (p = width), 6 bokeh disc, 7 a
 * star (a hot core, a halo, four long tapering spikes and four short ones; p =
 * how long the short ones are), 8 a puff of smoke or steam (p = its seed), 9 a
 * flame tongue (p = its seed; y up the quad is up the flame), 10 a cone of
 * light through haze (from the fixture at x -1 to x +1; p = its width at the
 * fixture, as a share of its width at the end).
 */
export const SPRITE_FLOATS = 12
export const SHAPE = { tex: 0, glow: 1, disc: 2, streak: 3, glint: 4, ring: 5, bokeh: 6, star: 7, puff: 8, flame: 9, beam: 10 } as const

const SPRITE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 iA;
layout(location = 2) in vec4 iB;
layout(location = 3) in vec4 iC;
uniform vec2 uRes;
out vec2 vUv;
out vec2 vQ;
out vec2 vPx;
flat out vec4 vB;
flat out vec4 vC;
void main() {
  vec2 l = aCorner * iA.zw;
  float c = cos(iB.x), s = sin(iB.x);
  vec2 p = iA.xy + vec2(l.x * c - l.y * s, l.x * s + l.y * c);
  gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
  vUv = aCorner * 0.5 + 0.5;
  vQ = aCorner;
  vPx = max(abs(iA.zw), vec2(0.5));
  vB = iB; vC = iC;
}`

const SPRITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in vec2 vQ;
in vec2 vPx;
flat in vec4 vB;
flat in vec4 vC;
uniform sampler2D uTex;
uniform vec2 uAtlas;        // a texture atlas: cells across, down (a sprite's cell is its p)
out vec4 o;
void main() {
  float shape = vB.w;
  vec3 tint = vC.rgb;
  float prm = vC.a;
  float d = length(vQ);
  float g;
  vec4 c;
  if (shape < 0.5) {
    vec2 cell = vec2(mod(prm, uAtlas.x), floor(prm / uAtlas.x));
    c = texture(uTex, (cell + 0.02 + vUv * 0.96) / uAtlas);
    c.rgb *= tint;
  } else if (shape < 1.5) {
    // a soft light that reaches exactly nothing at the edge of its quad
    g = exp(-d * d * 4.5) * (1.0 - smoothstep(0.75, 1.0, d));
    c = vec4(tint * g, g);
  } else if (shape < 2.5) {
    // a disc with a one-pixel anti-aliased edge (prm: extra softness 0..1)
    float px = 1.0 / vPx.x;
    g = 1.0 - smoothstep(max(0.0, 1.0 - px * 1.5 - prm), 1.0, d);
    c = vec4(tint * g, g);
  } else if (shape < 3.5) {
    // a streak: soft across, rounded ends, fading toward the tail by prm
    float across = 1.0 - smoothstep(0.0, 1.0, abs(vQ.y));
    across *= across;
    float ends = 1.0 - smoothstep(1.0 - min(0.9, vPx.y / vPx.x * 1.2), 1.0, abs(vQ.x));
    float tail = mix(1.0, pow(vQ.x * 0.5 + 0.5, 1.6), prm);
    g = across * ends * tail;
    c = vec4(tint * g, g);
  } else if (shape < 4.5) {
    // a four-point glint: two thin arms and a hot core
    vec2 q = abs(vQ);
    float arms = exp(-q.y * 18.0) * pow(max(0.0, 1.0 - q.x), 2.0) + exp(-q.x * 18.0) * pow(max(0.0, 1.0 - q.y), 2.0);
    g = min(1.0, arms * 0.9 + exp(-d * d * 30.0));
    c = vec4(tint * g, g);
  } else if (shape < 5.5) {
    float w = max(0.02, prm);
    g = exp(-pow((d - (1.0 - w * 1.5)) / w, 2.0)) * (1.0 - smoothstep(0.96, 1.0, d));
    c = vec4(tint * g, g);
  } else if (shape < 6.5) {
    // bokeh: an even disc with a brighter rim, soft edge
    float px = 1.5 / vPx.x;
    float inside = 1.0 - smoothstep(1.0 - px - 0.06, 1.0, d);
    g = inside * (0.55 + 0.45 * smoothstep(0.55, 0.95, d));
    c = vec4(tint * g, g);
  } else if (shape < 7.5) {
    // a star: spikes that taper to nothing, thinner than a pixel never (they
    // would shimmer), a white-hot core in a halo of its colour
    vec2 q = abs(vQ);
    float px = 1.0 / vPx.x;
    float wS = max(0.012, px * 0.9);
    float sp = exp(-q.y / wS) * pow(max(0.0, 1.0 - q.x), 3.0) + exp(-q.x / wS) * pow(max(0.0, 1.0 - q.y), 3.0);
    vec2 r = vec2(q.x + q.y, abs(q.x - q.y)) * 0.70710678;
    float sp2 = (exp(-r.y / wS) * pow(max(0.0, 1.0 - r.x / max(0.05, prm)), 3.0)) * 0.55;
    float core = exp(-d * d * 60.0);
    float halo = exp(-d * d * 9.0) * 0.35;
    float wh = min(1.0, core * 1.2 + sp * 0.35);
    c = vec4(mix(tint, vec3(1.0), wh) * (sp + sp2 + core + halo), min(1.0, sp + sp2 + core + halo));
  } else if (shape < 8.5) {
    // a puff: a soft lumpy blob (value noise over its quad, seeded by p)
    vec2 q = vQ * 2.2 + prm * 7.31;
    vec2 i0 = floor(q), f = fract(q); f = f * f * (3.0 - 2.0 * f);
    float h00 = fract(sin(dot(i0, vec2(127.1, 311.7))) * 43758.5453), h10 = fract(sin(dot(i0 + vec2(1, 0), vec2(127.1, 311.7))) * 43758.5453);
    float h01 = fract(sin(dot(i0 + vec2(0, 1), vec2(127.1, 311.7))) * 43758.5453), h11 = fract(sin(dot(i0 + vec2(1, 1), vec2(127.1, 311.7))) * 43758.5453);
    float nz = mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
    g = smoothstep(1.0, 0.35, d + (nz - 0.5) * 0.5) * (0.6 + 0.4 * nz);
    c = vec4(tint * g, g);
  } else if (shape > 9.5) {
    // a cone of light: widening from the fixture, soft-edged, brightest near
    // the lens and along its axis, fading out along its throw
    float u = vQ.x * 0.5 + 0.5;
    float wdt = mix(max(prm, 0.02), 1.0, u);
    float ac = abs(vQ.y) / wdt;
    float edge = 1.0 - smoothstep(0.45, 1.0, ac);
    float axis = exp(-ac * ac * 6.0) * 0.6;
    float along = pow(1.0 - u, 0.8) * smoothstep(0.0, 0.03, u);
    g = (edge * 0.55 + axis) * along;
    c = vec4(tint * g, g);
  } else {
    // a flame tongue: wide and white-hot at the root, licking to a point, its
    // edge broken by a rising flicker
    vec2 q = vec2(vQ.x, vQ.y * -1.0);                  // y up
    float y01 = q.y * 0.5 + 0.5;
    float wdt = mix(0.85, 0.05, pow(y01, 0.8));
    float fl = sin(q.y * 9.0 - prm * 13.0 + vQ.x * 3.0) * 0.08 + sin(q.y * 17.0 - prm * 21.0) * 0.04;
    float xx = abs(q.x + fl * y01) / max(wdt, 0.02);
    g = (1.0 - smoothstep(0.55, 1.0, xx)) * smoothstep(-1.0, -0.75, q.y) * (1.0 - smoothstep(0.7, 1.0, y01));
    float hot = (1.0 - smoothstep(0.0, 0.6, xx)) * (1.0 - y01);
    c = vec4(mix(tint, vec3(1.0, 0.97, 0.85), hot * 0.8) * g, g);
  }
  o = c * vB.y;
  o.a *= 1.0 - vB.z;
}`

const IMAGE_FS = `${COMMON}
uniform vec2 uUvScale;
uniform sampler2D uImg;
void main() {
  vec2 uv = (gl_FragCoord.xy / uRes) * uUvScale;
  vec4 prev = texture(uPrev, uv);
  vec4 src = texture(uImg, uv);
  fragOut = compose(prev, src);
}`

/** the blur chain: a quarter-size copy of the picture (4x4 texels averaged), then a Gaussian each way */
const DOWN_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uSrcPx;     // one source texel, in uv
uniform vec2 uScale;     // small px -> source uv
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy * uScale;
  o = 0.25 * (texture(uSrc, uv + uSrcPx * vec2(-1.0, -1.0)) + texture(uSrc, uv + uSrcPx * vec2(1.0, -1.0))
            + texture(uSrc, uv + uSrcPx * vec2(-1.0, 1.0)) + texture(uSrc, uv + uSrcPx * vec2(1.0, 1.0)));
}`
const GAUSS_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uStep;      // one tap's step, in uv
uniform vec2 uSize;      // the small target, px
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec4 a = texture(uSrc, uv) * 0.2270;
  a += (texture(uSrc, uv + uStep * 1.3846) + texture(uSrc, uv - uStep * 1.3846)) * 0.3162;
  a += (texture(uSrc, uv + uStep * 3.2308) + texture(uSrc, uv - uStep * 3.2308)) * 0.0703;
  o = a;
}`

/** a lens's blur: a disc of taps (golden angle), the bright ones weighing more, so lights open into bokeh */
const DISC_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uSize;      // the small target, px
uniform float uR;        // the disc's radius, small px
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int i = 0; i < 40; i++) {
    float fi = float(i) + 0.5;
    float r = sqrt(fi / 40.0) * uR;
    float a = fi * 2.39996;
    vec3 c = texture(uSrc, uv + vec2(cos(a), sin(a)) * r / uSize).rgb;
    float wt = 1.0 + dot(c, vec3(0.3, 0.59, 0.11)) * 6.0;
    acc += c * wt;
    wsum += wt;
  }
  o = vec4(acc / wsum, 1.0);
}`

const BAKED_FS = `${COMMON}
uniform vec2 uUvScale;
uniform sampler2D uBaked;
void main() {
  // the picture so far is the full target (not the layer's box: a Theater set's box is
  // taller or shorter than the screen); the layer's own texture is in box coordinates
  vec4 prev = texture(uPrev, gl_FragCoord.xy / uTexSz);
  vec4 src = texture(uBaked, (gl_FragCoord.xy + uOff) / uRes);
  fragOut = compose(prev, src);
}`

/** RUNS: a run's two pictures, blended (the picture so far, for the first run) */
const XFADE_FS = `#version 300 es
precision highp float;
uniform sampler2D uA, uB;
uniform vec2 uTexSz;
uniform float uW;
out vec4 o;
void main() { vec2 uv = gl_FragCoord.xy / uTexSz; o = mix(texture(uA, uv), texture(uB, uv), uW); }`
/** RUNS: a later run's blended picture laid over the picture so far (premultiplied over) */
const XOVER_FS = `#version 300 es
precision highp float;
uniform sampler2D uPrev, uA, uB;
uniform vec2 uTexSz;
uniform float uW;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uTexSz;
  vec4 s = mix(texture(uA, uv), texture(uB, uv), uW);
  o = s + texture(uPrev, uv) * (1.0 - s.a);
}`
/** RUNS: the finished run into its own texture */
const KEYCOPY_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uTexSz;
out vec4 o;
void main() { o = texture(uSrc, gl_FragCoord.xy / uTexSz); }`
/** a run's picture at tick n (time n * dt) */
interface KeyTex { tex: WebGLTexture; fbo: WebGLFramebuffer; n: number }
/** a run of layers drawn at the ticks of dt: the pictures at the tick before now (a) and after (b) */
interface Run { dt: number; a: KeyTex | null; b: KeyTex | null; used: number }
interface RunAt { run: Run; start: number; end: number }
/** how long a picture of this layer stands in for it (0: drawn every frame), see Pass.tempo */
/** SPLIT: one baked moment of a split layer (Pass.split), its layered float target, and how many rows of it are drawn */
interface SplitTick { tex: WebGLTexture; fbo: WebGLFramebuffer; n: number; rows: number }
interface SplitState { ticks: SplitTick[]; used: number }
/** SPLIT: the next tick is drawn in this many bands, one a frame */
const SPLIT_BANDS = 6
const tempoOf = (it: Item): number => { const t = it.pass.tempo; const v = typeof t === 'function' ? t(it.l) : t; return v && v > 0 ? v : 0 }
/** a full-screen shader pass and nothing more (it may be the step that writes the canvas) */
const plainPass = (it: Item) => !!it.pass.src && !it.pass.draw && !it.pass.paint2d && !it.pass.lowres && !it.pass.bake && !it.box
/** a layer a later run may hold: it only lays paint over the picture (normal blending, never reads it) */
const overOnly = (it: Item) => !it.pass.readsPrev && !it.pass.blurPrev && it.blend === 0

/** a linked program: its uniforms' locations, and the values last sent to each (see Engine.common: a value the
 *  program already holds is not sent again) */
interface Prog { p: WebGLProgram; u: Map<string, WebGLUniformLocation | null>; done: boolean; sh: WebGLShader[]; c: Map<string, Float32Array> }
/** a baked layer: its texture, and how many rows of it are drawn so far (of h); once whole, what it fades in over and how slowly */
interface Baked { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number; rows: number; used: number; px: number; doneAt?: number; prev?: Baked; fadeMs?: number; dead?: boolean }
/** a bake being made: what to draw it with (the layer and the frame that last asked for it) and when it was last asked for */
interface BakeJob { it: Item; f: GLFrame; key: string; base: string; lk: string; pw: number; bh: number; sc: number; asked: number; slot?: Baked
  /** nothing of the layer is on show meanwhile (its first bake): it may take a bigger share of a frame */
  blind: boolean }
/** a strip on the GPU: its timer query, and which rows of which layer it drew */
interface BakeQ { q: WebGLQuery; ck: string; t: number; y0: number; y1: number; w: number; h: number; plan: number; cap: number }
/** the most baked pixels one engine keeps (RGBA8: 4 bytes each) */
const BAKE_BUDGET_PX = 20e6

/* BAKES ARE MADE BETWEEN FRAMES, A FEW MILLISECONDS AT A TIME ("everytime it does
   that [fold the sidebar], for a second or two, everything is laggy", 3 December).
   A still layer (the mountains, the blossom trees) is drawn once into a texture of
   the picture's size, and every new size draws it again. Folding the sidebar
   widened Home's background a little on every frame of the fold (fifteen sizes),
   and each size started a bake; its strips were sized by whether the GPU was done
   by the next frame, but a strip of 150 ms holds the next frame back until it is
   done, so the strips never shrank: 0.6 million pixels a strip, 50 to 190 ms of
   GPU each (measured on a MacBook Pro, M5 Pro: the Sakura Garden's mountains are
   ~280 ns a pixel), a second or two of a stalled window. Now:
     - a bake at a new size waits until that size has held for BAKE_SETTLE_MS (a
       fold, a window being dragged), showing meanwhile the last whole bake of the
       layer at any size, stretched to fit, and fades in over it once made (a
       design being edited shows its last look the same way);
     - strips are made by one pump (requestAnimationFrame) for every engine, a
       budget of GPU time a frame between them (4 ms; 30 for a layer with nothing
       of it on show yet), so a bake goes on at the screen's rate whatever the
       canvas's own (Home's background paints 15 times a second);
     - each strip is sized by what the rows it covers were measured to cost (timer
       queries, EXT_disjoint_timer_query_webgl2), by height: a row of mountains costs
       ten times a row of sky (Northern Lights: 650 ns a pixel against 22), and a bake
       starts at the bottom, so one cost for the whole layer, learnt at the top of the
       last bake, made the next bake's first strips 8 to 35 ms. The layer's height is
       cut into BAKE_BANDS bands, each with its own cost (the same at any size), and a
       band not measured yet is probed with a few rows. Without timer queries, by how
       long the GPU took to be seen done;
     - what the bands cost is shared by every engine and remembered between openings
       (BAKE_COST_KEY): the GPU is the same, and measuring 32 bands afresh (a frame or
       more each) is most of a first bake's time. */
/** how long a new size must hold before its bake starts (the sidebar folds in 200 ms) */
const BAKE_SETTLE_MS = 250
/** the GPU time a frame all bakes together may take (a 120 Hz frame is 8.3 ms, and the picture needs its share) */
const BAKE_FRAME_NS = 4e6
/** ...and when a layer has nothing on show while it is made (its first bake: Home just opened, the mountains not
 *  there yet: "mountains render slow", 25 October). A strip is followed by the next once it is seen done (the next
 *  frame for one of a few ms, the fourth at 120 Hz for one of this size), so bigger strips keep the GPU on the bake
 *  more of the time; the page's own thread never waits for them, but another canvas's frame (her sphere) may wait up to a strip.
 *  Measured on the Sakura Garden (M5 Pro, from the background's canvas entering the page to its mountains whole, a
 *  reopening with the costs remembered / the very first ever): before this engine 0.70-0.77 s with two frames of 48 to
 *  82 ms each time; at 12 ms 0.93-1.01 / 1.13-1.27 s; at 20, 0.82-0.88 / 1.03-1.15; at 30, 0.75-0.81 / 0.92-0.97 s,
 *  no frame of the page over 20 ms but its own first. (Smaller strips, one a frame, were slower: each strip's timer
 *  counts ~1.5 ms of other work, so they learnt the bands dearer and made more strips.) */
const BAKE_BLIND_FRAME_NS = 30e6
/** the rows a strip draws of a band not measured yet (the dearest measured, the scene studio's 3D mountains at 1000
 *  to 2500 ns a pixel, is 4 to 10 ms; a new design is measured afresh: moving the horizon puts mountains where the
 *  sky was) */
const BAKE_PROBE_PX = 0.004e6
/** what such a probe is reckoned to cost a pixel when nothing of its layer is measured yet (afterwards: the dearest
 *  band measured). The rest of the frame's budget goes on (a frame of probes alone left a first bake one band a frame:
 *  the blossom trees' probes, a few microseconds each, held the mountains back a third of a second) */
const BAKE_PROBE_NS_PX = 1000
/** timer results in a row that tell nothing before the timer is given up */
const BAKE_BAD_TIMES = 12
/** a still layer's height is cut into this many bands, each with its own cost to bake */
const BAKE_BANDS = 32
const BAKE_MAX_STRIP_PX = 0.6e6
/** without timer queries: where strips start, and the most they grow to */
const BAKE_NOTIMER_PX = 0.05e6
const BAKE_NOTIMER_MAX_PX = 0.15e6
/** a bake that takes the place of the same picture at another size (stretched meanwhile) fades in over it this fast
 *  (a live sky's next moment: 1800 ms)... */
const BAKE_SWAP_FADE_MS = 400
/** ...and over another design's (an edit in the scene studio: a mountain moved by a slider; slower, it is two
 *  mountains at once for a moment) */
const BAKE_EDIT_FADE_MS = 150

/** THE BAKE PUMP: every engine with a bake to make, one turn each a frame, within one budget */
const BAKING = new Set<Engine>()
let pumpId = 0
function pumpBakes() {
  pumpId = 0
  let left = [...BAKING].some(e => e.bakingBlind()) ? BAKE_BLIND_FRAME_NS : BAKE_FRAME_NS
  for (const e of [...BAKING]) {
    if (left <= 0) break
    left -= e.bakeTurn(left)
  }
  if (BAKING.size) pumpId = requestAnimationFrame(pumpBakes)
}
function wakeBakes(e: Engine) {
  BAKING.add(e)
  if (!pumpId && typeof requestAnimationFrame !== 'undefined') pumpId = requestAnimationFrame(pumpBakes)
}
/** the bands (BAKE_BANDS of a layer h rows high) rows y0..y1 cover, and how many rows of each */
function forBands(y0: number, y1: number, h: number, fn: (k: number, rows: number) => void) {
  for (let y = y0; y < y1;) {
    const k = Math.min(BAKE_BANDS - 1, Math.floor(y * BAKE_BANDS / h))
    const e = Math.min(y1, Math.ceil((k + 1) * h / BAKE_BANDS))
    if (e <= y) break
    fn(k, e - y)
    y = e
  }
}
/** WHAT A BAND COSTS, REMEMBERED (see BAKES ARE MADE BETWEEN FRAMES): GPU ns a pixel by layer and design (BakeJob.lk),
 *  by band of its height from the bottom up (0: not measured yet), for every engine. Kept in localStorage (not a dash.*
 *  key: those follow the account to other machines, and a cost is this machine's GPU's), the last BAKE_COST_KEEP
 *  designs used, as measured. A band read back from an earlier session is reckoned BAKE_COST_OLD dearer until it is
 *  measured again (the GPU may be slower now: on battery, not woken yet; measured, the first strips of a reopening
 *  were not); the margin is never stored, or a design left unused would grow dearer at every start */
interface BakeCost { c: Float64Array; now: Uint8Array }
const BAKE_COST_KEY = 'atri.bake.cost'
const BAKE_COST_KEEP = 48
const BAKE_COST_OLD = 1.1
let bakeCosts: Map<string, BakeCost> | null = null
let bakeCostSave = 0
function bakeCostsOf(): Map<string, BakeCost> {
  if (bakeCosts) return bakeCosts
  const m = bakeCosts = new Map<string, BakeCost>()
  try {
    const d = JSON.parse(localStorage.getItem(BAKE_COST_KEY) || 'null')
    if (d && d.v === 1 && Array.isArray(d.c)) for (const e of d.c) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !Array.isArray(e[1]) || e[1].length !== BAKE_BANDS) continue
      m.set(e[0], { c: Float64Array.from(e[1] as unknown[], x => typeof x === 'number' && x > 0 ? x : 0), now: new Uint8Array(BAKE_BANDS) })
    }
  } catch { /* none kept, or no storage: measured afresh */ }
  return m
}
/** the cost table of a layer and design (made, and marked as the last used, when asked to) */
function bakeCostOf(lk: string, make: boolean): BakeCost | undefined {
  const m = bakeCostsOf()
  let c = m.get(lk)
  if (!c && make) c = { c: new Float64Array(BAKE_BANDS), now: new Uint8Array(BAKE_BANDS) }
  if (c && make) { m.delete(lk); m.set(lk, c) }
  return c
}
/** what band k of a table is reckoned to cost now (0: not measured) */
function bandCost(c: BakeCost | undefined, k: number): number {
  return c ? c.c[k] * (c.now[k] ? 1 : BAKE_COST_OLD) : 0
}
/** kept a while after a bake is whole (one write, after its strips) */
function saveBakeCosts() {
  if (bakeCostSave || typeof window === 'undefined') return
  bakeCostSave = window.setTimeout(() => {
    bakeCostSave = 0
    try {
      const m = bakeCostsOf()
      while (m.size > BAKE_COST_KEEP) m.delete(m.keys().next().value!)
      const c: [string, number[]][] = []
      for (const [k, a] of m) if (k.length <= 4000) c.push([k, Array.from(a.c, x => x > 0 ? +x.toPrecision(3) : 0)])
      localStorage.setItem(BAKE_COST_KEY, JSON.stringify({ v: 1, c }))
    } catch { /* full or no storage: measured afresh next time */ }
  }, 1500)
}
/** (dev builds only) what the bakes did, for scripts/dev/playtest/t_fold.py: when each began and was whole, at what
 *  size, and what each strip took on the GPU (window.__bakes, the last 600) */
function devBake(e: Record<string, unknown>) {
  if (!false || typeof window === 'undefined') return
  const a: unknown[] = ((window as any).__bakes ??= [])
  a.push({ t: performance.now(), ...e })
  if (a.length > 600) a.splice(0, a.length - 600)
}

/* A WHOLE BAKE OUTLIVES ITS ENGINE ("mountains render slow", 25 October). Home's
   background engine is made when Home opens and destroyed when it closes, and
   every opening baked the mountains again, strip by strip at the background's
   15 frames a second: a range rising out of nothing for a second or more on
   every return to Home (on Windows longer). A finished bake is read back once,
   through a pixel buffer and a fence so no frame ever waits for it, and kept
   here; the next engine that needs the same layer at the same size puts it up
   in one upload. Bakes that follow the clock (a live sky's `bakeKey`) are not
   kept: they are made again on purpose. */
interface Kept { w: number; h: number; px: Uint8Array; used: number }
const KEPT = new Map<string, Kept>()
const KEPT_BUDGET_BYTES = 24e6     // a few whole-window bakes (one 1150x1035 range is 4.8 MB)
function keepBake(key: string, k: Kept) {
  KEPT.set(key, k)
  let total = 0
  for (const v of KEPT.values()) total += v.px.length
  while (total > KEPT_BUDGET_BYTES && KEPT.size > 1) {
    let oldK = '', oldT = Infinity
    for (const [kk, v] of KEPT) if (v.used < oldT) { oldT = v.used; oldK = kk }
    const o = KEPT.get(oldK)
    if (!o) break
    total -= o.px.length
    KEPT.delete(oldK)
  }
}

export interface EngineOpts {
  /** render straight into this canvas (dedicated) instead of an offscreen one (shared) */
  canvas?: HTMLCanvasElement
  /** the canvas has no transparency (a dedicated background) */
  opaque?: boolean
}


export class Engine {
  canvas: HTMLCanvasElement
  gl: WebGL2RenderingContext
  readonly dedicated: boolean
  /** device px of the box being rendered right now (sprite passes draw in these) */
  pw = 1; ph = 1
  private vao: WebGLVertexArrayObject
  private sVao: WebGLVertexArrayObject
  private sBuf: WebGLBuffer
  private sCap = 0
  private progs = new Map<string, Prog>()
  private fbo: [WebGLFramebuffer, WebGLFramebuffer]
  private tex: [WebGLTexture, WebGLTexture]
  private imgTex: WebGLTexture
  private white: WebGLTexture
  private texs = new Map<string, WebGLTexture>()
  private photoTexs = new WeakMap<object, WebGLTexture>()
  private tw = 0; private th = 0
  private cw = 0; private ch = 0
  private scratch: HTMLCanvasElement | null = null
  private parallel: any = null
  lost = false
  /** baked layers: key (kind | size | data) -> texture */
  private baked = new Map<string, Baked>()
  /** the blur chain's two quarter-size targets */
  private blurT: { tex: WebGLTexture[]; fbo: WebGLFramebuffer[]; w: number; h: number } | null = null
  /** make the blurred copy of the picture (see Pass.blurPrev); returns its texture */
  private blurOf(src: WebGLTexture, pw: number, ph: number, radiusPx: number): WebGLTexture {
    const gl = this.gl
    const w = Math.max(1, Math.ceil(pw / 4)), h = Math.max(1, Math.ceil(ph / 4))
    if (!this.blurT || this.blurT.w !== w || this.blurT.h !== h) {
      if (this.blurT) for (let i = 0; i < 2; i++) { gl.deleteTexture(this.blurT.tex[i]); gl.deleteFramebuffer(this.blurT.fbo[i]) }
      const tex: WebGLTexture[] = [], fbo: WebGLFramebuffer[] = []
      for (let i = 0; i < 2; i++) {
        const t = gl.createTexture()!
        gl.bindTexture(gl.TEXTURE_2D, t)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        const fb = gl.createFramebuffer()!
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0)
        tex.push(t); fbo.push(fb)
      }
      this.blurT = { tex, fbo, w, h }
    }
    const B = this.blurT
    // the quarter-size copy
    const dp = this.program('__down', DOWN_FS, VERT)
    gl.bindFramebuffer(gl.FRAMEBUFFER, B.fbo[0])
    gl.viewport(0, 0, w, h)
    gl.useProgram(dp.p)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, src)
    gl.uniform1i(this.loc(dp, 'uSrc'), 0)
    gl.uniform2f(this.loc(dp, 'uSrcPx'), 1 / this.tw, 1 / this.th)
    gl.uniform2f(this.loc(dp, 'uScale'), (pw / w) / this.tw, (ph / h) / this.th)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    // the lens: a disc of taps (lights open into bokeh), then a light Gaussian both ways to smooth it
    const rSmall = Math.max(0.5, radiusPx / 4)
    const kp = this.program('__disc', DISC_FS, VERT)
    gl.bindFramebuffer(gl.FRAMEBUFFER, B.fbo[1])
    gl.useProgram(kp.p)
    gl.bindTexture(gl.TEXTURE_2D, B.tex[0])
    gl.uniform1i(this.loc(kp, 'uSrc'), 0)
    gl.uniform2f(this.loc(kp, 'uSize'), w, h)
    gl.uniform1f(this.loc(kp, 'uR'), rSmall)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const gp = this.program('__gauss', GAUSS_FS, VERT)
    gl.useProgram(gp.p)
    gl.uniform1i(this.loc(gp, 'uSrc'), 0)
    gl.uniform2f(this.loc(gp, 'uSize'), w, h)
    const stepPx = Math.max(0.6, rSmall * 0.08)
    for (let dir = 0; dir < 2; dir++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, B.fbo[dir])
      gl.bindTexture(gl.TEXTURE_2D, B.tex[1 - dir])
      gl.uniform2f(this.loc(gp, 'uStep'), dir === 0 ? stepPx / w : 0, dir === 0 ? 0 : stepPx / h)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    return B.tex[1]
  }

  /** the strip area without timer queries (px), and the fence after the last strip (never more than one on the GPU) */
  private bakeArea = BAKE_NOTIMER_PX
  private bakeFence: WebGLSync | null = null
  private fenceT = 0
  /** per item and size: the last whole bake (shown while a newer one bakes) */
  private lastBake = new Map<string, Baked>()
  /** per layer and design: its last whole bake at any size (shown stretched while one at a new size is made) */
  private lastAny = new Map<string, Baked>()
  /** per canvas (GLFrame.owner) and layer slot (kind # place in the stack): the last whole bake drawn there. A layer
   *  whose design is being edited (the scene studio's sliders) keeps showing its last look until the new one is made */
  private lastSlot = new WeakMap<object, Map<string, Baked>>()
  /** the place in the stack of the item being drawn (see lastSlot) */
  private slotI = -1
  /** bakes being made (by key), worked on by the pump */
  private bakeJobs = new Map<string, BakeJob>()
  /** per bake key: when it was first asked for, and last (a size still changing waits for it to hold) */
  private bakeSeen = new Map<string, { t0: number; last: number }>()
  /** the strips' timer queries not read yet */
  private bakeQs: BakeQ[] = []
  /** timer results in a row that told nothing (see readBakeTimes) */
  private badTimes = 0
  private timerExt: any = undefined
  private lowTargets = new Map<string, { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number }>()
  private clear0: WebGLTexture | null = null
  /** SPLIT layers (Pass.split): two baked moments of each, by layer, data and size */
  private splits = new Map<string, SplitState>()
  /** float render targets (EXT_color_buffer_float) and enough of them at once: without them a split layer is drawn whole */
  private splitOK: boolean | undefined
  /** drawing a RUNS picture: there a split layer is drawn whole (no music, a moment of its own) */
  private inKey = false
  /** each split layer's size and when it last changed: a window being dragged draws it whole until it settles */
  private splitSize = new Map<string, { w: number; h: number; t: number }>()

  constructor(o: EngineOpts = {}) {
    this.dedicated = !!o.canvas
    this.canvas = o.canvas ?? document.createElement('canvas')
    if (!o.canvas) { this.canvas.width = 2; this.canvas.height = 2 }
    const gl = this.canvas.getContext('webgl2', {
      alpha: !o.opaque, premultipliedAlpha: true, antialias: false,
      // the shared canvas is copied out after the frame, so it must keep its pixels
      preserveDrawingBuffer: !this.dedicated, powerPreference: 'high-performance', depth: false, stencil: false,
    })
    if (!gl) throw new Error('webgl2 unavailable')
    this.gl = gl
    this.canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true })
    this.parallel = gl.getExtension('KHR_parallel_shader_compile')
    // the full-screen triangle
    const buf = gl.createBuffer()!
    this.vao = gl.createVertexArray()!
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    // the sprite quad + its instance buffer
    this.sVao = gl.createVertexArray()!
    gl.bindVertexArray(this.sVao)
    const q = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, q)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.sBuf = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sBuf)
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(1 + i)
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, SPRITE_FLOATS * 4, i * 16)
      gl.vertexAttribDivisor(1 + i, 1)
    }
    gl.bindVertexArray(null)
    this.fbo = [gl.createFramebuffer()!, gl.createFramebuffer()!]
    this.tex = [gl.createTexture()!, gl.createTexture()!]
    this.imgTex = gl.createTexture()!
    this.white = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.white)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]))
  }

  /*
   * NEVER MORE THAN TWO COMPILES AT ONCE ("the site loads on my Mac but not on
   * Windows"). On Windows the browser translates and compiles a shader (WebGL
   * -> HLSL -> D3D) in its GPU process, on the thread that also creates every
   * other WebGL context and draws the page. The boot warm-up used to start all
   * 66 scene programs together: her sphere's context then waited 2.0 s to be
   * created and 0.9 s more to link, and the first paint came at 4.3 s on an
   * RTX 3060 (a laptop iGPU is several times slower). Metal on the Mac
   * compiles the same set in a fraction of that, which is why the site loaded
   * there. Now a program only starts while fewer than two are in flight
   * (KHR_parallel_shader_compile says when one is done; the warm-up queue may
   * use only one of the two, so what is on screen always gets a slot). A frame
   * that needs a program that cannot start yet is skipped exactly like one
   * still compiling, so the work drains a little at a time and nothing waits
   * behind a pile of it.
   */
  private inFlight = new Set<Prog>()

  /** compile + link without waiting (the driver can finish it in the background); null = no free slot yet */
  private build(key: string, vs: string, fs: string, force = false, cap = 2): Prog | null {
    let pr = this.progs.get(key)
    if (pr) return pr
    const gl = this.gl
    if (this.parallel) {
      for (const q of this.inFlight) if (q.done || gl.getProgramParameter(q.p, this.parallel.COMPLETION_STATUS_KHR)) this.inFlight.delete(q)
      if (!force && this.inFlight.size >= cap) return null
    }
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s }
    const p = gl.createProgram()!
    const v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs)
    gl.attachShader(p, v); gl.attachShader(p, f)
    gl.bindAttribLocation(p, 0, 'aPos')
    gl.linkProgram(p)
    pr = { p, u: new Map(), done: false, sh: [v, f], c: new Map() }
    this.progs.set(key, pr)
    if (this.parallel) this.inFlight.add(pr)
    return pr
  }

  private ready(key: string, pr: Prog): Prog {
    if (pr.done) return pr
    const gl = this.gl
    this.inFlight.delete(pr)
    if (!gl.getProgramParameter(pr.p, gl.LINK_STATUS)) {
      const [v, f] = pr.sh
      const log = gl.getShaderInfoLog(f) || gl.getShaderInfoLog(v) || gl.getProgramInfoLog(pr.p)
      this.progs.delete(key)
      throw new Error('shader ' + key + ': ' + log)
    }
    pr.done = true
    return pr
  }

  private program(key: string, frag: string, vs = VERT): Prog {
    return this.ready(key, this.build(key, vs, frag, true)!)
  }

  /** has this program finished linking? Asks the driver without waiting when it can (KHR_parallel_shader_compile) */
  private linked(key: string, pr: Prog | null): boolean {
    if (!pr) return false
    if (pr.done) return true
    if (this.parallel && !this.gl.getProgramParameter(pr.p, this.parallel.COMPLETION_STATUS_KHR)) return false
    this.ready(key, pr)
    return true
  }

  /*
   * NEVER WAIT FOR A COMPILE ("the app is slow when I open the Market, the
   * Inventory, Settings"). A pass used to be linked on the frame that first
   * drew it, and asking for LINK_STATUS makes the page wait until the GPU
   * driver has finished: profiled, opening the Market spent 792 ms and the
   * Inventory 496 ms of main thread inside getProgramParameter. Every program
   * a frame needs is now started, and while any is still compiling the frame
   * is skipped (the canvas keeps what it had); the picture appears a few
   * frames later and the page never stops.
   */
  private compiling(items: Item[]): boolean {
    let busy = false
    const need = (key: string, frag: string, vs = VERT) => { if (!this.linked(key, this.build(key, vs, frag))) busy = true }
    need('__copy', COPY_OUT)
    for (const it of items) {
      const ps = it.pass
      // a baked layer's own (big) shader compiles in the background and never
      // holds the frame: the rest of the scene draws, the layer appears when ready
      if (ps.bake) { need('__baked', BAKED_FS); this.build(it.key, VERT, passFrag(ps.src!)); continue }
      if (ps.lowres) need('__baked', BAKED_FS)
      if (ps.blurPrev) { need('__down', DOWN_FS); need('__disc', DISC_FS); need('__gauss', GAUSS_FS) }
      if (ps.draw) need('__sprite', SPRITE_FS, SPRITE_VS)
      else if (ps.paint2d) need('__image', IMAGE_FS)
      else if (ps.lowres && ps.readsPrev && ps.src) need(it.key + '#low', passFragOwn(ps.src))
      else if (ps.src) need(it.key, passFrag(ps.src))
    }
    return busy
  }

  /*
   * A STILL canvas (a Market tile, the Inventory grid, the studio's layer
   * picker) asked while its passes were compiling and got nothing: it would stay
   * blank, since nothing animates it. Ask every still canvas to paint again a
   * moment later ('cz:asset', cosmetics/anim.ts); one that is still waiting asks
   * again, and it stops by itself once every program has linked.
   */
  private recheckT = 0
  private recheck() {
    if (this.recheckT || typeof window === 'undefined') return
    this.recheckT = window.setTimeout(() => { this.recheckT = 0; window.dispatchEvent(new Event('cz:asset')) }, 90)
  }

  /**
   * Queue these passes to compile ahead of the first frame that needs them. They start one at a
   * time between frames (see NEVER MORE THAN TWO COMPILES AT ONCE); without
   * KHR_parallel_shader_compile nothing is warmed, since every check would wait for the driver.
   */
  prewarm(passes: Record<string, Pass>, kinds?: Iterable<string>) {
    if (!this.parallel) return
    const list = kinds ? [...kinds] : Object.keys(passes)
    for (const k of list) {
      const ps = passes[k]
      if (ps?.src && !brokenKinds.has(k) && !this.progs.has(k)) this.warmQ.push([k, VERT, passFrag(ps.src)])
    }
    this.warmQ.push(['__sprite', SPRITE_VS, SPRITE_FS], ['__image', VERT, IMAGE_FS], ['__copy', VERT, COPY_OUT], ['__baked', VERT, BAKED_FS],
      ['__xfade', VERT, XFADE_FS], ['__xover', VERT, XOVER_FS], ['__keycopy', VERT, KEYCOPY_FS])
    this.pumpWarm()
  }

  private warmQ: [string, string, string][] = []
  private warmT = 0
  private pumpWarm() {
    if (this.warmT || typeof window === 'undefined') return
    this.warmT = window.setTimeout(() => {
      this.warmT = 0
      if (this.lost) { this.warmQ.length = 0; return }
      while (this.warmQ.length) {
        const [k, vs, fs] = this.warmQ[0]
        if (!this.progs.has(k) && !this.build(k, vs, fs, false, 1)) break
        this.warmQ.shift()
      }
      if (this.warmQ.length) this.pumpWarm()
    }, 80)
  }

  private loc(pr: Prog, name: string) {
    let l = pr.u.get(name)
    if (l === undefined) { l = this.gl.getUniformLocation(pr.p, name); pr.u.set(name, l) }
    return l
  }

  private ensure(pw: number, ph: number) {
    const gl = this.gl
    if (this.dedicated) {
      if (this.canvas.width !== pw || this.canvas.height !== ph) { this.canvas.width = pw; this.canvas.height = ph }
      this.cw = pw; this.ch = ph
    } else if (pw > this.cw || ph > this.ch) {
      // grow (never shrink): reallocating a canvas every frame is the slow path
      this.cw = Math.max(this.cw, Math.ceil(pw / 64) * 64); this.ch = Math.max(this.ch, Math.ceil(ph / 64) * 64)
      this.canvas.width = this.cw; this.canvas.height = this.ch
    }
    if (pw > this.tw || ph > this.th) {
      this.tw = Math.max(this.tw, Math.ceil(pw / 64) * 64); this.th = Math.max(this.th, Math.ceil(ph / 64) * 64)
      for (let i = 0; i < 3; i++) {
        const t = i < 2 ? this.tex[i] : this.imgTex
        gl.bindTexture(gl.TEXTURE_2D, t)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.tw, this.th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        if (i < 2) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[i])
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0)
        }
      }
    }
  }

  /**
   * A texture made once from a canvas (a particle sprite, a rune, a
   * butterfly), mipmapped so it stays clean however small it is drawn: a
   * 64 px sprite squeezed to 3 px used to pick near-random texels every
   * frame, which was the shimmer on every small particle.
   */
  texture(key: string, make: () => TexImageSource): WebGLTexture {
    let t = this.texs.get(key)
    if (t) return t
    const gl = this.gl
    t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, make())
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.texs.set(key, t)
    return t
  }

  private dataTexs = new WeakMap<Float32Array, WebGLTexture>()
  /** a pass's numbers as a float texture (see Pass.data) */
  private dataTex(d: Float32Array): WebGLTexture {
    let t = this.dataTexs.get(d)
    if (t) return t
    const gl = this.gl
    t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    const w = 256, h = Math.max(1, Math.ceil(Math.ceil(d.length / 4) / w))
    const buf = new Float32Array(w * h * 4)
    buf.set(d.subarray(0, Math.min(d.length, buf.length)))
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, buf)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.dataTexs.set(d, t)
    return t
  }
  private bindData(pr: Prog, ps: Pass, l: any, f: GLFrame) {
    if (!ps.data) return
    const d = ps.data(l, f)
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE4)
    gl.bindTexture(gl.TEXTURE_2D, d ? this.dataTex(d) : this.white)
    gl.uniform1i(this.loc(pr, 'uData'), 4)
    gl.activeTexture(gl.TEXTURE0)
  }

  /** a photograph's texture in this context: uploaded on first use, mipmapped (tiles sample it far smaller) */
  private photoTex(img: TexImageSource): WebGLTexture {
    let t = this.photoTexs.get(img as object)
    if (t) return t
    const gl = this.gl
    t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.photoTexs.set(img as object, t)
    return t
  }

  /**
   * Draw `count` instances (SPRITE_FLOATS each, see above) onto the picture
   * so far. Only valid inside a sprite pass (the render target is bound).
   */
  sprites(tex: WebGLTexture | null, data: Float32Array, count: number, atlas: [number, number] = [1, 1]) {
    if (count <= 0) return
    const gl = this.gl
    const pr = this.program('__sprite', SPRITE_FS, SPRITE_VS)
    gl.useProgram(pr.p)
    this.put(pr, 'uRes', Math.fround(this.pw), Math.fround(this.ph))
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, tex ?? this.white)
    gl.uniform1i(this.loc(pr, 'uTex'), 0)
    gl.uniform2f(this.loc(pr, 'uAtlas'), atlas[0], atlas[1])
    gl.bindVertexArray(this.sVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sBuf)
    const n = count * SPRITE_FLOATS
    if (n > this.sCap) { this.sCap = Math.max(n, this.sCap * 2, 4096); gl.bufferData(gl.ARRAY_BUFFER, this.sCap * 4, gl.DYNAMIC_DRAW) }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
    gl.bindVertexArray(this.vao)
  }

  /**
   * Render the items into a (w x h css px) box and return where the picture
   * is: the source rectangle in this engine's canvas (shared), or the whole
   * canvas (dedicated, already on screen). `base` starts the composite from
   * an existing picture instead of transparent.
   */
  render(items: Item[], f: GLFrame, base?: CanvasImageSource | null): [number, number, number, number] | null {
    if (this.compiling(items)) { this.recheck(); return null }
    const gl = this.gl
    const pw = Math.max(1, Math.round(f.w * f.dpr)), ph = Math.max(1, Math.round(f.h * f.dpr))
    this.pw = pw; this.ph = ph
    this.ensure(pw, ph)
    gl.disable(gl.BLEND)
    gl.bindVertexArray(this.vao)
    /* NO COPY OUT WHEN THE LAST STEP CAN DRAW ON THE CANVAS ITSELF. A dedicated
       engine's canvas is exactly the picture's size, so a scene of nothing but
       sprites (Home's particles) is drawn straight onto it, and a last
       full-screen pass (the grade) writes it directly (below): one full-window
       copy less a frame. */
    const last = items.length - 1
    if (this.dedicated && !base && last >= 0 && items.every(it => !!it.pass.draw && !it.box)) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, pw, ph)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      for (const it of items) this.drawItem(it, f, -1, pw, ph)
      return [0, this.ch - ph, pw, ph]
    }
    // the slow layers' pictures first (drawing one uses the ping-pong): see RUNS
    const plan = f.cache && this.dedicated && !base ? this.planRuns(items, f, pw, ph) : null
    let cur = 0
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[cur])
    gl.viewport(0, 0, pw, ph)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (base) {
      gl.bindTexture(gl.TEXTURE_2D, this.tex[cur])
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
      try { gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, base as TexImageSource) } catch { /* size mismatch: start clear */ }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    }
    let inRun = false
    if (plan) for (const r of plan.values()) if (last >= r.start && last < r.end) inRun = true
    const direct = this.dedicated && !base && last >= 0 && !inRun && plainPass(items[last])
    for (let i = 0; i < items.length; i++) {
      const run = plan?.get(i)
      if (run) { cur = this.drawRun(run, f.t, cur, pw, ph); i = run.end - 1; continue }
      this.slotI = i
      cur = this.drawItem(items[i], f, cur, pw, ph, direct && i === last)
    }
    if (direct) return [0, this.ch - ph, pw, ph]
    // out: to the canvas (shared: the visible picture's top-left is at canvas y = ch - ph)
    const cp = this.program('__copy', COPY_OUT)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, pw, ph)
    gl.useProgram(cp.p)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.tex[cur])
    gl.uniform1i(this.loc(cp, 'uPrev'), 0)
    gl.uniform2fv(this.loc(cp, 'uUvScale'), [pw / this.tw, ph / this.th])
    this.put(cp, 'uRes', Math.fround(pw), Math.fround(ph))
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return [0, this.ch - ph, pw, ph]
  }

  /**
   * one item onto the picture so far (in tex[cur]); returns where the picture is now.
   * `toCanvas`: a plain pass writes the canvas itself (the dedicated engine's last step);
   * cur -1: a sprite pass draws on whatever is bound (the canvas, for a sprites-only scene).
   */
  private drawItem(it: Item, f: GLFrame, cur: number, pw: number, ph: number, toCanvas = false): number {
    const gl = this.gl
    const res = [pw, ph]
    const uv = [pw / this.tw, ph / this.th]
    const ps = it.pass
    const bh = it.box ? Math.max(1, Math.round(it.box.h * f.dpr)) : ph
    const fb = it.box ? { ...f, h: it.box.h } : f
    if (ps.draw) {
      // a sprite pass: straight onto the current picture, blended
      if (cur >= 0) gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[cur])
      gl.viewport(0, 0, pw, ph)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      ps.draw(this, it.l, fb, it.alpha)
      gl.disable(gl.BLEND)
      gl.bindVertexArray(this.vao)
      return cur
    }
    if (ps.lowres && !ps.bake) {
      const lt = ps.split && !ps.readsPrev && this.splitReady(it, pw, bh)
        ? this.splitStep(it, fb, pw, bh, ps.lowres)
        : this.lowresStep(it, fb, pw, bh, ps.lowres, ps.readsPrev ? this.tex[cur] : null)
      if (!lt) return cur
      const bp = this.program('__baked', BAKED_FS)
      const nxt = 1 - cur
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[nxt])
      gl.viewport(0, 0, pw, ph)
      gl.useProgram(bp.p)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.tex[cur])
      gl.uniform1i(this.loc(bp, 'uPrev'), 0)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, lt)
      gl.uniform1i(this.loc(bp, 'uBaked'), 1)
      gl.activeTexture(gl.TEXTURE0)
      gl.uniform2fv(this.loc(bp, 'uUvScale'), uv)
      this.common(bp, fb, it.box ? [pw, bh] : res, it.alpha, it.blend)
      gl.uniform2f(this.loc(bp, 'uOff'), 0, bh - ph)
      gl.uniform2f(this.loc(bp, 'uTexSz'), this.tw, this.th)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      return nxt
    }
    if (ps.bake) {
      // (a shared engine's frame without an owner is no one canvas: no slot)
      const who = fb.owner ?? (this.dedicated ? this : null)
      const sk = it.key + '#' + this.slotI
      const inSlot = who ? this.lastSlot.get(who)?.get(sk) : undefined
      const slotWas = inSlot && !inSlot.dead ? inSlot : undefined
      let bk = this.bakeStep(it, fb, pw, bh, slotWas)
      if (!bk) {
        // still being made: the last whole one at this size (a live sky's moment before), else at another size
        // (stretched), else what this place in the stack last showed (a design being edited)
        const sc = ps.lowres && ps.lowres < 1 ? ps.lowres : 1
        bk = this.lastBake.get(it.key + '|' + Math.max(1, Math.round(pw * sc)) + 'x' + Math.max(1, Math.round(bh * sc)) + '|' + this.json(it.l))
          ?? this.lastAny.get(it.key + '|' + this.json(it.l)) ?? slotWas ?? null
      }
      if (!bk) return cur                     // the first bake of this layer: it shows once it is whole
      if (who) { let m = this.lastSlot.get(who); if (!m) this.lastSlot.set(who, m = new Map()); m.set(sk, bk) }
      // a new bake that replaced one on show fades in over it (a live sky moves on without a jump, a new size settles)
      if (bk.prev?.dead) bk.prev = undefined
      const fade = bk.prev && bk.doneAt ? Math.min(1, (performance.now() - bk.doneAt) / (bk.fadeMs ?? 1800)) : 1
      if (fade >= 1 && bk.prev) bk.prev = undefined
      const layersTo: [WebGLTexture, number][] = bk.prev && fade < 1 ? [[bk.prev.tex, it.alpha], [bk.tex, it.alpha * fade]] : [[bk.tex, it.alpha]]
      if (fade < 1) this.recheck()
      const bp = this.program('__baked', BAKED_FS)
      for (const [tx, al] of layersTo) {
        const nxt = 1 - cur
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[nxt])
        gl.viewport(0, 0, pw, ph)
        gl.useProgram(bp.p)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, this.tex[cur])
        gl.uniform1i(this.loc(bp, 'uPrev'), 0)
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, tx)
        gl.uniform1i(this.loc(bp, 'uBaked'), 1)
        gl.activeTexture(gl.TEXTURE0)
        gl.uniform2fv(this.loc(bp, 'uUvScale'), uv)
        this.common(bp, fb, it.box ? [pw, bh] : res, al, it.blend)
        gl.uniform2f(this.loc(bp, 'uOff'), 0, bh - ph)
        gl.uniform2f(this.loc(bp, 'uTexSz'), this.tw, this.th)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        cur = nxt
      }
      return cur
    }
    // a pass that sees the picture blurred: make that first (it draws into its own targets)
    const blurTex = ps.blurPrev ? this.blurOf(this.tex[cur], pw, ph, ps.blurPrev(it.l) * f.dpr) : null
    let pr: Prog
    if (ps.paint2d) {
      // a 2D layer: painted on the scratch canvas, uploaded, composited in place
      this.paintScratch(ps, it.l, fb, pw, ph)
      pr = this.program('__image', IMAGE_FS)
    } else pr = this.program(it.key, passFrag(ps.src!))
    const nxt = 1 - cur
    gl.bindFramebuffer(gl.FRAMEBUFFER, toCanvas ? null : this.fbo[nxt])
    gl.viewport(0, 0, pw, ph)
    gl.useProgram(pr.p)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.tex[cur])
    gl.uniform1i(this.loc(pr, 'uPrev'), 0)
    if (ps.paint2d) {
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, this.imgTex)
      gl.uniform1i(this.loc(pr, 'uImg'), 1)
      gl.activeTexture(gl.TEXTURE0)
    }
    if (ps.images) {
      const im = ps.images(it.l, fb)
      for (let k = 0; k < 2; k++) {
        const src = im[k] ?? null
        gl.activeTexture(k ? gl.TEXTURE3 : gl.TEXTURE2)
        gl.bindTexture(gl.TEXTURE_2D, src ? this.photoTex(src) : this.white)
        gl.uniform1i(this.loc(pr, k ? 'uPhoto2' : 'uPhoto'), k ? 3 : 2)
      }
      gl.activeTexture(gl.TEXTURE0)
    }
    this.bindData(pr, ps, it.l, fb)
    if (blurTex) {
      gl.activeTexture(gl.TEXTURE5)
      gl.bindTexture(gl.TEXTURE_2D, blurTex)
      gl.uniform1i(this.loc(pr, 'uBlur'), 5)
      gl.activeTexture(gl.TEXTURE0)
    }
    gl.uniform2fv(this.loc(pr, 'uUvScale'), uv)
    this.common(pr, fb, it.box ? [pw, bh] : res, it.alpha, it.blend)
    gl.uniform2f(this.loc(pr, 'uOff'), 0, bh - ph)
    gl.uniform2f(this.loc(pr, 'uTexSz'), this.tw, this.th)
    if (ps.uniforms) { const un = ps.uniforms(it.l, fb); for (const k in un) this.set(pr, k, un[k]) }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return nxt
  }

  /* ═══ RUNS: THE SLOW LAYERS ARE DRAWN A FEW TIMES A SECOND ═══════════════
     ("it eats a lot BECAUSE OF THE BACKGROUND WITH MOUNTAINS AND RAIN")

     Home's background drew every layer of its scene for every frame: the
     Northern Lights is a ray-marched aurora (45 steps x 6 ribbons a pixel), a
     star field (27 candidate stars a pixel), water, mountains, two banks of
     mist, snow, a bloom and a grade -- measured on a MacBook Pro (M5 Pro), 20%
     of its GPU at 30 frames a second, for a sky that hardly moves.

     Most of it does hardly move. A layer that says how long a picture of it
     stands in for it (Pass.tempo) is drawn only at the ticks of that interval,
     and every frame shows the blend of the two pictures around now. Measured
     against the true middle frame over the whole picture: the aurora blended
     0.5 s apart is off by at most 3 levels of 255 anywhere, the star field and
     the mist 1 s apart by 2 to 4 -- below what an eye can tell from the frame
     it replaces, while the frame itself is one blend instead of the layers.
     Anything that moves faster stays live: the water (it carries the sky's
     reflection through moving ripples), the particles, the bloom, the grain.

     A RUN is consecutive layers drawn together into one picture:
       - the first run starts from nothing, so anything in it may be anywhere
         (the stars may sit under an additive aurora, the lake could read them);
       - a later run must only lay paint OVER what is under it (normal
         blending, never reading the picture so far): then the run's picture,
         laid over the live layers beneath, equals the layers drawn one by one
         (premultiplied "over" is associative).
     Never cached: a frame with music (every layer answers it), a layer in a
     brief fast moment (a shooting star: Pass.busy), a bake not yet whole.
     The two pictures are computed ahead (no music: the scene is a function of
     time), so nothing lags; a run that drops back to live (a shooting star)
     changes nothing on screen but the cost. */
  private runs = new Map<string, Run>()
  /** the picture's size and when it last changed (a window being resized draws live) */
  private sizeAt = { w: 0, h: 0, t: 0 }
  private jsonCache = new WeakMap<object, string>()
  private json(l: any): string {
    if (!l || typeof l !== 'object') return JSON.stringify(l)
    let s = this.jsonCache.get(l)
    if (s === undefined) { s = JSON.stringify(l); this.jsonCache.set(l, s) }
    return s
  }

  private cacheable(it: Item, f: GLFrame): boolean {
    const ps = it.pass
    if (!tempoOf(it) || it.box || ps.draw || ps.paint2d || ps.blurPrev) return false
    if (ps.bake) {
      // only a WHOLE bake (not one still being drawn in strips, nor one fading in over the last)
      const sc = ps.lowres && ps.lowres < 1 ? ps.lowres : 1
      const base = it.key + '|' + Math.max(1, Math.round(this.pw * sc)) + 'x' + Math.max(1, Math.round(this.ph * sc)) + '|' + this.json(it.l)
      const bk = this.baked.get(base + (ps.bakeKey ? '|' + ps.bakeKey(it.l, f) : ''))
      if (!bk || bk.rows < bk.h || bk.prev) return false
    }
    return true
  }

  /** which items are drawn as runs this frame (by first index); draws the runs' pictures that are due */
  private planRuns(items: Item[], f: GLFrame, pw: number, ph: number): Map<number, RunAt> | null {
    const now = performance.now()
    // a size still changing (a window being dragged) would draw two new pictures a frame: live until it settles
    if (pw !== this.sizeAt.w || ph !== this.sizeAt.h) this.sizeAt = { w: pw, h: ph, t: now }
    if (now - this.sizeAt.t < 400) return null
    const ok = items.map(it => this.cacheable(it, f))
    const out = new Map<number, RunAt>()
    let i = 0
    while (i < items.length) {
      if (!ok[i] || (i > 0 && !overOnly(items[i]))) { i++; continue }
      let j = i + 1
      while (j < items.length && ok[j] && (i === 0 || overOnly(items[j]))) j++
      let dt = Infinity
      for (let k = i; k < j; k++) dt = Math.min(dt, tempoOf(items[k]))
      // a layer in a fast moment anywhere between the two pictures is drawn live, and the run ends before it
      const n = Math.floor(f.t / dt)
      let fast = -1
      for (let k = i; k < j && fast < 0; k++) { const b = items[k].pass.busy; if (b && b(items[k].l, n * dt - 0.15, (n + 1) * dt + 0.15)) fast = k }
      if (fast >= 0) { ok[fast] = false; continue }
      let heavy = false
      for (let k = i; k < j; k++) if (items[k].pass.heavy) heavy = true
      if (j - i < 2 && !heavy) { i = j; continue }   // one light layer: its own pass is as cheap as a blend
      const key = i + '|' + items.slice(i, j).map(it => it.key + ':' + it.alpha + ':' + it.blend + ':' + this.json(it.l)).join('/') + '|' + pw + 'x' + ph + '|' + this.tw + 'x' + this.th + '|' + dt
      let run = this.runs.get(key)
      if (!run) { run = { dt, a: null, b: null, used: now }; this.runs.set(key, run) }
      run.used = now
      if (!(run.a && run.a.n === n && run.b && run.b.n === n + 1)) {
        // one step on: the next picture is now the current one
        if (run.b && run.b.n === n) { const was = run.a; run.a = run.b; run.b = was }
        if (!run.a || run.a.n !== n) { run.a = run.a ?? this.keyTex(); this.drawKey(items, i, j, f, n * dt, pw, ph, run.a); run.a.n = n }
        if (!run.b || run.b.n !== n + 1) { run.b = run.b ?? this.keyTex(); this.drawKey(items, i, j, f, (n + 1) * dt, pw, ph, run.b); run.b.n = n + 1 }
      }
      out.set(i, { run, start: i, end: j })
      i = j
    }
    // pictures of runs no longer drawn (another size, another scene) are let go
    for (const [k, r] of this.runs) {
      if (now - r.used < 4000) continue
      for (const t of [r.a, r.b]) if (t) { this.gl.deleteTexture(t.tex); this.gl.deleteFramebuffer(t.fbo) }
      this.runs.delete(k)
    }
    return out.size ? out : null
  }

  private keyTex(): KeyTex {
    const gl = this.gl
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.tw, this.th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    return { tex, fbo, n: NaN }
  }

  /** a run's picture at time tk: its layers from nothing, through the ping-pong, kept in its own texture */
  private drawKey(items: Item[], i: number, j: number, f: GLFrame, tk: number, pw: number, ph: number, k: KeyTex) {
    const gl = this.gl
    const fk: GLFrame = { ...f, t: tk, flow: f.flow !== undefined ? tk + (f.flow - f.t) : undefined }
    let cur = 0
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[0])
    gl.viewport(0, 0, pw, ph)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    this.inKey = true
    try { for (let x = i; x < j; x++) { this.slotI = x; cur = this.drawItem(items[x], fk, cur, pw, ph) } } finally { this.inKey = false }
    const cp = this.program('__keycopy', KEYCOPY_FS)
    gl.bindFramebuffer(gl.FRAMEBUFFER, k.fbo)
    gl.viewport(0, 0, pw, ph)
    gl.useProgram(cp.p)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.tex[cur])
    gl.uniform1i(this.loc(cp, 'uSrc'), 0)
    gl.uniform2f(this.loc(cp, 'uTexSz'), this.tw, this.th)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** a run on the frame: the blend of its two pictures (the first run IS the picture so far; a later one goes over it) */
  private drawRun(r: RunAt, t: number, cur: number, pw: number, ph: number): number {
    const gl = this.gl
    const { run } = r
    const w = Math.max(0, Math.min(1, t / run.dt - run.a!.n))
    const first = r.start === 0
    const pr = first ? this.program('__xfade', XFADE_FS) : this.program('__xover', XOVER_FS)
    const nxt = first ? cur : 1 - cur
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[nxt])
    gl.viewport(0, 0, pw, ph)
    gl.useProgram(pr.p)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, run.a!.tex)
    gl.uniform1i(this.loc(pr, 'uA'), 1)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, run.b!.tex)
    gl.uniform1i(this.loc(pr, 'uB'), 2)
    gl.activeTexture(gl.TEXTURE0)
    if (!first) {
      gl.bindTexture(gl.TEXTURE_2D, this.tex[cur])
      gl.uniform1i(this.loc(pr, 'uPrev'), 0)
    }
    gl.uniform2f(this.loc(pr, 'uTexSz'), this.tw, this.th)
    gl.uniform1f(this.loc(pr, 'uW'), w)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return nxt
  }

  /** paint a 2D layer on the scratch canvas (bottom-left, so the flipped upload lands at texture row 0) and upload it */
  /**
   * render a soft layer at a fraction of the resolution into its own texture (every frame).
   * A layer that READS the picture (a bloom) gets the picture so far (`prev`, full size) to
   * read and writes only its own light, which is then added at full size.
   */
  private lowresStep(it: Item, f: GLFrame, pw: number, bh: number, scale: number, prev: WebGLTexture | null = null): WebGLTexture | null {
    const gl = this.gl
    const lw = Math.max(1, Math.round(pw * scale)), lh = Math.max(1, Math.round(bh * scale))
    const lt = this.lowTarget(it.key, lw, lh)
    if (!this.clear0) {
      this.clear0 = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, this.clear0)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]))
    }
    const pr = prev ? this.program(it.key + '#low', passFragOwn(it.pass.src!)) : this.program(it.key, passFrag(it.pass.src!))
    gl.bindFramebuffer(gl.FRAMEBUFFER, lt.fbo)
    gl.viewport(0, 0, lw, lh)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(pr.p)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, prev ?? this.clear0)
    gl.uniform1i(this.loc(pr, 'uPrev'), 0)
    gl.uniform2fv(this.loc(pr, 'uUvScale'), [1, 1])
    // css-px sizes stay css px: the device-pixel ratio shrinks with the target
    this.common(pr, { ...f, dpr: f.dpr * scale }, [lw, lh], 1, 0)
    gl.uniform2f(this.loc(pr, 'uOff'), 0, 0)
    // a layer reading the picture samples it through prevUV(fc) = fc * uRes / uTexSz: this
    // size makes that the full-size picture's own coordinates, whatever this target's size
    if (prev) gl.uniform2f(this.loc(pr, 'uTexSz'), this.tw * lw / pw, this.th * lh / bh)
    else gl.uniform2f(this.loc(pr, 'uTexSz'), 1, 1)
    this.bindData(pr, it.pass, it.l, f)
    if (it.pass.uniforms) { const un = it.pass.uniforms(it.l, f); for (const k in un) this.set(pr, k, un[k]) }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return lt.tex
  }

  /** a soft layer's own small target (Pass.lowres), kept per layer */
  private lowTarget(key: string, lw: number, lh: number) {
    const gl = this.gl
    let lt = this.lowTargets.get(key)
    if (!lt || lt.w !== lw || lt.h !== lh) {
      if (lt) { gl.deleteTexture(lt.tex); gl.deleteFramebuffer(lt.fbo) }
      const tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, lw, lh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      const fbo = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      lt = { tex, fbo, w: lw, h: lh }
      this.lowTargets.set(key, lt)
    }
    return lt
  }

  /* ═══ SPLIT: THE AURORA'S MARCH IS DRAWN A FEW TIMES A SECOND, ITS MUSIC EVERY FRAME ═══
     ("WITH VISUALISER, THE ATRI APP EATS LIKE 20%")

     With music playing nothing was ever cached (see RUNS: every layer answers
     the music), so the Theater's Northern Lights marched its aurora -- 45
     steps x 6 ribbons a pixel -- thirty times a second: measured on a MacBook
     Pro (M5 Pro), 25 October, ~3 ms of GPU a frame, three quarters of the whole
     show and the largest single cost in the app while the visualiser plays.

     But what the march gathers does not hear the music. The sky drifts on its
     own clock; the music only puts light on what is there: the bass, pads and a
     drop swell it, a drop flares its fringe, each kick sends a wave of light up
     the curtains. So the march is drawn with the music silent at the ticks of
     the layer's tempo on the stage's clock (blended 0.5 s apart the aurora is
     off by at most 3 levels of 255 anywhere, measured for RUNS), and it keeps
     what the music needs apart: its light under each of its four colours (a
     section's hue goes on afterwards), the fringe's light, and where on the
     curtains the light comes from (the first two moments of its height). Every
     frame then puts the music and the colours on the two ticks around now, in
     one small pass: the same swell, the same flare, the kick's band of light
     at the height it has climbed to. The march's two ticks are kept in float
     targets; a device without them draws the layer whole, as before. */
  private splitReady(it: Item, pw: number, bh: number): boolean {
    if (this.inKey) return false
    const gl = this.gl
    // a size still changing would bake two new ticks a frame: whole until it has held for 400 ms
    const lw = Math.max(1, Math.round(pw * it.pass.lowres!)), lh = Math.max(1, Math.round(bh * it.pass.lowres!))
    const now = performance.now()
    const sz = this.splitSize.get(it.key)
    if (!sz || sz.w !== lw || sz.h !== lh) { this.splitSize.set(it.key, { w: lw, h: lh, t: now }); return false }
    if (now - sz.t < 400) return false
    if (this.splitOK === undefined) this.splitOK = !!gl.getExtension('EXT_color_buffer_float')
    const sp = it.pass.split!
    if (!this.splitOK || gl.getParameter(gl.MAX_DRAW_BUFFERS) < sp.layers || gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) < sp.layers) return false
    const kb = it.key + '#bake', ka = it.key + '#apply'
    try {
      // compiled in the background: the layer is drawn whole until both halves have linked
      const b = this.linked(kb, this.build(kb, VERT, passBake(sp.bake, sp.layers)))
      const a = this.linked(ka, this.build(ka, VERT, passApply(sp.apply, sp.layers)))
      return a && b
    } catch (e) {
      console.warn('[scene] split layer: drawing it whole', e)
      this.splitOK = false
      return false
    }
  }

  private splitTick(lw: number, lh: number, layers: number): SplitTick | null {
    const gl = this.gl
    // one texture of `layers` layers (half floats: light, never subtracted), each layer a target of the march
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex)
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA16F, lw, lh, layers, 0, gl.RGBA, gl.HALF_FLOAT, null)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    const bufs: number[] = []
    for (let i = 0; i < layers; i++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, tex, 0, i); bufs.push(gl.COLOR_ATTACHMENT0 + i) }
    gl.drawBuffers(bufs)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fbo); gl.deleteTexture(tex)
      return null
    }
    return { tex, fbo, n: NaN, rows: 0 }
  }

  private freeTick(k: SplitTick | null) {
    if (!k) return
    this.gl.deleteFramebuffer(k.fbo); this.gl.deleteTexture(k.tex)
  }

  /** the march with the music silent at clock tk, rows [y0, y1) of a tick's targets */
  private splitBake(it: Item, f: GLFrame, tk: number, k: SplitTick, lw: number, lh: number, scale: number, y0 = 0, y1 = lh) {
    const gl = this.gl
    const fk: GLFrame = f.flow !== undefined ? { ...f, flow: tk, m: undefined } : { ...f, t: tk, m: undefined }
    const sp = it.pass.split!
    const pr = this.program(it.key + '#bake', passBake(sp.bake, sp.layers))
    gl.bindFramebuffer(gl.FRAMEBUFFER, k.fbo)
    gl.viewport(0, 0, lw, lh)
    gl.useProgram(pr.p)
    this.common(pr, { ...fk, dpr: fk.dpr * scale }, [lw, lh], 1, 0)
    gl.uniform2f(this.loc(pr, 'uOff'), 0, 0)
    this.bindData(pr, it.pass, it.l, fk)
    if (it.pass.uniforms) { const un = it.pass.uniforms(it.l, fk); for (const n in un) this.set(pr, n, un[n]) }
    const band = y0 > 0 || y1 < lh
    if (band) { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, y0, lw, y1 - y0) }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (band) gl.disable(gl.SCISSOR_TEST)
    k.rows = y1
  }

  /** a split layer's frame (Pass.split) into its small target: the two ticks around now, with the music */
  private splitStep(it: Item, f: GLFrame, pw: number, bh: number, scale: number): WebGLTexture | null {
    const gl = this.gl
    const lw = Math.max(1, Math.round(pw * scale)), lh = Math.max(1, Math.round(bh * scale))
    const now = performance.now()
    // the stage's own clock (it runs faster with the music's energy, never backward)
    const clock = f.flow ?? f.t
    const dt = tempoOf(it) || 0.5
    const n = Math.floor(clock / dt)
    const key = it.key + '|' + this.json(it.l) + '|' + lw + 'x' + lh + '|' + dt
    let st = this.splits.get(key)
    if (!st) { st = { ticks: [], used: now }; this.splits.set(key, st) }
    st.used = now
    /* THREE TICKS: the two around now (whole), and the one after them, drawn a
       band at a time (SPLIT_BANDS frames) while those two are on show. One whole
       march in a single frame was a ~3 ms burst every third of a second, and
       the GPU answered each burst by jumping to its top clock (measured: 5% of
       the time at its highest state); a sixth of one, every frame, it does not. */
    const layers = it.pass.split!.layers
    const ticks = st.ticks
    const has = (k: number, whole: boolean) => ticks.find(t => t.n === k && (!whole || t.rows >= lh))
    const spare = (keep: (SplitTick | undefined)[]) => {
      let t = ticks.find(x => !keep.includes(x) && (x.n < n || x.n > n + 2))
      if (!t && ticks.length < 3) { const made = this.splitTick(lw, lh, layers); if (made) { ticks.push(made); t = made } }
      return t ?? null
    }
    let A = has(n, true), B = has(n + 1, true), C = has(n + 2, false)
    const fail = () => {
      // float targets refused after all: draw this layer whole from now on
      for (const t of ticks) this.freeTick(t)
      this.splits.delete(key)
      this.splitOK = false
      return this.lowresStep(it, f, pw, bh, scale)
    }
    // the two around now must be whole (the start, or a jump of the clock): finish or draw them in this frame
    if (!A) { const t = has(n, false) ?? spare([B, C]); if (!t) return fail(); this.splitBake(it, f, n * dt, t, lw, lh, scale, t.n === n ? t.rows : 0); t.n = n; A = t }
    if (!B) { const t = has(n + 1, false) ?? spare([A, C]); if (!t) return fail(); this.splitBake(it, f, (n + 1) * dt, t, lw, lh, scale, t.n === n + 1 ? t.rows : 0); t.n = n + 1; B = t }
    // the next one: a band a frame
    if (!C) { const t = spare([A, B]); if (t) { t.n = n + 2; t.rows = 0; C = t } }
    if (C && C.rows < lh) { const step = Math.ceil(lh / SPLIT_BANDS); this.splitBake(it, f, (n + 2) * dt, C, lw, lh, scale, C.rows, Math.min(lh, C.rows + step)) }
    const a = A, b = B
    const lt = this.lowTarget(it.key, lw, lh)
    const sp = it.pass.split!
    const pr = this.program(it.key + '#apply', passApply(sp.apply, sp.layers))
    gl.bindFramebuffer(gl.FRAMEBUFFER, lt.fbo)
    gl.viewport(0, 0, lw, lh)
    gl.useProgram(pr.p)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, a.tex)
    gl.uniform1i(this.loc(pr, 'uSA'), 1)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, b.tex)
    gl.uniform1i(this.loc(pr, 'uSB'), 2)
    gl.activeTexture(gl.TEXTURE0)
    gl.uniform1f(this.loc(pr, 'uW'), Math.max(0, Math.min(1, clock / dt - n)))
    this.common(pr, { ...f, dpr: f.dpr * scale }, [lw, lh], 1, 0)
    gl.uniform2f(this.loc(pr, 'uOff'), 0, 0)
    this.bindData(pr, it.pass, it.l, f)
    if (it.pass.uniforms) { const un = it.pass.uniforms(it.l, f); for (const k in un) this.set(pr, k, un[k]) }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    // ticks of layers no longer drawn (another size, another scene) are let go
    for (const [k, s2] of this.splits) {
      if (now - s2.used < 4000) continue
      for (const t of s2.ticks) this.freeTick(t)
      this.splits.delete(k)
    }
    return lt.tex
  }

  /**
   * A baked layer for this frame: whole, or null while it is being made (the pump draws it
   * between frames: see BAKES ARE MADE BETWEEN FRAMES). Asking keeps its making going.
   */
  private bakeStep(it: Item, f: GLFrame, pw0: number, bh0: number, slot?: Baked): Baked | null {
    const gl = this.gl
    // a soft still layer (a nebula) may bake at a fraction of the size (Pass.lowres)
    const sc = it.pass.lowres && it.pass.lowres < 1 ? it.pass.lowres : 1
    const pw = Math.max(1, Math.round(pw0 * sc)), bh = Math.max(1, Math.round(bh0 * sc))
    const lk = it.key + '|' + this.json(it.l)
    const base = it.key + '|' + pw + 'x' + bh + '|' + this.json(it.l)
    const key = base + (it.pass.bakeKey ? '|' + it.pass.bakeKey(it.l, f) : '')
    let bk = this.baked.get(key)
    const now = performance.now()
    if (bk && bk.rows >= bk.h) { bk.used = now; this.lastBake.set(base, bk); this.lastAny.set(lk, bk); return bk }
    if (!bk) {
      // already baked by an earlier engine (see KEPT): up in one upload, whole at once
      const kept = it.pass.bakeKey ? undefined : KEPT.get(key)
      const ready = !!kept && kept.w === pw && kept.h === bh
      if (!ready) {
        // A NEW SIZE WAITS UNTIL IT HOLDS: while the window or the sidebar is still moving, the
        // last whole bake of this layer is shown (stretched) and nothing is made for a size gone next frame
        let seen = this.bakeSeen.get(key)
        if (!seen || now - seen.last > 400) { seen = { t0: now, last: now }; this.bakeSeen.set(key, seen) } else seen.last = now
        if (this.bakeSeen.size > 64) for (const [k, s] of this.bakeSeen) if (now - s.last > 5000) this.bakeSeen.delete(k)
        if (now - seen.t0 < BAKE_SETTLE_MS && (this.lastBake.get(base) || this.lastAny.get(lk))) { this.recheck(); return null }
      }
      // keep a handful: an old size or an old design is dropped
      // keep what fits a budget of pixels (a grid of small tiles keeps them all; a few
      // full-screen layers and their older sizes are dropped oldest first), never what
      // is on show while another can go
      let total = pw * bh
      for (const v of this.baked.values()) total += v.px
      while (this.baked.size && (this.baked.size >= 96 || total > BAKE_BUDGET_PX)) {
        let oldK = '', oldT = Infinity, anyK = '', anyT = Infinity
        const onShow = new Set<Baked>()
        for (const m of [this.lastBake, this.lastAny]) for (const v of m.values()) { onShow.add(v); if (v.prev) onShow.add(v.prev) }
        for (const [k, v] of this.baked) {
          if (v.used < anyT) { anyT = v.used; anyK = k }
          if (v.used < oldT && !onShow.has(v)) { oldT = v.used; oldK = k }
        }
        const k = oldK || anyK
        const o = this.baked.get(k)
        if (!o) break
        gl.deleteTexture(o.tex); gl.deleteFramebuffer(o.fbo); this.baked.delete(k); this.bakeJobs.delete(k); o.dead = true
        for (const m of [this.lastBake, this.lastAny]) for (const [mk, mv] of m) if (mv === o) m.delete(mk)
        for (const m of [this.lastBake, this.lastAny]) for (const mv of m.values()) if (mv.prev === o) mv.prev = undefined
        total -= o.px
      }
      const tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pw, bh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      if (ready) {
        const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL), pre = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pw, bh, 0, gl.RGBA, gl.UNSIGNED_BYTE, kept!.px)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, pre)
        kept!.used = now
      }
      const fbo = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      if (ready) {
        bk = { tex, fbo, w: pw, h: bh, rows: bh, used: now, px: pw * bh }
        this.baked.set(key, bk)
        this.whole(bk, base, lk, now, slot)
        devBake({ e: 'kept', k: it.key, w: pw, h: bh })
        return bk
      }
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      bk = { tex, fbo, w: pw, h: bh, rows: 0, used: now, px: pw * bh }
      this.baked.set(key, bk)
      devBake({ e: 'start', k: it.key, w: pw, h: bh })
      // (the eviction above must never drop the bake still on show)
    }
    bk.used = now
    const job = this.bakeJobs.get(key)
    const blind = !this.lastBake.get(base) && !this.lastAny.get(lk) && !(slot && !slot.dead)
    if (job) { job.it = it; job.f = f; job.asked = now; job.slot = slot; job.blind = blind }
    else this.bakeJobs.set(key, { it, f, key, base, lk, pw, bh, sc, asked: now, slot, blind })
    wakeBakes(this)
    // a still canvas only paints when asked: it asks again (and so keeps the bake going) until it is whole
    this.recheck()
    return null
  }

  /** a bake just made whole: on show from now, fading in over what was on show for its layer */
  private whole(bk: Baked, base: string, lk: string, now: number, slot?: Baked) {
    bk.doneAt = now
    // over this layer's last of this design at this size (a live sky's moment before: slowly, it moves on), else at
    // another size (stretched), else what its place in the stack showed (an edit in the scene studio): quickly -- a
    // mountain moved by a slider and faded in slowly is two mountains for a second
    const same = this.lastBake.get(base), other = this.lastAny.get(lk)
    const was = same ?? other ?? (slot && !slot.dead ? slot : undefined)
    if (was && was !== bk) { bk.prev = was; bk.fadeMs = was === same ? 1800 : was === other ? BAKE_SWAP_FADE_MS : BAKE_EDIT_FADE_MS }
    this.lastBake.set(base, bk)
    this.lastAny.set(lk, bk)
  }

  private timer(): any {
    if (this.timerExt === undefined) this.timerExt = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') ?? null
    return this.timerExt
  }

  /** what the strips the GPU has finished took: the cost a pixel of their layer (sky rows and land rows differ) */
  private readBakeTimes() {
    const t = this.timer()
    if (!t || !this.bakeQs.length) return
    const gl = this.gl, now = performance.now()
    const disjoint = gl.getParameter(t.GPU_DISJOINT_EXT)
    while (this.bakeQs.length) {
      const b = this.bakeQs[0]
      const ready = gl.getQueryParameter(b.q, gl.QUERY_RESULT_AVAILABLE)
      if (!ready && now - b.t < 1000) break
      const ns = ready && !disjoint ? Number(gl.getQueryParameter(b.q, gl.QUERY_RESULT)) : 0
      if (ns > 0) {
        this.learnCost(b, ns)
        this.badTimes = 0
        devBake({ e: 'strip', k: b.ck.slice(0, b.ck.indexOf('|')), ns, px: b.w * (b.y1 - b.y0), y0: b.y0, y1: b.y1, h: b.h, at: b.t, plan: b.plan, cap: b.cap })
      } else this.badTimes++
      gl.deleteQuery(b.q)
      this.bakeQs.shift()
    }
    // a timer whose results never come, or come as nothing (0, or the GPU's clock disturbed every time), would leave
    // every band a probe of a few rows a frame: given up, the strips are sized as without one
    if (this.badTimes >= BAKE_BAD_TIMES) {
      for (const b of this.bakeQs) gl.deleteQuery(b.q)
      this.bakeQs = []
      this.timerExt = null
      devBake({ e: 'notimer' })
    }
  }

  /** what a strip took, learnt by the bands it covered: the bands measured before are moved most of the way to what
   *  the strip says, up or down alike (dearer at once and cheaper by degrees let every noisy strip ratchet the costs
   *  up: the Sakura Garden's mountains came to be planned 34% dearer than they were, every strip that much smaller);
   *  a band probed for the first time takes what the strip took beyond them */
  private learnCost(b: BakeQ, ns: number) {
    const t = bakeCostOf(b.ck, true)!, cost = t.c
    let pred = 0, unPx = 0
    forBands(b.y0, b.y1, b.h, (k, n) => { if (cost[k] > 0) pred += cost[k] * n * b.w; else unPx += n * b.w })
    if (unPx) {
      const per = Math.max(ns - pred, ns * 0.25) / unPx
      forBands(b.y0, b.y1, b.h, k => { if (!(cost[k] > 0)) cost[k] = per })
    } else if (pred > 0) {
      const r = Math.min(5, Math.max(0.2, ns / pred)), by = 1 + 0.7 * (r - 1)
      forBands(b.y0, b.y1, b.h, k => { cost[k] *= by })
    }
    forBands(b.y0, b.y1, b.h, k => { t.now[k] = 1 })
  }

  /** a bake of a layer with nothing on show is being made (THE BAKE PUMP gives it a bigger share) */
  bakingBlind(): boolean {
    for (const j of this.bakeJobs.values()) if (j.blind) return true
    return false
  }

  /** the pump's turn (THE BAKE PUMP): once the GPU is done with the strips before, the next strip of each bake, the one
   *  asked for last first, as many as the budget fits; returns the GPU time they should take (ns) */
  bakeTurn(budget: number): number {
    const gl = this.gl
    if (this.lost || gl.isContextLost()) { this.bakeJobs.clear(); BAKING.delete(this); return 0 }
    const now = performance.now()
    this.readBakeTimes()
    if (this.bakeFence) {
      if (gl.getSyncParameter(this.bakeFence, gl.SYNC_STATUS) !== gl.SIGNALED) return 0
      gl.deleteSync(this.bakeFence)
      this.bakeFence = null
      if (!this.timer()) {
        // no timer: how long the GPU took to be seen done. A strip that held a frame back is too big
        // for its cost (it is seen done late however long it took: so it shrinks by how late)
        const took = now - this.fenceT
        this.bakeArea = took > 25 ? Math.max(0.005e6, this.bakeArea * Math.max(0.25, 12 / took)) : Math.min(BAKE_NOTIMER_MAX_PX, this.bakeArea * 1.25)
      }
    }
    // the bakes still asked for. One of the same layer asked for before another is a size the window has left behind
    // (a layer's first bake does not wait for its size to hold: there is nothing to show meanwhile): let go, as is any
    // nobody has asked for in a second. (Two canvases of one engine that want the layer at two sizes ask again at
    // every paint: one is made, then the other.)
    const jobs: BakeJob[] = []
    const newest = new Map<string, number>()
    for (const j of this.bakeJobs.values()) newest.set(j.lk, Math.max(newest.get(j.lk) ?? 0, j.asked))
    for (const [k, j] of this.bakeJobs) {
      const bk = this.baked.get(k)
      if (!bk || bk.rows >= bk.h || now - j.asked > 1000 || j.asked < newest.get(j.lk)!) { this.bakeJobs.delete(k); continue }
      jobs.push(j)
    }
    if (!jobs.length) { BAKING.delete(this); return 0 }
    jobs.sort((a, b) => b.asked - a.asked)
    let used = 0, drew = false
    for (const j of jobs) {
      const p = this.bakeStrip(j, this.baked.get(j.key)!, budget - used, now)
      if (p < 0) continue
      drew = true
      used += p
      // (without timer queries, one strip a turn: its size is learnt by how long the GPU took to be seen done)
      if (!this.timer() || budget - used < 1e6) break
    }
    if (drew) {
      this.bakeFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      this.fenceT = now
      gl.flush()
    }
    return used
  }

  /** one strip of a bake: as many rows as their measured cost fits in the budget (and a few of a band not measured
   *  yet); returns the GPU time it should take (ns), or -1 when nothing is drawn (the budget too small, the shader not
   *  ready) */
  private bakeStrip(j: BakeJob, bk: Baked, budget: number, now: number): number {
    const gl = this.gl, it = j.it, f = j.f
    const pr = this.build(it.key, VERT, passFrag(it.pass.src!))
    if (!this.linked(it.key, pr)) return -1
    if (!this.clear0) {
      this.clear0 = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, this.clear0)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]))
    }
    const t = this.timer(), y0 = bk.rows
    const cap = j.blind ? BAKE_BLIND_FRAME_NS : BAKE_FRAME_NS
    let y1 = Math.min(bk.h, y0 + Math.max(1, Math.round(this.bakeArea / j.pw))), pred = cap
    if (t) {
      const c = bakeCostOf(j.lk, false)
      const band = (y: number) => Math.min(BAKE_BANDS - 1, Math.floor(y * BAKE_BANDS / j.bh))
      // too little of the frame's budget left for a strip worth drawing: the next frame
      if (budget < 1e6) return -1
      let left = Math.min(budget, cap), y = y0, dear = 0
      for (let k = 0; k < BAKE_BANDS; k++) dear = Math.max(dear, bandCost(c, k))
      pred = 0
      const top = Math.min(bk.h, y0 + Math.max(1, Math.floor(BAKE_MAX_STRIP_PX / j.pw)))
      while (y < top) {
        const k = band(y), end = Math.min(top, Math.ceil((k + 1) * j.bh / BAKE_BANDS))
        const per = bandCost(c, k)
        if (!(per > 0)) {
          // not measured yet: a few rows of it, to learn what it costs (the strip's last; only with time left for it)
          const n = Math.min(end - y, Math.max(1, Math.round(BAKE_PROBE_PX / j.pw))), guess = n * j.pw * (dear || BAKE_PROBE_NS_PX)
          if (y === y0 || left >= guess) { y += n; pred += guess }
          break
        }
        const n = Math.min(end - y, Math.floor(left / (per * j.pw)))
        if (n <= 0) break
        y += n; left -= n * per * j.pw; pred += n * per * j.pw
        if (y < end) break
      }
      // not a row fits: in what another bake left of the turn, the next turn (a forced row was a whole turn for a row);
      // in a whole turn's budget (a row dearer than all of it), one row
      if (y === y0 && left < cap) return -1
      y1 = Math.max(y0 + 1, y)
      pred = Math.min(pred, cap)
    }
    // (drawn between frames: nothing of the frame's state is assumed)
    gl.disable(gl.BLEND)
    gl.bindVertexArray(this.vao)
    gl.bindFramebuffer(gl.FRAMEBUFFER, bk.fbo)
    gl.viewport(0, 0, j.pw, j.bh)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, y0, j.pw, y1 - y0)
    gl.useProgram(pr.p)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.clear0)
    gl.uniform1i(this.loc(pr, 'uPrev'), 0)
    gl.uniform2fv(this.loc(pr, 'uUvScale'), [1, 1])
    // a still picture: no music, a fixed moment, drawn at full strength with no blend
    this.common(pr, { ...f, t: 0, beat: 0, energy: 0, m: undefined, dpr: f.dpr * j.sc }, [j.pw, j.bh], 1, 0)
    gl.uniform2f(this.loc(pr, 'uOff'), 0, 0)
    gl.uniform2f(this.loc(pr, 'uTexSz'), 1, 1)
    this.bindData(pr, it.pass, it.l, f)
    if (it.pass.uniforms) { const un = it.pass.uniforms(it.l, f); for (const k in un) this.set(pr, k, un[k]) }
    const q = t ? gl.createQuery() : null
    if (q) gl.beginQuery(t.TIME_ELAPSED_EXT, q)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (q) { gl.endQuery(t.TIME_ELAPSED_EXT); this.bakeQs.push({ q, ck: j.lk, t: now, y0, y1, w: j.pw, h: j.bh, plan: pred, cap: Math.min(budget, cap) }) }
    gl.disable(gl.SCISSOR_TEST)
    bk.rows = y1
    if (bk.rows >= bk.h) {
      if (!it.pass.bakeKey && !KEPT.has(j.key)) this.keepAfter(j.key, bk.fbo, j.pw, j.bh)
      this.whole(bk, j.base, j.lk, now, j.slot)
      this.bakeJobs.delete(j.key)
      if (t) saveBakeCosts()
      devBake({ e: 'whole', k: it.key, w: j.pw, h: j.bh })
      // the canvases that show it paint again now (a still one would wait for its next ask)
      if (typeof window !== 'undefined') window.setTimeout(() => window.dispatchEvent(new Event('cz:asset')), 0)
    }
    return pred
  }

  /** read a whole bake back for KEPT without waiting: into a pixel buffer, collected once its fence has passed */
  private keepAfter(key: string, fbo: WebGLFramebuffer, w: number, h: number) {
    const gl = this.gl
    if (w * h * 4 > KEPT_BUDGET_BYTES / 2) return
    const pbo = gl.createBuffer()
    if (!pbo) return
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo)
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ)
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
    let tries = 0
    const collect = () => {
      if (this.lost || gl.isContextLost()) return
      if (gl.getSyncParameter(sync!, gl.SYNC_STATUS) !== gl.SIGNALED && ++tries < 200) { window.setTimeout(collect, 40); return }
      gl.deleteSync(sync)
      try {
        const px = new Uint8Array(w * h * 4)
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo)
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px)
        keepBake(key, { w, h, px, used: performance.now() })
      } catch { /* a lost context: nothing is kept */ }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
      gl.deleteBuffer(pbo)
    }
    if (typeof window !== 'undefined') window.setTimeout(collect, 40)
  }

  private paintScratch(ps: Pass, l: any, f: GLFrame, pw: number, ph: number) {
    const gl = this.gl
    let sc = this.scratch
    // the scratch is exactly the textures' size, so one whole-canvas upload lines up
    if (!sc) { sc = this.scratch = document.createElement('canvas') }
    if (sc.width !== this.tw || sc.height !== this.th) { sc.width = this.tw; sc.height = this.th }
    const g = sc.getContext('2d')!
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'source-over'
    g.clearRect(0, sc.height - ph, pw, ph)
    g.setTransform(f.dpr, 0, 0, f.dpr, 0, sc.height - ph)
    g.save()
    g.beginPath(); g.rect(0, 0, f.w, f.h); g.clip()
    try { ps.paint2d!(g, l, f) } catch (e) { console.warn('[scene] 2D layer failed', e) }
    g.restore()
    g.setTransform(1, 0, 0, 1, 0, 0)
    gl.bindTexture(gl.TEXTURE_2D, this.imgTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, sc)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  }

  /* ONLY WHAT CHANGED IS SENT. Every pass used to send all ~26 shared values (the time, the music, the focus...)
     each frame whether its shader used them or not and whether they had changed or not: measured 2026-11-09, the
     Theater's back layer made ~10,700 WebGL calls a second (her sphere ~1,800), and every one is a command the GPU
     process decodes. A value whose location is gone (the shader does not use it) or that the program already holds
     is skipped; what is sent is exactly what the shader would have had. */
  private put(pr: Prog, name: string, a: number, b?: number, c?: number, d?: number) {
    const l = this.loc(pr, name)
    if (!l) return
    let v = pr.c.get(name)
    const n = d !== undefined ? 4 : c !== undefined ? 3 : b !== undefined ? 2 : 1
    if (v && v[0] === a && (n < 2 || v[1] === b) && (n < 3 || v[2] === c) && (n < 4 || v[3] === d)) return
    if (!v) { v = new Float32Array(4); pr.c.set(name, v) }
    // the stored value is the float the shader holds (a JS number compared against its own float32 would never match)
    v[0] = a; v[1] = b ?? 0; v[2] = c ?? 0; v[3] = d ?? 0
    const gl = this.gl
    if (n === 1) gl.uniform1f(l, v[0])
    else if (n === 2) gl.uniform2f(l, v[0], v[1])
    else if (n === 3) gl.uniform3f(l, v[0], v[1], v[2])
    else gl.uniform4f(l, v[0], v[1], v[2], v[3])
  }

  private common(pr: Prog, f: GLFrame, res: number[], alpha: number, blend: number) {
    const P = (n: string, a: number, b?: number, c?: number, d?: number) => this.put(pr, n, Math.fround(a), b === undefined ? b : Math.fround(b), c === undefined ? c : Math.fround(c), d === undefined ? d : Math.fround(d))
    P('uRes', res[0], res[1])
    P('uDpr', f.dpr)
    P('uT', f.t)
    P('uBeat', f.beat)
    P('uEnergy', f.energy)
    P('uBass', f.bass ?? f.beat * 0.8)
    P('uMid', f.mid ?? f.energy * 0.7)
    P('uHigh', f.high ?? f.energy * 0.5)
    P('uDrop', f.drop ?? 0)
    P('uBuild', f.build ?? 0)
    P('uReact', f.react ?? 0.4)
    P('uSeed', (f.seed % 1000) / 1000)
    P('uAlpha', alpha)
    P('uBlend', blend)
    P('uHue', f.hue ?? 0)
    const fo = f.focus ?? [0.5, 0.5]
    P('uFocus', fo[0], fo[1])
    const m = f.m
    if (m) {
      P('uM0', m.kick, m.snare, m.hats, m.voice)
      P('uM1', m.sparkle, m.wash, m.bloom, m.impact)
      P('uM2', m.tension, m.slide, m.busy, m.phase)
      P('uM3', m.kickN % 4096, m.snareN % 4096, m.hatN % 4096, m.sparkN % 4096)
      P('uM4', m.note, m.hue, m.bass, m.on)
      P('uM5', m.washN % 4096, m.sectionN % 4096, m.dropN % 4096, m.beatN % 4096)
      P('uM6', m.kickT, m.snareT, m.hatT, m.sparkT)
      P('uM7', m.washT, m.dropT, m.sectT, m.noteT)
      P('uM8', m.kickT2, m.kickT3, m.snareT2, m.snareT3)
    } else {
      P('uM0', 0, 0, 0, 0); P('uM1', 0, 0, 0, 0); P('uM2', 0, 0, 0, 0)
      P('uM3', 0, 0, 0, 0); P('uM4', -1, 0, 0, 0); P('uM5', 0, 0, 0, 0)
      P('uM6', 99, 99, 99, 99); P('uM7', 99, 99, 99, 99); P('uM8', 99, 99, 99, 99)
    }
  }

  private set(pr: Prog, name: string, v: number | number[] | Float32Array) {
    const gl = this.gl
    const l = this.loc(pr, name)
    if (!l) return
    // only what changed (see put): a number or a vec2..vec4 through put, a longer array against its last copy
    if (typeof v === 'number') { this.put(pr, name, Math.fround(v)); return }
    const n = v.length
    if (name !== 'uNCols' && n >= 2 && n <= 4 && !name.startsWith('uArr') && name !== 'uCols' && name !== 'uColA') {
      this.put(pr, name, Math.fround(v[0]), Math.fround(v[1]), n > 2 ? Math.fround(v[2]) : undefined, n > 3 ? Math.fround(v[3]) : undefined)
      return
    }
    let last = pr.c.get(name)
    if (last && last.length === n) {
      let same = true
      for (let i = 0; i < n; i++) if (last[i] !== Math.fround(v[i])) { same = false; break }
      if (same) return
    }
    if (!last || last.length !== n) { last = new Float32Array(n); pr.c.set(name, last) }
    last.set(v)
    if (name === 'uCols') { gl.uniform3fv(l, v as Float32Array); return }
    if (name === 'uColA') { gl.uniform1fv(l, v as Float32Array); return }
    if (name === 'uNCols') { gl.uniform1i(l, (v as number[])[0]); return }
    // uArr*: arrays of vec4
    if (name.startsWith('uArr')) { gl.uniform4fv(l, v as Float32Array); return }
    if (n === 2) gl.uniform2fv(l, v)
    else if (n === 3) gl.uniform3fv(l, v)
    else if (n === 4) gl.uniform4fv(l, v)
    else gl.uniform1fv(l, v)
  }

  /** free the context (a dedicated engine whose canvas is going away) */
  dispose() {
    try { (this.gl.getExtension('WEBGL_lose_context') as any)?.loseContext() } catch { /* already gone */ }
    this.lost = true
  }
}

/** a soft layer that reads the picture, drawn small (Pass.lowres): only its own light, added at full size after */
function passFragOwn(src: string) {
  return `${COMMON}\nuniform vec2 uUvScale;\n${src}\nvoid main() {\n  vec2 fc = (gl_FragCoord.xy + uOff) / uRes;\n  fragOut = layer(fc) * uAlpha;\n}`
}

/** a split layer's march (Pass.split.bake): `layers` float outputs, filled through splitOut[] */
function passBake(src: string, layers: number) {
  const outs = Array.from({ length: layers }, (_, i) => `layout(location = ${i}) out vec4 fragOut${i};`).join('\n')
  const copy = Array.from({ length: layers }, (_, i) => `  fragOut${i} = splitOut[${i}];`).join('\n')
  return `${COMMON.replace('out vec4 fragOut;', outs + '\nvec4 splitOut[' + layers + '];')}\nuniform vec2 uUvScale;\n${src}\nvoid main() {\n  vec2 fc = (gl_FragCoord.xy + uOff) / uRes;\n  for (int i = 0; i < ${layers}; i++) splitOut[i] = vec4(0.0);\n  splitBake(fc);\n${copy}\n}`
}

/** a split layer's frame (Pass.split.apply): the two ticks around now, blended, with the music on */
function passApply(src: string, layers: number) {
  return `${COMMON}\nuniform vec2 uUvScale;\nuniform highp sampler2DArray uSA, uSB;\nuniform float uW;\n${src}\nvoid main() {\n  vec2 fc = (gl_FragCoord.xy + uOff) / uRes;\n  ivec2 p = ivec2(gl_FragCoord.xy);\n  vec4 X[${layers}];\n  for (int i = 0; i < ${layers}; i++) X[i] = mix(texelFetch(uSA, ivec3(p, i), 0), texelFetch(uSB, ivec3(p, i), 0), uW);\n  fragOut = splitApply(fc, X);\n}`
}

/** a pass's full fragment shader */
function passFrag(src: string) {
  return `${COMMON}\nuniform vec2 uUvScale;\n${src}\nvoid main() {\n  vec2 fc = (gl_FragCoord.xy + uOff) / uRes;\n  vec4 prev = texture(uPrev, gl_FragCoord.xy / uTexSz);\n  vec4 c = layer(fc);\n  fragOut = compose(prev, c);\n}`
}

let engine: Engine | null = null
let failed = false
/** the shared engine, or null when WebGL2 is not available (the 2D painters take over) */
export function glEngine(): Engine | null {
  if (engine && !engine.lost) return engine
  if (failed) return null
  try { engine = new Engine(); return engine }
  catch (e) { failed = true; console.warn('[scene] WebGL2 unavailable, using 2D', e); return null }
}
/** a dedicated engine on this canvas, or null (no WebGL2: the caller paints 2D) */
export function dedicatedEngine(canvas: HTMLCanvasElement, opaque = false): Engine | null {
  if (failed) return null
  try { return new Engine({ canvas, opaque }) }
  catch (e) { console.warn('[scene] dedicated WebGL2 context failed', e); return null }
}

/*
 * A dedicated engine per canvas, released LATE: React's strict mode unmounts
 * and remounts every effect once, and a context lost on unmount cannot be
 * had again from the same canvas. So a release only schedules the loss, and
 * an acquire in the same tick takes the engine back. A released context IS
 * lost (not left to the garbage collector): the browser caps live contexts
 * and, over the cap, kills the OLDEST one, which would be her sphere.
 */
const held = new WeakMap<HTMLCanvasElement, { eng: Engine; timer: number }>()
export function acquireEngine(canvas: HTMLCanvasElement, opaque = false): Engine | null {
  const h = held.get(canvas)
  if (h && !h.eng.lost) { if (h.timer) { clearTimeout(h.timer); h.timer = 0 } return h.eng }
  const eng = dedicatedEngine(canvas, opaque)
  if (eng) held.set(canvas, { eng, timer: 0 })
  return eng
}
export function releaseEngine(canvas: HTMLCanvasElement) {
  const h = held.get(canvas)
  if (!h || h.timer) return
  h.timer = window.setTimeout(() => { h.eng.dispose(); held.delete(canvas) }, 0)
}
/** a pass failed to compile: remember, and let the 2D painter draw that kind */
export const brokenKinds = new Set<string>()

export { COPY }
