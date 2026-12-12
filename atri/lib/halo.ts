// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * Her light bleed, drawn as what it IS instead of being blurred every frame.
 *
 * The halo behind the sphere was a div painted with
 *   radial-gradient(circle, <colour> 0%, transparent 68%)
 * under `filter: blur(64px)`. The browser re-ran that 64 px Gaussian on a
 * ~1400 px square on every frame she drew (her colour eases, so the div kept
 * changing) -- measured at about 9% of a MacBook Pro's GPU, for a picture that
 * is a smooth radial falloff and nothing else.
 *
 * A Gaussian blur of a radially symmetric picture is itself radially symmetric,
 * and its profile has a closed form:
 *
 *   g(rho) = integral over r of  a(r) * (r / s^2) * exp(-(rho - r)^2 / (2 s^2)) * I0e(rho r / s^2)  dr
 *
 * where a(r) is the gradient's alpha (a straight ramp from 1 at the centre to
 * 0 at 68% of the farthest-corner radius, which is how CSS fades a colour into
 * `transparent`), s is the blur's standard deviation (64 px) and I0e is the
 * exponentially scaled modified Bessel function of order 0. So the halo is
 * computed once per size, drawn into a small canvas only when her colour or
 * size actually changes, and scaled up by the compositor -- the same picture,
 * at the cost of a texture.
 */

/** exp(-x) * I0(x), x >= 0 (Abramowitz & Stegun 9.8.1 / 9.8.2, |error| < 2e-7) */
export function i0e(x: number): number {
  if (x <= 3.75) {
    const t = (x / 3.75) ** 2
    return Math.exp(-x) * (1 + t * (3.5156229 + t * (3.0899424 + t * (1.2067492 + t * (0.2659732 + t * (0.0360768 + t * 0.0045813))))))
  }
  const t = 3.75 / x
  return (0.39894228 + t * (0.01328592 + t * (0.00225319 + t * (-0.00157565 + t * (0.00916281 + t * (-0.02057706 + t * (0.02635537 + t * (-0.01647633 + t * 0.00392377)))))))) / Math.sqrt(x)
}

/** The CSS gradient's own alpha at radius r (px) of a `size` px box: 1 at the
 *  centre, 0 at 68% of the farthest-corner radius (size/2 * sqrt 2). */
export function rampAlpha(r: number, size: number): number {
  const r0 = 0.68 * (size / 2) * Math.SQRT2
  return r >= r0 ? 0 : 1 - r / r0
}

/**
 * The blurred halo's alpha at radii 0..reach (px), sampled `n` times.
 * `size` is the original gradient box, `sigma` the blur's standard deviation.
 */
export function haloProfile(size: number, sigma: number, reach: number, n = 256): Float32Array {
  const out = new Float32Array(n)
  const r0 = 0.68 * (size / 2) * Math.SQRT2
  const steps = 384
  const dr = r0 / steps
  const s2 = sigma * sigma
  for (let i = 0; i < n; i++) {
    const rho = (i / (n - 1)) * reach
    let acc = 0
    for (let k = 0; k < steps; k++) {
      const r = (k + 0.5) * dr
      const d = rho - r
      acc += (1 - r / r0) * (r / s2) * Math.exp(-(d * d) / (2 * s2)) * i0e((rho * r) / s2)
    }
    out[i] = Math.min(1, acc * dr)
  }
  return out
}

/** How far past the gradient box the blur reaches: 3 standard deviations hold 99.7% of it. */
export const haloBox = (size: number, sigma: number) => Math.round(size + 6 * sigma)

/**
 * Paint the halo (colour r,g,b at full strength; the element's opacity sets
 * how strong it is) into `px` x `px` of `ctx`, for a gradient box of `size`
 * CSS px blurred by `sigma`. The canvas is shown at haloBox(size, sigma) CSS px.
 */
export function paintHalo(ctx: CanvasRenderingContext2D, px: number, profile: Float32Array, reachPx: number, r: number, g: number, b: number) {
  const img = ctx.createImageData(px, px)
  const d = img.data
  const c = (px - 1) / 2
  const n = profile.length
  const scale = (n - 1) / reachPx
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      // this pixel's radius in profile samples (the canvas spans 2 * reach)
      const rr = Math.hypot(x - c, y - c) * (2 * reachPx / px) * scale
      const i = Math.floor(rr)
      let a = 0
      if (i < n - 1) { const f = rr - i; a = profile[i] + (profile[i + 1] - profile[i]) * f }
      const o = (y * px + x) * 4
      d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = Math.round(a * 255)
    }
  }
  ctx.putImageData(img, 0, 0)
}
