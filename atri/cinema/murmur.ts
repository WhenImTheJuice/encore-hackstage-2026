// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE MURMURATION, for a film.
 *
 * アトリ (Atri) is the brambling, and bramblings fly in murmurations: clouds of
 * thousands that fold and turn as one. The public site's sky (site/sky/engine)
 * is that cloud for a web page; this is the same three rules (keep your
 * distance from the nearest, match their heading, stay with them, over a
 * slowly turning sheet that gives the cloud its folding depth) in WORLD units
 * around her, with the handles a film needs:
 *
 *   goal      where the flock is heading (it is pulled only at its edge, so it
 *             keeps its volume instead of collapsing onto a point)
 *   orbit     a vortex round her vertical axis at a radius (drawn to her light)
 *   form      each bird takes a place on a shell round her (a Fibonacci sphere
 *             that turns and breathes), a stiff spring that wins over the rules
 *   burst     the shell breaks: every bird is thrown outward from her
 *
 * Her radius is 1 world unit and she is at the origin. Nothing here draws.
 */
import { rng } from './curve'

export interface MurmurCtl {
  /** where the flock heads, and how hard it is pulled once outside `spread` */
  goal: [number, number, number]
  pull: number
  spread: number
  /** 0..1: circle her (the vortex), at radius `orbitR` */
  orbit: number
  orbitR: number
  /** 0..1: take their places on the shell (radius `shellR`); `spin` is the shell's clock (each bird turns
   *  its own way round by it) and `spinRate` how fast that clock runs */
  form: number
  shellR: number
  spin: number
  spinRate?: number
  /** cruising speed multiplier; 0..1 how strongly the sheet holds them */
  speed: number
  sheet: number
  /** 0..1: every bird (not just the edge) turns towards the goal (a light came on, and they all wheel to it) */
  seek?: number
}

const K = 8               // topological neighbours (a starling watches about seven)
const NR = 2.6            // the neighbourhood (world units)
const NR2 = NR * NR
const SR = 1.0            // separation radius
const SR2 = SR * SR
const P = { ali: 2.4, coh: 0.18, sep: 5.2, attr: 0.55, smin: 3.2, smax: 6.4, noise: 1.1, sheet: 1.05 }

export class Murmur {
  n: number
  px: Float32Array; py: Float32Array; pz: Float32Array
  vx: Float32Array; vy: Float32Array; vz: Float32Array
  /** how sharply each is turning (0..1): a banking brambling shows its orange breast */
  bank: Float32Array
  /** wing clock (radians) and how fast it beats */
  flap: Float32Array; rate: Float32Array
  /** each bird's place on the shell (unit sphere) */
  sx: Float32Array; sy: Float32Array; sz: Float32Array
  /** each bird's own size and how bright its breast is (0..1) */
  size: Float32Array; tone: Float32Array
  /** on the shell each bird flies its own great circle: the axis it turns about, how fast, and how far out
   *  of the shell's mean radius it keeps (the shell is a churning layer of birds, not a printed lattice) */
  qx: Float32Array; qy: Float32Array; qz: Float32Array; qw: Float32Array; qr: Float32Array
  /** set by burst(): seconds since they were thrown (the speed limit lifts for a while) */
  freeT = 1e9
  t = 0
  private rnd: () => number
  // the spatial grid
  private cellOf: Int32Array; private order: Int32Array
  private counts = new Int32Array(1); private starts = new Int32Array(2); private fill = new Int32Array(1)
  private gx = 1; private gy = 1; private gz = 1; private ox = 0; private oy = 0; private oz = 0; private cs = NR

