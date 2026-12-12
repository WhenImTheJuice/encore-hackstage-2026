// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
// EXACT-PARITY spectral front-end for the browser visualiser source.
//
// The server (audio.py) analyses raw PCM as: non-overlapping 1024-sample
// buffers -> Hann window -> |rfft| -> per-Hz band means -> fixed weights ->
// the shared BandAnalyzer. The browser source used the Web Audio
// AnalyserNode instead -- a BLACKMAN-windowed 2048-point FFT read at display
// rate with ~60% window overlap. Same core, different window, different
// resolution, different cadence => visibly different feel (blurrier bass
// attack, weaker beat rises). This module is the byte-for-byte JS port of
// the server's front-end, fed by exact sequential 1024-sample buffers, so
// BOTH sources run the SAME numbers end to end. Verified against a Python-
// generated reference (fft-parity-verify.mjs + test_band_reference.py).
import { BAND_HZ, BAND_WEIGHT, type RawInput } from './audioAnalysis'

export const FFT_N = 1024
const BINS = FFT_N / 2 + 1

// Hann window, identical to numpy.hanning(N): 0.5 - 0.5*cos(2*pi*i/(N-1))
const HANN = new Float32Array(FFT_N)
for (let i = 0; i < FFT_N; i++) HANN[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_N - 1))

// ---- fixed-size iterative radix-2 complex FFT (real input, imag = 0) -----
const REV = new Uint16Array(FFT_N)
{
  const bits = Math.log2(FFT_N)
  for (let i = 0; i < FFT_N; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    REV[i] = r
  }
}
const COS = new Float32Array(FFT_N / 2)
const SIN = new Float32Array(FFT_N / 2)
for (let i = 0; i < FFT_N / 2; i++) {
  COS[i] = Math.cos((-2 * Math.PI * i) / FFT_N)
  SIN[i] = Math.sin((-2 * Math.PI * i) / FFT_N)
}
const re = new Float64Array(FFT_N)
const im = new Float64Array(FFT_N)
const magBuf = new Float64Array(BINS)

// |rfft(x * hann)| / N  -- the 1/N scaling puts band magnitudes on the same
// ~0..1-ish scale the analyser cfg (gateLo) was tuned for; the shared core's
// locked reference normalises any remaining constant factor away, so parity
// with the server (which is UNSCALED) holds for everything except absolute
// gate level, which each source configures anyway.
export function spectrumMag(pcm: Float32Array): Float64Array {
  for (let i = 0; i < FFT_N; i++) {
    re[REV[i]] = pcm[i] * HANN[i]
    im[REV[i]] = 0
  }
  // hand-rolled but standard: log2(N) passes of butterflies
  for (let size = 2; size <= FFT_N; size <<= 1) {
    const half = size >> 1
    const step = FFT_N / size
    for (let i = 0; i < FFT_N; i += size) {
      for (let j = i, k = 0; j < i + half; j++, k += step) {
        const tr = re[j + half] * COS[k] - im[j + half] * SIN[k]
        const ti = re[j + half] * SIN[k] + im[j + half] * COS[k]
        re[j + half] = re[j] - tr
        im[j + half] = im[j] - ti
        re[j] += tr
        im[j] += ti
      }
    }
  }
  for (let k = 0; k < BINS; k++) magBuf[k] = Math.hypot(re[k], im[k]) / FFT_N
  return magBuf
}

// numpy-EXACT band mean: audio.py selects bins by TRUE frequency --
// `(freqs >= lo) & (freqs < hi)` with freqs[k] = k*sr/N. The generic hzMean
// helper floors (lo/nyquist)*binCount instead, which pulls the DC bin into
// the bass band and 1-bin-early leakage into every band edge -- measured up
// to 7x off on pure tones. Parity demands the numpy selection, verbatim.
function bandMean(mag: Float64Array, sampleRate: number, lo: number, hi: number): number {
  const binw = sampleRate / FFT_N
  const a = Math.max(0, Math.ceil(lo / binw))
  const b = Math.min(BINS, Math.ceil(hi / binw))   // k < hi/binw (hi excluded)
  if (b <= a) return 0
  let s = 0
  for (let k = a; k < b; k++) s += mag[k]
  return s / (b - a)
}

// ---- general power-of-two real-input FFT ---------------------------------
// The module-level tables above are FIXED at FFT_N = 1024 for byte-exact
// parity with the legacy server front-end (do not touch them). The rebuilt
// analyser (src/lib/analyser.ts, SPEC_visualiser.md section 2.3) needs
// N = 4096, so this class generalises the same iterative radix-2 kernel to
// any power-of-two size with its own tables. Unscaled, unwindowed: callers
// own the window and the magnitude scaling. Pure computation, no globals.
/* A REAL FFT, AS ONE: the n real samples are packed two to a complex point (even samples real, odd imaginary), an
   n/2-point complex FFT is run, and the spectrum of the real signal is split out of it. The same transform at half
   the work: it used to run the full n-point complex FFT with the imaginary half all zeros, and it was a quarter of
   the analysis' time (profiled 2026-11-09). Same numbers to ~1e-15 of the largest bin (verify_visualiser checks it
   against the plain DFT). */
