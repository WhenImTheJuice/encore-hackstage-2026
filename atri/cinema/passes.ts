// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE FILM'S SHADER PASSES (cosmetics/gl/engine: `vec4 layer(vec2 fc)`,
 * premultiplied; alpha 0 with colour is pure light).
 *
 *   cine_sky      the sky through the camera: the gradient of the hour, the
 *                 sun's (or moon's) glow, a deck of cloud in perspective lit
 *                 from the sun, her light in the air. Soft: drawn at half size.
 *   cine_horizon  what must stay sharp: the stars, the sun's disc, the line of
 *                 hills against the sky.
 *   cine_rays     light through the flock: every pixel looks back along the
 *                 line to her light and gathers what is bright on the way, so
 *                 the gaps between the birds become shafts (GPU Gems 3, 13).
 *   cine_shock    the ignition's wave: the picture bends at a ring running
 *                 out from her, split into its colours at the edge.
 *   cine_grade    last: exposure (the film opens from black), a soft shoulder,
 *                 cool shadows and warm light, grain, and the dissolve into
 *                 the app's own ground at the end.
 *   cine_flash    in front of her: the ignition's flash.
 *
 * The camera reaches the sky passes as its three axes, the principal point
 * and the focal length in CSS px (see ./camera), so the sky turns with the
 * camera exactly as the birds and her own box do.
 */
import type { Pass } from '../cosmetics/gl/engine'

const CAM = `
uniform vec3 uCamR; uniform vec3 uCamU; uniform vec3 uCamF; uniform vec3 uPPF;
vec2 cssOf(vec2 fc) { return vec2(fc.x, 1.0 - fc.y) * uRes / uDpr; }
vec3 rayOf(vec2 fc) {
  vec2 css = cssOf(fc);
  return normalize(uCamF * uPPF.z + uCamR * (css.x - uPPF.x) - uCamU * (css.y - uPPF.y));
}
`

export interface CamU { r: number[]; u: number[]; f: number[]; ppf: number[] }
const camU = (c: CamU) => ({ uCamR: c.r, uCamU: c.u, uCamF: c.f, uPPF: c.ppf })