  constructor(n: number, seed = 7, at: [number, number, number] = [0, 6, -10], extent: [number, number, number] = [26, 6, 14]) {
    this.n = n
    const f = () => new Float32Array(n)
    this.px = f(); this.py = f(); this.pz = f(); this.vx = f(); this.vy = f(); this.vz = f()
    this.bank = f(); this.flap = f(); this.rate = f(); this.sx = f(); this.sy = f(); this.sz = f()
    this.size = f(); this.tone = f()
    this.qx = f(); this.qy = f(); this.qz = f(); this.qw = f(); this.qr = f()
    this.cellOf = new Int32Array(n); this.order = new Int32Array(n)
    this.rnd = rng(seed)
    const R = this.rnd
    // a long, flat cloud, all heading the same way (the way a murmuration enters a roost)
    for (let i = 0; i < n; i++) {
      const a = R() * Math.PI * 2, r = Math.sqrt(R())
      this.px[i] = at[0] + Math.cos(a) * r * extent[0]
      this.py[i] = at[1] + (R() - 0.5) * extent[1]
      this.pz[i] = at[2] + Math.sin(a) * r * extent[2]
      this.vx[i] = 4.6 * (0.9 + R() * 0.2); this.vy[i] = (R() - 0.5) * 0.6; this.vz[i] = (R() - 0.5) * 1.2
      this.flap[i] = R() * Math.PI * 2
      this.rate[i] = 15 + R() * 6
      this.size[i] = 0.82 + R() * 0.36
      this.tone[i] = R()
    }
    // the shell's places: a Fibonacci sphere (even, no poles crowding), dealt out in a scrambled order so
    // neighbours in the flock are not neighbours on the shell (they cross as they go to it, as birds do)
    const ga = Math.PI * (3 - Math.sqrt(5))
    const slot = new Int32Array(n)
    for (let i = 0; i < n; i++) slot[i] = i
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); const t = slot[i]; slot[i] = slot[j]; slot[j] = t }
    for (let i = 0; i < n; i++) {
      const k = slot[i]
      const y = 1 - (2 * (k + 0.5)) / n
      const rr = Math.sqrt(Math.max(0, 1 - y * y))
      const th = ga * k
      this.sx[i] = Math.cos(th) * rr; this.sy[i] = y; this.sz[i] = Math.sin(th) * rr
      // an axis at right angles to its place (so the place moves round a great circle), any way round
      const ux = this.sx[i], uy = this.sy[i], uz = this.sz[i]
      let rx = R() - 0.5, ry = (R() - 0.5) * 0.6, rz = R() - 0.5
      let ax = uy * rz - uz * ry, ay = uz * rx - ux * rz, az = ux * ry - uy * rx
      const al = Math.hypot(ax, ay, az) || 1
      ax /= al; ay /= al; az /= al
      this.qx[i] = ax; this.qy[i] = ay; this.qz[i] = az
      this.qw[i] = (0.55 + R() * 0.8) * (R() < 0.5 ? -1 : 1)
      this.qr[i] = 0.86 + R() * 0.26
      void rx; void ry; void rz
    }
  }

  /** the shell breaks: thrown outward from her at `power` units/s (a little more for the ones nearest the
   *  camera side, so the wave comes at the viewer), the speed limit off for a while */
  burst(power: number, toward?: [number, number, number]) {
    const R = this.rnd
    for (let i = 0; i < this.n; i++) {
      const x = this.px[i], y = this.py[i], z = this.pz[i]
      const d = Math.hypot(x, y, z) + 1e-3
      let k = power * (0.65 + R() * 0.7)
      if (toward) {
        const dot = (x * toward[0] + y * toward[1] + z * toward[2]) / d
        k *= 1 + Math.max(0, dot) * 0.55
      }
      this.vx[i] = (x / d) * k + (R() - 0.5) * power * 0.25
      this.vy[i] = (y / d) * k + (R() - 0.5) * power * 0.25 + power * 0.08
      this.vz[i] = (z / d) * k + (R() - 0.5) * power * 0.25
    }
    this.freeT = 0
  }

  /** bring the birds to where a film starts: `seconds` of flight at a fixed step */
  preroll(c: MurmurCtl, seconds: number, step = 1 / 30) {
    for (let s = 0; s < seconds; s += step) this.step(step, c)
  }

  private grid() {
    const { n, px, py, pz } = this
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    for (let i = 0; i < n; i++) {
      const x = px[i], y = py[i], z = pz[i]
      if (x < x0) x0 = x; if (x > x1) x1 = x
      if (y < y0) y0 = y; if (y > y1) y1 = y
      if (z < z0) z0 = z; if (z > z1) z1 = z
    }
    // cells of the neighbourhood's size, made bigger if the cloud is spread too far for a sane grid
    let cs = NR
    const span = Math.max(x1 - x0, y1 - y0, z1 - z0)
    if (span / cs > 90) cs = span / 90
    this.cs = cs
    this.gx = Math.min(96, Math.floor((x1 - x0) / cs) + 1)
    this.gy = Math.min(96, Math.floor((y1 - y0) / cs) + 1)
    this.gz = Math.min(96, Math.floor((z1 - z0) / cs) + 1)
    this.ox = x0; this.oy = y0; this.oz = z0
    const cells = this.gx * this.gy * this.gz
    if (this.counts.length < cells + 1) {
      this.counts = new Int32Array(cells + 1); this.starts = new Int32Array(cells + 1); this.fill = new Int32Array(cells)
    }
    const { counts, starts, fill, cellOf, order, gx, gy, gz } = this
    counts.fill(0, 0, cells + 1)
    for (let i = 0; i < n; i++) {
      let cx = ((px[i] - x0) / cs) | 0, cy = ((py[i] - y0) / cs) | 0, cz = ((pz[i] - z0) / cs) | 0
      if (cx >= gx) cx = gx - 1; if (cy >= gy) cy = gy - 1; if (cz >= gz) cz = gz - 1
      const c = (cz * gy + cy) * gx + cx
      cellOf[i] = c; counts[c]++
    }
    let s = 0
    for (let c = 0; c < cells; c++) { starts[c] = s; fill[c] = s; s += counts[c] }
    starts[cells] = s
    for (let i = 0; i < n; i++) order[fill[cellOf[i]]++] = i
  }

  step(dt: number, c: MurmurCtl) {
    if (dt <= 0) return
    this.t += dt
    this.freeT += dt
    this.grid()
    const t = this.t
    const { n, px, py, pz, vx, vy, vz, bank, flap, rate, sx, sy, sz, cellOf, starts, order, gx, gy, gz } = this
    const R = this.rnd
    // the sheet's normal turns slowly (what makes the cloud fold)
    const na = t * 0.16, nb = Math.sin(t * 0.07) * 1.1
    const nx0 = Math.sin(nb) * Math.cos(na) * 0.8, ny0 = Math.cos(nb) * 0.55 + 0.35, nz0 = Math.sin(nb) * Math.sin(na) + Math.cos(na) * 0.6
    const nl = Math.hypot(nx0, ny0, nz0), Nx = nx0 / nl, Ny = ny0 / nl, Nz = nz0 / nl
    const [ax, ay, az] = c.goal
    const smin = P.smin * c.speed, smax = P.smax * c.speed
    const cruise = (smin + smax) * 0.5
    const form = c.form, orbit = c.orbit
    // after a burst the speed limit is off for a while and comes back gently
    const free = this.freeT < 3.5 ? 1 - this.freeT / 3.5 : 0
    const hiCap = smax * (1 + 3.2 * form) + free * 34
    for (let i = 0; i < n; i++) {
      const x = px[i], y = py[i], z = pz[i]
      let cxs = 0, cys = 0, czs = 0, axs = 0, ays = 0, azs = 0, sxs = 0, sys = 0, szs = 0, cnt = 0
      const c0 = cellOf[i], ix = c0 % gx, iy = ((c0 / gx) | 0) % gy, iz = (c0 / (gx * gy)) | 0
      outer:
      for (let dz = -1; dz <= 1; dz++) {
        const zz = iz + dz; if (zz < 0 || zz >= gz) continue
        for (let dy = -1; dy <= 1; dy++) {
          const yy = iy + dy; if (yy < 0 || yy >= gy) continue
          for (let dx = -1; dx <= 1; dx++) {
            const xx = ix + dx; if (xx < 0 || xx >= gx) continue
            const cc = (zz * gy + yy) * gx + xx
            for (let k = starts[cc], e = starts[cc + 1]; k < e; k++) {
              const j = order[k]; if (j === i) continue
              const ddx = px[j] - x, ddy = py[j] - y, ddz = pz[j] - z, d2 = ddx * ddx + ddy * ddy + ddz * ddz
              if (d2 > NR2) continue
              cnt++; cxs += px[j]; cys += py[j]; czs += pz[j]; axs += vx[j]; ays += vy[j]; azs += vz[j]
              if (d2 < SR2) { const inv = 1 / (d2 + 0.02); sxs -= ddx * inv; sys -= ddy * inv; szs -= ddz * inv }
              if (cnt >= K) break outer
            }
          }
        }
      }
      let fx = 0, fy = 0, fz = 0
      if (cnt) {
        const inv = 1 / cnt
        fx += (axs * inv - vx[i]) * P.ali; fy += (ays * inv - vy[i]) * P.ali; fz += (azs * inv - vz[i]) * P.ali
        fx += (cxs * inv - x) * P.coh; fy += (cys * inv - y) * P.coh; fz += (czs * inv - z) * P.coh
        fx += sxs * P.sep; fy += sys * P.sep; fz += szs * P.sep
      }
      // towards the goal by heading, only out at the cloud's edge, so it keeps its volume
      const qx = ax - x, qy = ay - y, qz = az - z, ql = Math.hypot(qx, qy, qz) + 1e-3
      const pull = c.pull * P.attr * Math.min(1, Math.max(0, (ql - c.spread) / (c.spread * 1.4 + 1)))
      fx += (qx / ql * cruise - vx[i]) * pull; fy += (qy / ql * cruise - vy[i]) * pull; fz += (qz / ql * cruise - vz[i]) * pull
      if (c.seek && c.seek > 0.001) {
        const k = c.seek * 1.5
        fx += (qx / ql * cruise * 1.3 - vx[i]) * k; fy += (qy / ql * cruise * 1.3 - vy[i]) * k; fz += (qz / ql * cruise * 1.3 - vz[i]) * k
      }
      // the sheet through the goal
      if (c.sheet > 0.01) {
        const dpl = (x - ax) * Nx + (y - ay) * Ny + (z - az) * Nz
        const k = P.sheet * c.sheet * (1 - orbit)
        fx -= Nx * dpl * k; fy -= Ny * dpl * k; fz -= Nz * dpl * k
      }
      // the vortex round her: along the circle, onto its radius, and a little flattened towards her height
      if (orbit > 0.01) {
        const rh = Math.hypot(x, z) + 1e-3
        const tx = -z / rh, tz = x / rh
        const want = c.orbitR
        const radial = (want - rh)
        fx += (tx * cruise * 1.25 - vx[i]) * orbit * 0.9 + (x / rh) * radial * orbit * 0.9
        fz += (tz * cruise * 1.25 - vz[i]) * orbit * 0.9 + (z / rh) * radial * orbit * 0.9
        fy += (-y * 0.35 - vy[i] * 0.6) * orbit
      }
      // their places on the shell: a stiff, nearly critically damped spring that wins over everything
      if (form > 0.001) {
        // its place, carried round its own great circle by the shell's clock (Rodrigues), a little in or out
        const ux = sx[i], uy = sy[i], uz = sz[i], ax = this.qx[i], ay = this.qy[i], az = this.qz[i]
        const th = c.spin * this.qw[i]
        const co = Math.cos(th), si = Math.sin(th)
        // a x u (u is at right angles to a, so the a(a.u) term is nothing)
        const cx = ay * uz - az * uy, cy = az * ux - ax * uz, cz = ax * uy - ay * ux
        const rr = c.shellR * this.qr[i] * (1 + Math.sin(t * 2.1 + i * 0.37) * 0.02)
        const px0 = (ux * co + cx * si), py0 = (uy * co + cy * si), pz0 = (uz * co + cz * si)
        const tx = px0 * rr, ty = py0 * rr, tz = pz0 * rr
        // the way its place is moving (so a held bird still flies along its circle, it does not hover)
        const dth = this.qw[i] * (c.spinRate ?? 0.5) * rr
        const flowx = (-ux * si + cx * co) * dth, flowy = (-uy * si + cy * co) * dth, flowz = (-uz * si + cz * co) * dth
        const kx = tx - x, ky = ty - y, kz = tz - z
        const w = form
        fx = fx * (1 - w) + (kx * 22 + (flowx - vx[i]) * 8) * w
        fy = fy * (1 - w) + (ky * 22 + (flowy - vy[i]) * 8) * w
        fz = fz * (1 - w) + (kz * 22 + (flowz - vz[i]) * 8) * w
      }
      const jit = P.noise * (1 - form) * (1 - free * 0.6)
      fx += (R() - 0.5) * jit; fy += (R() - 0.5) * jit; fz += (R() - 0.5) * jit
      // a thrown bird is slowed by the air, a little
      if (free > 0) { const drag = 1 - Math.min(0.5, dt * 0.9 * free); vx[i] *= drag; vy[i] *= drag; vz[i] *= drag }
      const ovx = vx[i], ovz = vz[i], ovy = vy[i]
      let nvx = vx[i] + fx * dt, nvy = vy[i] + fy * dt, nvz = vz[i] + fz * dt
      const spd = Math.hypot(nvx, nvy, nvz)
      const lo = form > 0.5 || free > 0 ? 0 : smin
      if (spd > hiCap) { const k = hiCap / spd; nvx *= k; nvy *= k; nvz *= k } else if (spd < lo && spd > 1e-4) { const k = lo / spd; nvx *= k; nvy *= k; nvz *= k }
      vx[i] = nvx; vy[i] = nvy; vz[i] = nvz
      px[i] = x + nvx * dt; py[i] = y + nvy * dt; pz[i] = z + nvz * dt
      // turning: the change of heading in the horizontal, normalised
      const cr = Math.abs(ovx * nvz - ovz * nvx) / ((Math.hypot(ovx, ovz) + 0.3) * (Math.hypot(nvx, nvz) + 0.3))
      bank[i] += (Math.min(1, Math.max(0, cr * 60 - 0.3) * 1.4) - bank[i]) * Math.min(1, dt * 5)
      // wings: faster climbing or speeding up, a glide (slow beat) when diving
      const climb = (nvy - ovy) / Math.max(dt, 1e-3) * 0.02 + nvy * 0.04
      const beat = rate[i] * (0.75 + Math.max(-0.4, Math.min(0.6, climb)) + Math.min(0.6, spd / 30))
      flap[i] = (flap[i] + beat * dt) % (Math.PI * 2)
    }
  }
}