export class Radix2RealFft {
  readonly n: number
  private readonly h: number
  private readonly rev: Uint32Array
  private readonly cos: Float64Array
  private readonly sin: Float64Array
  private readonly wc: Float64Array
  private readonly ws: Float64Array
  private readonly re: Float64Array
  private readonly im: Float64Array

  constructor(n: number) {
    if (n < 2 || (n & (n - 1)) !== 0) {
      throw new Error('Radix2RealFft: n must be a power of two, got ' + n)
    }
    this.n = n
    const h = (this.h = n >> 1)
    this.rev = new Uint32Array(h)
    const bits = Math.round(Math.log2(h))
    for (let i = 0; i < h; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
      this.rev[i] = r
    }
    // the half-size FFT's twiddles, and the split's (one per output bin)
    this.cos = new Float64Array(Math.max(1, h >> 1))
    this.sin = new Float64Array(Math.max(1, h >> 1))
    for (let i = 0; i < h >> 1; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / h)
      this.sin[i] = Math.sin((-2 * Math.PI * i) / h)
    }
    this.wc = new Float64Array(h + 1)
    this.ws = new Float64Array(h + 1)
    for (let k = 0; k <= h; k++) {
      this.wc[k] = Math.cos((-2 * Math.PI * k) / n)
      this.ws[k] = Math.sin((-2 * Math.PI * k) / n)
    }
    this.re = new Float64Array(h)
    this.im = new Float64Array(h)
  }

  // Unscaled magnitudes |rfft(x)| for k in [0, n/2], written into out
  // (length must be >= n/2 + 1). x length must be >= n.
  magnitudes(x: ArrayLike<number>, out: Float32Array | Float64Array): void {
    const { h, rev, cos, sin, re, im, wc, ws } = this
    for (let m = 0; m < h; m++) {
      const r = rev[m]
      re[r] = x[2 * m]
      im[r] = x[2 * m + 1]
    }
    for (let size = 2; size <= h; size <<= 1) {
      const half = size >> 1
      const step = h / size
      for (let i = 0; i < h; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const c = cos[k], s = sin[k]
          const xr = re[j + half], xi = im[j + half]
          const tr = xr * c - xi * s
          const ti = xr * s + xi * c
          re[j + half] = re[j] - tr
          im[j + half] = im[j] - ti
          re[j] += tr
          im[j] += ti
        }
      }
    }
    // split: X[k] = E[k] + W^k O[k], E = (Z[k] + conj Z[h-k]) / 2, O = (Z[k] - conj Z[h-k]) / 2i
    for (let k = 0; k <= h; k++) {
      const k1 = k === h ? 0 : k, k2 = k === 0 ? 0 : h - k
      const zr = re[k1], zi = im[k1], cr = re[k2], ci = -im[k2]
      const er = 0.5 * (zr + cr), ei = 0.5 * (zi + ci)
      const or = 0.5 * (zi - ci), oi = -0.5 * (zr - cr)
      const xr = er + wc[k] * or - ws[k] * oi
      const xi = ei + wc[k] * oi + ws[k] * or
      out[k] = Math.sqrt(xr * xr + xi * xi)
    }
  }
}

// One 1024-sample mono buffer -> the exact RawInput audio.py builds
// (same Hz edges, same weights, same broadband level role).
export function pcmToRaw(pcm: Float32Array, sampleRate: number): RawInput {
  const mag = spectrumMag(pcm)
  let rms = 0
  for (let i = 0; i < FFT_N; i++) rms += pcm[i] * pcm[i]
  rms = Math.sqrt(rms / FFT_N)
  const H = BAND_HZ
  return {
    bass: bandMean(mag, sampleRate, H.bass[0], H.bass[1]) * BAND_WEIGHT.bass,
    mid: bandMean(mag, sampleRate, H.mid[0], H.mid[1]) * BAND_WEIGHT.mid,
    treble: bandMean(mag, sampleRate, H.treble[0], H.treble[1]) * BAND_WEIGHT.treble,
    level: rms,
    sub: bandMean(mag, sampleRate, H.sub[0], H.sub[1]),
    vocal: bandMean(mag, sampleRate, H.vocal[0], H.vocal[1]),
    air: bandMean(mag, sampleRate, H.air[0], H.air[1]),
  }
}