export const CINE_PASSES: Record<string, Pass> = {
  cine_sky: {
    lowres: 0.5,
    uniforms: (l) => ({
      ...camU(l.cam), uSkZen: l.zen, uSkMid: l.mid, uSkHor: l.hor, uSunCol: l.sunCol, uSunDir: l.sunDir,
      uCloudCol: l.cloudCol, uSkyA: [l.haze, l.cover, l.cloudLight, l.drift], uCore: l.core, uCoreCol: l.coreCol,
    }),
    src: CAM + `
uniform vec3 uSkZen; uniform vec3 uSkMid; uniform vec3 uSkHor; uniform vec3 uSunCol; uniform vec3 uSunDir; uniform vec3 uCloudCol;
uniform vec4 uSkyA; uniform vec4 uCore; uniform vec3 uCoreCol;
vec4 layer(vec2 fc) {
  vec3 d = rayOf(fc);
  float h = d.y;
  vec3 c = mix(uSkHor, uSkMid, smoothstep(-0.02, 0.2, h));
  c = mix(c, uSkZen, smoothstep(0.16, 0.74, h));
  float cs = max(dot(d, uSunDir), 0.0);
  // the sun's glow: wide, and close round it; strongest low in the sky
  c += uSunCol * (pow(cs, 5.0) * 0.2 + pow(cs, 36.0) * 0.55) * (0.45 + 0.55 * exp(-max(h, 0.0) * 3.0));
  // the haze sitting on the horizon
  c = mix(c, uSkHor * 1.06, exp(-abs(h) * 20.0) * uSkyA.x);
  // a deck of cloud seen in perspective (only above the horizon, thinning into it)
  if (h > 0.003 && uSkyA.y > 0.01) {
    vec2 q = d.xz / (h + 0.04) * 0.5 + vec2(uSkyA.w * 0.010, uSkyA.w * 0.003);
    float n = fbm(q * 0.85, 5) * 0.5 + 0.5;
    float n2 = fbm(q * 2.4 + 7.0, 3) * 0.5 + 0.5;
    float body = n * 0.78 + n2 * 0.32;
    float cov = smoothstep(1.02 - uSkyA.y, 1.3 - uSkyA.y, body);
    float far = smoothstep(0.003, 0.09, h);
    // the side toward the sun is lit: the density a little way sunward against here
    float n3 = fbm(q * 0.85 + normalize(uSunDir.xz + 1e-4) * 0.16, 5) * 0.5 + 0.5;
    float lit = clamp((n - n3) * 3.2 + 0.45, 0.0, 1.0);
    vec3 cl = mix(uCloudCol, uSunCol * 1.15, lit * uSkyA.z * (0.35 + 0.65 * pow(cs, 2.0)));
    c = mix(c, cl, cov * far * 0.82);
  }
  // her light in the air round her (and on the cloud)
  vec2 css = cssOf(fc);
  float dist = length(css - uCore.xy) / max(1.0, uCore.z);
  c += uCoreCol * uCore.w * (exp(-dist * dist * 1.3) * 0.6 + exp(-dist * 0.9) * 0.4);
  return vec4(c, 1.0);
}`,
  },

  cine_horizon: {
    uniforms: (l) => ({ ...camU(l.cam), uGround: l.ground, uSunDir: l.sunDir, uSunCol: l.sunCol, uHz: [l.stars, l.hills, l.disc, l.moon] }),
    src: CAM + `
uniform vec3 uGround; uniform vec3 uSunDir; uniform vec3 uSunCol; uniform vec4 uHz;
vec4 layer(vec2 fc) {
  vec3 d = rayOf(fc);
  float h = d.y;
  float az = atan(d.x, -d.z);
  // one CSS px, in the sky's own units (radians, near the middle of the frame)
  float px = 1.0 / uPPF.z;
  vec3 light = vec3(0.0);
  // the sun's disc (or the moon's, with a little of its own light round it)
  if (uHz.z > 0.0) {
    float ang = acos(clamp(dot(d, uSunDir), -1.0, 1.0));
    float disc = 1.0 - smoothstep(uHz.z - px, uHz.z + px, ang);
    light += uSunCol * disc * (uHz.w > 0.5 ? 0.9 : 1.6);
    if (uHz.w > 0.5) light += uSunCol * exp(-(ang - uHz.z) * 90.0) * 0.08 * step(uHz.z, ang);
  }
  // the stars
  if (uHz.x > 0.01 && h > -0.02) {
    vec2 sp = vec2(az, asin(clamp(h, -1.0, 1.0))) * 240.0;
    vec2 id = floor(sp), f = fract(sp) - 0.5;
    float hs = hash12(id);
    if (hs > 0.982) {
      float b = (hs - 0.982) / 0.018;
      vec2 off = hash22(id + 3.1) - 0.5;
      float r = length(f - off * 0.6) / (240.0 * px);
      float tw = 0.65 + 0.35 * sin(uT * (1.5 + hs * 5.0) + hs * 60.0);
      float s = exp(-r * r * 0.9) * (0.25 + b * b * 0.9) * tw;
      light += mix(vec3(0.8, 0.86, 1.0), vec3(1.0, 0.92, 0.82), hash12(id + 9.7)) * s * uHz.x * smoothstep(-0.01, 0.05, h);
    }
  }
  // the land: far hills, and on them a line of trees in clumps (jagged crowns, gaps between the stands)
  float hills = 0.010 + 0.016 * (fbm(vec2(az * 3.6, 1.3), 3) * 0.5 + 0.5) + 0.005 * ridged(vec2(az * 17.0, 7.1), 3);
  float stand = smoothstep(0.35, 0.75, vnoise(vec2(az * 26.0, 3.7)));
  float crowns = 0.55 + 0.45 * vnoise(vec2(az * 260.0, 1.9)) + 0.25 * vnoise(vec2(az * 900.0, 5.3));
  float ridge = uHz.y * (hills + 0.012 * stand * crowns);
  float g = 1.0 - smoothstep(ridge - px, ridge + px, h);
  vec3 gc = mix(uGround * 1.35, uGround * 0.7, smoothstep(0.0, -0.08, h));
  return vec4(light * (1.0 - g) + gc * g, g);
}`,
  },

  cine_rays: {
    lowres: 0.5,
    readsPrev: true,
    uniforms: (l) => ({ uRay: [l.x, l.y, l.k, l.decay], uRay2: [l.threshold, l.length, l.falloff ?? 3, 0], uRayCol: l.col }),
    src: `
uniform vec4 uRay; uniform vec4 uRay2; uniform vec3 uRayCol;
vec4 layer(vec2 fc) {
  if (uRay.z <= 0.001) return vec4(0.0);
  const int N = 30;
  vec2 delta = (uRay.xy - fc) * uRay2.y / float(N);
  vec2 uv = fc + delta * hash12(fc * uRes + fract(uT * 13.0) * 50.0);
  float illum = 1.0;
  vec3 acc = vec3(0.0);
  vec2 asp = vec2(aspect(), 1.0);
  for (int i = 0; i < N; i++) {
    uv += delta;
    vec3 s = texture(uPrev, prevUV(uv)).rgb;
    // only what is bright AND near her light makes rays (the moon's sky must not)
    float near = exp(-length((uv - uRay.xy) * asp) * uRay2.z);
    float b = max(0.0, lum(s) - uRay2.x) * near;
    acc += s * b * illum;
    illum *= uRay.w;
  }
  return vec4(acc * (uRay.z / float(N)) * uRayCol, 0.0);
}`,
  },

  cine_shock: {
    readsPrev: true,
    uniforms: (l) => ({ uShock: [l.x, l.y, l.r, l.k] }),
    src: `
uniform vec4 uShock;
vec4 layer(vec2 fc) {
  vec4 base = texture(uPrev, prevUV(fc));
  if (uShock.w <= 0.001) return base;
  vec2 p = (fc - uShock.xy) * vec2(aspect(), 1.0);
  float r = length(p);
  float w = 0.03 + uShock.z * 0.07;
  float x = (r - uShock.z) / w;
  float bump = exp(-x * x) * uShock.w;
  if (bump < 0.002) return base;
  vec2 dir = p / max(r, 1e-4);
  vec2 off = dir * bump * 0.022 * vec2(1.0 / aspect(), 1.0);
  vec3 c = vec3(texture(uPrev, prevUV(fc - off * 1.25)).r, texture(uPrev, prevUV(fc - off)).g, texture(uPrev, prevUV(fc - off * 0.78)).b);
  c += pow(max(0.0, 1.0 - abs(x) * 0.8), 3.0) * uShock.w * 0.1;
  return vec4(c, 1.0);
}`,
  },

  cine_grade: {
    readsPrev: true,
    uniforms: (l) => ({ uGr: [l.exposure, l.grain, l.toGround, l.tone], uGround: l.groundCol }),
    src: `
uniform vec4 uGr; uniform vec3 uGround;
vec4 layer(vec2 fc) {
  vec3 c = texture(uPrev, prevUV(fc)).rgb * uGr.x;
  // a soft shoulder: light rolls off instead of clipping
  vec3 over = max(c - 0.78, 0.0);
  c = min(c, 0.78) + over / (1.0 + over * 2.2);
  float l = lum(c);
  // cool in the shadows, warm in the light
  c *= mix(vec3(1.0), vec3(0.93, 0.98, 1.09), (1.0 - smoothstep(0.0, 0.32, l)) * uGr.w);
  c *= mix(vec3(1.0), vec3(1.06, 1.0, 0.92), smoothstep(0.45, 1.0, l) * uGr.w);
  // grain: per pixel per frame, quieter in the light
  float g = hash12(floor(fc * uRes) + fract(uT * 23.0) * 97.0) - 0.5;
  c += g * uGr.y * (0.35 + 0.65 * (1.0 - l));
  c = mix(c, uGround, uGr.z);
  return vec4(c + dither(fc), 1.0);
}`,
  },

  cine_flash: {
    uniforms: (l) => ({ uFl: [l.flash, l.x, l.y, 0], uFlCol: l.col }),
    src: `
uniform vec4 uFl; uniform vec3 uFlCol;
vec4 layer(vec2 fc) {
  vec2 d = (fc - uFl.yz) * vec2(aspect(), 1.0);
  float r = length(d);
  float a = uFl.x * (0.3 + 0.7 * exp(-r * r * 2.2));
  return vec4(uFlCol * a, 0.0);
}`,
  },
}
