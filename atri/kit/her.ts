// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The octaves of her living surface: direction, scale, weight in the resting
 * swell, weight in an eruption, and drift rate.
 *
 * THE SCALES ARE DELIBERATELY WIDER THAN SHE IS. The shader's liquid mode is the
 * only effect in that file that CLAMPS its noise frequency DOWN rather than
 * adding to it -- `freqT = Math.min(freqT, 0.9)` -- so a whole sphere spans less
 * than one period of the field and carries three to five large lobes, not a
 * bumpy skin. Paired with an amplitude of about a fifth of the radius, that
 * exact ratio (huge displacement over a wavelength wider than the body) is what
 * makes a surface read as a mass of something rather than a textured ball.
 * Double these scales or halve the amplitude and it stops being liquid and
 * becomes noise.
 *
 * The scales are also NOT harmonics of each other (0.82, 1.56, 2.97, 4.60 --
 * ratios near 1.9) and the drifts alternate sign, so no two octaves ever come
 * back into phase and the field never repeats a shape.
 *
 * `a` weights the resting swell toward the widest octaves -- goo is smooth, and
 * the ABSENCE of fine detail is load-bearing. `b` weights an eruption toward the
 * narrow ones, which is where the shader's own reaction lives (`snoise(position
 * * 2.6 + uSeed)`): a blow puts detail into a surface that had none.
 */
export const OCT = [
  { w: [1.00, 0.62, -0.41] as const, k: 0.82, a: 0.68, b: 0.04, sp: 0.42 },
  { w: [-0.53, 1.00, 0.71] as const, k: 1.56, a: 0.24, b: 0.26, sp: -0.31 },
  { w: [0.77, -0.44, 1.00] as const, k: 2.97, a: 0.08, b: 0.44, sp: 0.58 },
  { w: [-0.91, -0.68, 0.52] as const, k: 4.60, a: 0.00, b: 0.26, sp: -0.80 },
];

export type HerModel = {
  HUBS: any[]; EDGES: any[]; MOTES: any[]; PULSES: any[]
  HUB_N: number; groups: number
  /** Unused since the recorders above; kept so a cached model built by an
   *  older bundle still has the shape this one expects. */
  buckets: (Path2D | null)[]
  /** sin/cos of each octave's phase at each mark, four per mark, interleaved. */
  MS: Float32Array; MC: Float32Array
  HS: Float32Array; HC: Float32Array
  /** Each mark's distance from her centre. Fixed: she turns at projection. */
  MR: Float32Array
  /** Per-mark blast velocity, xyz interleaved, and its magnitude. */
  MD: Float32Array; HD: Float32Array; MDL: Float32Array; HDL: Float32Array
  /** A fixed shuffle of the members, 0..1: who moves first and comes home first. */
  HO: Float32Array
}
/** Where a detached group has gone. k is how far out, 0 is home. */
export type Xform = { k: number; tx: number; ty: number; sx?: number; sy?: number; burst?: number }
export type DrawOpts = {
  cx: number; cy: number; R: number
  rot?: number; t?: number
  mine?: number
  litOf?: (group: number) => number
  xformOf?: (group: number) => Xform | null
  power?: number
  paper?: string
  /** Three five-step ink ladders, near to far: [neutral, cool, warm]. Omit for
   *  the printed page's black / indigo / gold. The dashboard passes ladders
   *  derived from whichever ground it is printed on, so the same cluster is
   *  cut into cream on paper and into cream-on-umber on the plate. */
  ramp?: string[][]
  /** The two bloom colours as 'r,g,b', warm then cool. Omit for the page's. */
  bloom?: [string, string]
  /** The colour the signals running her connections are drawn in. Defaults to
   *  the middle step of the warm ladder. */
  pulse?: string

  /* --- LIVE DEFORMATION ---------------------------------------------------
     Everything below is what makes her a body rather than a picture: the
     visualiser, the tap ripple, the supernova, a poke at a point, thinking,
     speaking, a heartbeat. All of it is analytic — each mark's own normalised
     radius and screen offset decide how far it moves — so there is no
     per-effect geometry and no second model. */

  /** Expanding rings in NORMALISED radius. `r` is where the crest is (0 at her
   *  centre, 1 at her limb, and beyond 1 it has left her), `amp` how far marks
   *  are pushed along their own radius, `w` how wide the crest is. */
  rings?: { r: number; amp: number; w: number }[]
  /** A uniform outward push, 0..1 of her radius. */
  burst?: number
  /**
   * The surface ERUPTS: an outward push weighted by a stable per-mark hash and
   * by a slow travelling wave, so peaks rise unevenly and in the same places
   * each time. This is the shader bodies' uSpike, and it is what a click, a
   * beat and a supernova actually look like on them.
   */
  spike?: number
  /** Turns the peaks over, so a held spike churns instead of standing still. */
  churn?: number
  /**
   * The furthest any mark may be thrown, as a fraction of her radius.
   *
   * Two channels at their peaks on the same mark can add up to far more than
   * either was designed for, and the mark then leaves the canvas and is cut off
   * against its edge -- which is visible as a straight line where a body should
   * curve. A ceiling here means the effects can be as strong as they should be
   * without any combination of them ever being able to reach the edge.
   */
  clampPush?: number
  /** Whiten and brighten everything, 0..1. The flash at the front of a burst. */
  flash?: number
  /**
   * How much light she gives off, 1 being her resting amount. The bloom sprites
   * her members carry grow and brighten with it.
   *
   * This is the ONLY glow. There is no blurred second pass over the body: a
   * full-surface `ctx.filter` blur costs more per frame than all eight thousand
   * marks put together, and buying a halo with it is what made her lag.
   */
  glow?: number
  /** Per-mark random displacement in pixels. Treble shimmer, and the surge
   *  while she is thinking. */
  jitter?: number
  /**
   * Turn her over, in radians about the screen's horizontal axis. Her own spin
   * is about the vertical one; without this, dragging up and down on her did
   * nothing at all, because there was no second axis to drag around.
   */
  tilt?: number
  /** The whole body leans toward a point on screen, in units of her radius.
   *  Cursor gravity and gaze. */
  lean?: { x: number; y: number }
  /** Squash along y and stretch along x, -1..1. Her breath and her heartbeat. */
  squash?: number
  /** Extra brightness on the marks nearest the equator, 0..1. She speaks. */
  equator?: number
  /** Satellites outside her limb: how many, and where they are in their orbit. */
  moons?: { n: number; phase: number; dist: number }
  /** Draw the signal trails as short streaks instead of dots. */
  trails?: number
  /**
   * How hard she is running INSIDE, 0 at rest and 1 the instant something hits
   * her. Signals race and brighten, connections light up, and the core burns
   * through. This is the channel that stops a reaction from being a picture
   * of her being stretched.
   */
  charge?: number
  /** The core burning, 0..1, independent of the surface. */
  core?: number
  /**
   * THE SIGNALS' OWN CLOCK, in seconds, accumulated by the caller.
   *
   * A signal used to sit at `t * sp * (1 + charge * 3.2)`, which is the exact
   * `t x rate` teleport this file warns about for the swell: the moment
   * `charge` changed, every signal on every connection jumped by
   * `t * sp * 3.2 * dCharge` -- a shift that GROWS WITH THE SESSION, so after
   * ten minutes any change of pace scattered them to new random points. It was
   * worst in the one state that changes charge continuously, which is her
   * thinking. Advance this by `dt * (1 + charge * 3.2)` a frame instead and
   * the same speed-up re-paces them without ever moving one.
   */
  pulseT?: number

  /* --- THE LIQUID ---------------------------------------------------------
     Her surface is a drifting three-dimensional noise field. `liquid` is how
     deep it runs as a fraction of her radius.

     AT REST IT IS ZERO. It used to sit at 0.20, which meant her silhouette was
     permanently lumpy: a fifth of her radius of standing swell that never went
     anywhere and read, correctly, as a sphere that could not hold its own
     shape. What that swell was actually BUYING was not movement but LIGHT --
     the `moved > 0` term below, which is the only shading a body with no
     lighting model has. So the light is now taken directly off the field by
     `sheen`, at rest she is a true sphere, and `liquid` is what a REACTION
     does to her. */
  liquid?: number
  /**
   * The living field, taken as LIGHT instead of as displacement, 0..1.
   *
   * The same value that would have pushed a mark outward instead moves it up
   * and down its own ink ladder, so light drifts across a body that is not
   * changing shape. This is what keeps her alive at rest without deforming
   * her, and it costs nothing: the field is already computed for the mark.
   */
  sheen?: number
  /**
   * How fast the field drifts, 1 being her resting pace. Only consulted when the
   * caller does NOT keep the phases itself; a caller that animates `flow` MUST
   * pass `phase`/`phase2` instead, or every change of pace will teleport the
   * field rather than re-pace it.
   */
  flow?: number
  /**
   * The four octave phases of the resting swell, in radians, accumulated by the
   * caller. Advance each by `dt * OCT[k].sp * flow` a frame.
   */
  phase?: number[]
  /** The same for the eruption field. Jump these to re-shape it. */
  phase2?: number[]
  /**
   * A SECOND field, on its own phase, that only ever pushes outward. This is
   * the reaction: on a touch its phase jumps to a new shape while its amplitude
   * is still nothing, and then it swells and sinks. The shape is therefore
   * different every time and it never snaps into place.
   */
  erupt?: number
  /** Advance to jump the eruption field onto a new shape. Any number. */
  eruptSeed?: number
  /** 0 smooth swells, 1 ridged lumps. What a detonation looks like. */
  ridge?: number
  /**
   * SHE COMES APART, in her own units. Each mark leaves along a fixed heading of
   * its own that has nothing to do with where it sits, so the shell stops being
   * a shell instead of becoming a bigger one. Zero puts every mark back exactly
   * where it started, so re-forming needs no state at all.
   */
  scatter?: number
  /**
   * The MEMBERS' own blast, kept separate from the dust's so the stars can be
   * thrown further and come home sooner. They have to arrive first: there is
   * nothing to draw a constellation between until they have.
   */
  scatterHub?: number
  /**
   * How far through the members' return we are, 0 all still out and 1 all home.
   * Each member has its own place in the queue (`HO`), so this walks them home a
   * few at a time and a connection can only exist once BOTH of its ends have
   * landed. That is what makes the web get BUILT rather than faded in.
   */
  hubHome?: number
  /**
   * Every member thrown on its own heading at its own moment. `age` is seconds
   * since the blow; each member's own moment is staggered off its place in the
   * queue, so the lines whip about instead of the web breathing as one.
   */
  jolt?: { amp: number; age: number; dx?: number; dy?: number; dz?: number }
  /**
   * How much of her to draw, 1 being all of it.
   *
   * Below 1 the SMALLEST marks are dropped first, which are the farthest and
   * faintest, so she thins from the parts nobody is looking at rather than
   * losing density evenly. The caller drives this from the frame rate it is
   * actually achieving, so a machine that can hold the display's pace draws
   * every one of her eleven thousand marks and one that cannot loses the marks
   * it was never going to show properly anyway.
   */
  detail?: number
}
export type BuildOpts = {
  seed?: number; groups?: number; hubs?: number
  interior?: number; limb?: number; pulses?: number; mineShare?: number
  /** Share of marks drawn in HER colour rather than the structural ink. The
   *  printed page wants a tenth; on a dark ground the structure is near-white,
   *  so a tenth makes the chosen colour invisible. */
  warmShare?: number
  /** Share drawn in the cool ink. A minority accent either way. */
  coolShare?: number
}


/* Reused between frames and between bodies: the displaced members. Allocating
   five arrays a frame would be five garbage collections a second. */
const SCRATCH: {
  x?: Float32Array; y?: Float32Array; z?: Float32Array; k?: Float32Array
  p?: Float32Array; b?: Float32Array; a?: Float32Array; f?: Float32Array
} = {};

export const TAU = Math.PI * 2;
export const clamp = (v: number, a: number, b: number) => v < a ? a : v > b ? b : v;
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const seedRnd = (s: number) => () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;

/* Five inks per hue, near to far. Nothing is ever drawn between two of these. */
export const INK  = ['#0B0B0A', '#242229', '#413D44', '#6A645E', '#98917F'];
export const COOL = ['#0C1020', '#1C2138', '#3A3E52', '#5F6270', '#8B8C95'];
export const GOLD = ['#6B3F04', '#8C580B', '#AA7415', '#C29133', '#D2AC63'];
export const RAMP = [INK, COOL, GOLD];

/* A bloom is only ever warm or cool, never neutral: a grey bloom over cream is
   the halo again, but a coloured one reads as light because it shifts hue
   rather than value. */
function bloomSprite(rgb: string) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const gd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gd.addColorStop(0.00, 'rgba(' + rgb + ',0.30)');
  gd.addColorStop(0.30, 'rgba(' + rgb + ',0.11)');
  gd.addColorStop(1.00, 'rgba(' + rgb + ',0)');
  g.fillStyle = gd; g.fillRect(0, 0, 64, 64);
  return c;
}
/* Sprites are cached by colour pair rather than built once, because the
   dashboard changes ground at runtime and a bloom baked for cream paper is the
   wrong light on a dark plate. Two entries is the realistic ceiling. */
const BLOOM = new Map<string, HTMLCanvasElement[]>();
const blooms = (pair?: [string, string]) => {
  const warm = pair ? pair[0] : '186,112,20';
  const cool = pair ? pair[1] : '52,64,112';
  const key = warm + '|' + cool;
  let v = BLOOM.get(key);
  if (!v) {
    v = [bloomSprite(warm), bloomSprite(cool)];
    BLOOM.set(key, v);
    /* "Two entries is the realistic ceiling" was an assumption, not a rule,
       and dragging a colour picker mints a pair per pointermove. Nothing here
       is ever needed again once the ink has moved on. */
    while (BLOOM.size > 4) {
      const oldest = BLOOM.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      BLOOM.delete(oldest);
    }
  }
  return v;
};

/**
 * REWIRE HER: the same members, joined a different way.
 *
 * A detonation that puts every mark back exactly where it started is a loop, not
 * an event. This picks a NEW web from the same members -- each one reaching for
 * a different two or three of its neighbours -- so that when she draws herself
 * back together she is not the shape she was. It is meant to be called at the
 * moment everything is dispersed and the old web has burned out, so the change
 * itself is never seen; what is seen is a new set of constellations striking in
 * as she gathers.
 *
 * The members do not move. Only what joins them does, which is the whole of what
 * anyone reads as her shape.
 */
export function rewire(M: HerModel, seed: number) {
  const gr = seedRnd(seed | 0 || 1);
  const HUBS = M.HUBS, HUB_N = M.HUB_N;
  const E: any[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < HUB_N; i++) {
    const near: [number, number][] = [];
    for (let j = 0; j < HUB_N; j++) {
      if (j === i) continue;
      const dx = HUBS[i].x - HUBS[j].x, dy = HUBS[i].y - HUBS[j].y, dz = HUBS[i].z - HUBS[j].z;
      near.push([dx * dx + dy * dy + dz * dz, j]);
    }
    near.sort((a, b) => a[0] - b[0]);
    // Drawn from the nearest SIX rather than always the nearest two or three, so
    // a rewiring is a different web and not a redraw of the same one.
    const k = gr() < 0.42 ? 3 : 2;
    const pool = [0, 1, 2, 3, 4, 5];
    for (let q = pool.length - 1; q > 0; q--) { const r = (gr() * (q + 1)) | 0; const t2 = pool[q]; pool[q] = pool[r]; pool[r] = t2; }
    for (let n = 0; n < k; n++) {
      const pick = near[pool[n]];
      if (!pick) continue;
      const j = pick[1];
      const key = i < j ? i + ':' + j : j + ':' + i;
      if (seen.has(key)) continue;
      const len = Math.sqrt(pick[0]);
      if (len > 0.62) continue;
      seen.add(key);
      const A = HUBS[i], B = HUBS[j];
      const mx = (A.x + B.x) * 0.5, my = (A.y + B.y) * 0.5, mz = (A.z + B.z) * 0.5;
      const bow = 1 + 0.10 * len;
      E.push({
        a: i, b: j, len,
        cx: mx * bow, cy: my * bow, cz: mz * bow,
        own: A.own === B.own ? A.own : -1,
      });
    }
  }
  if (!E.length) return;
  M.EDGES.length = 0;
  for (const e of E) M.EDGES.push(e);
  // every signal is re-homed onto a connection that exists
  for (let i = 0; i < M.PULSES.length; i++) M.PULSES[i].e = (gr() * E.length) | 0;
}

/* ---------------------------------------------------------------------------
   BUILD
   --------------------------------------------------------------------------- */
export function build(opts?: BuildOpts): HerModel {
  const o = Object.assign({
    seed: 90210, groups: 24, hubs: 78, interior: 6400, limb: 3600,
    pulses: 88, mineShare: 0.48, warmShare: 0.10, coolShare: 0.035,
  }, opts);
  // one roll, three outcomes: structure, her colour, the cool accent
  const hueOf = () => { const r = gr(); return r < o.warmShare ? 2 : r < o.warmShare + o.coolShare ? 1 : 0; };

  const gr = seedRnd(o.seed);
  const HUB_N = o.hubs;
  const G = o.groups;

  // Uniform through the volume at bias 1/3. Above that the middle crowds,
  // which is what a cluster does.
  function ball(bias: number) {
    const rr = Math.pow(gr(), bias);
    const th = gr() * TAU;
    const ph = Math.acos(2 * gr() - 1);
    const sp = Math.sin(ph);
    return { x: sp * Math.cos(th) * rr, y: Math.cos(ph) * rr, z: sp * Math.sin(th) * rr, r: rr };
  }
  const mine = () => gr() < o.mineShare ? -1 : (gr() * G) | 0;

  /* --- the members ------------------------------------------------------- */
  const HUBS = Array.from({ length: HUB_N }, (_, i) => {
    // pulled toward the middle, so she has a core. Spread evenly by volume the
    // members peak at mid radius and she reads faintly hollow.
    const q = ball(0.58);
    return {
      x: q.x, y: q.y, z: q.z, r: q.r,
      // Mostly ink and gold. A fifth of the members glowing indigo, at the
      // size these blooms are, stained the whole cluster navy.
      hue: gr() < Math.max(0.40, o.warmShare * 2.2) ? 2 : (gr() < 0.90 ? 0 : 1),
      m: 0.42 + Math.pow(gr(), 1.7) * 1.05,
      ang: gr() * Math.PI,
      sq: 0.30 + gr() * 0.44,
      disc: gr() < 0.20,
      own: i < Math.round(HUB_N * 0.2) ? -1 : (gr() * G) | 0,
    };
  });

  /* --- what joins them --------------------------------------------------- */
  // Each member reaches for its two or three nearest neighbours. Nothing else
  // decides the web: the shape comes out of proximity, the way both a cosmic
  // filament and a dendritic field do.
  const EDGES: any[] = [];
  {
    const seen = new Set();
    for (let i = 0; i < HUB_N; i++) {
      const near = [];
      for (let j = 0; j < HUB_N; j++) {
        if (j === i) continue;
        const dx = HUBS[i].x - HUBS[j].x, dy = HUBS[i].y - HUBS[j].y, dz = HUBS[i].z - HUBS[j].z;
        near.push([dx * dx + dy * dy + dz * dz, j]);
      }
      near.sort((a, b) => a[0] - b[0]);
      const k = gr() < 0.42 ? 3 : 2;
      for (let n = 0; n < k; n++) {
        const j = near[n][1];
        const key = i < j ? i + ':' + j : j + ':' + i;
        if (seen.has(key)) continue;
        const len = Math.sqrt(near[n][0]);
        // An isolated member reaching right across her draws a chord over the
        // whole disc, and a handful of those read as scribble rather than as
        // a web. Past this distance the member simply stays unattached.
        if (len > 0.62) continue;
        seen.add(key);
        const A = HUBS[i], B = HUBS[j];
        // a bowed control point, because a ruled line between two live things
        // looks like wiring and not like growth
        EDGES.push({
          a: i, b: j, len,
          cx: (A.x + B.x) / 2 + (gr() - 0.5) * len * 0.42,
          cy: (A.y + B.y) / 2 + (gr() - 0.5) * len * 0.42,
          cz: (A.z + B.z) / 2 + (gr() - 0.5) * len * 0.42,
          own: A.own,
        });
      }
    }
  }

  /* --- every small mark she is made of ----------------------------------- */
  const MOTES: any[] = [];
  // beaded along each connection, baked in object space once
  for (const e of EDGES) {
    const A = HUBS[e.a], B = HUBS[e.b];
    const n = Math.max(5, Math.round(e.len * 52));
    for (let i = 1; i < n; i++) {
      const t = i / n, u = 1 - t;
      const w0 = u * u, w1 = 2 * u * t, w2 = t * t;
      const j = e.len * 0.06;
      MOTES.push({
        x: w0 * A.x + w1 * e.cx + w2 * B.x + (gr() - 0.5) * j,
        y: w0 * A.y + w1 * e.cy + w2 * B.y + (gr() - 0.5) * j,
        z: w0 * A.z + w1 * e.cz + w2 * B.z + (gr() - 0.5) * j,
        s: 0.30 + Math.pow(gr(), 2.0) * 0.72,
        hue: hueOf(),
        own: e.own,
      });
    }
  }
  // The interior is not a uniform fog. Most of it BELONGS to something: a
  // swarm around one member, or the envelope of one connection. That is what
  // puts lumps and voids in her, and lumps and voids are the entire difference
  // between a cluster and a ball of spray.
  const gauss = () => (gr() + gr() + gr() - 1.5) * 2;
  for (let i = 0; i < o.interior; i++) {
    const roll = gr();
    let x: number, y: number, z: number, own: number;
    if (roll < 0.50) {                            // satellites of one member
      const h = HUBS[(gr() * HUB_N) | 0];
      const sd = 0.028 + h.m * 0.052;
      x = h.x + gauss() * sd; y = h.y + gauss() * sd; z = h.z + gauss() * sd;
      own = h.own;
    } else if (roll < 0.74 && EDGES.length) {     // the envelope of a connection
      const e = EDGES[(gr() * EDGES.length) | 0];
      const A = HUBS[e.a], B = HUBS[e.b];
      const u = gr(), v = 1 - u, sd = e.len * 0.10;
      const w0 = v * v, w1 = 2 * v * u, w2 = u * u;
      x = w0 * A.x + w1 * e.cx + w2 * B.x + gauss() * sd;
      y = w0 * A.y + w1 * e.cy + w2 * B.y + gauss() * sd;
      z = w0 * A.z + w1 * e.cz + w2 * B.z + gauss() * sd;
      own = e.own;
    } else {                                      // the diffuse remainder
      const q = ball(0.5);
      x = q.x; y = q.y; z = q.z;
      own = mine();
    }
    const d2 = x * x + y * y + z * z;             // nothing escapes her surface
    if (d2 > 1) { const k = 0.995 / Math.sqrt(d2); x *= k; y *= k; z *= k; }
    MOTES.push({ x, y, z, own, s: 0.26 + Math.pow(gr(), 2.6) * 0.74, hue: hueOf() });
  }
  // The limb, which is what actually draws the sphere. Its density is uneven
  // around the circumference, because a rim of even thickness reads as a
  // stroked circle and she is not a stroked circle.
  for (let i = 0; i < o.limb; i++) {
    const rr = 0.885 + Math.pow(gr(), 0.65) * 0.115;
    const th = gr() * TAU, ph = Math.acos(2 * gr() - 1), sp = Math.sin(ph);
    if (gr() > 0.34 + 0.66 * (0.5 + 0.5 * Math.sin(th * 3 + ph * 2))) continue;
    MOTES.push({
      x: sp * Math.cos(th) * rr, y: Math.cos(ph) * rr, z: sp * Math.sin(th) * rr,
      s: 0.24 + Math.pow(gr(), 2.8) * 0.60,
      hue: gr() < 0.95 ? 0 : 1,
      own: mine(),
    });
  }

  // Signals running the connections. A finished web is not a still picture
  // of a web.
  const PULSES = Array.from({ length: o.pulses }, () => ({
    e: (gr() * EDGES.length) | 0,
    ph: gr(), sp: 0.10 + gr() * 0.30, dir: gr() < 0.5 ? -1 : 1,
  }));

  /* --- the liquid basis, once ------------------------------------------- */
  const basis = (pts: { x: number; y: number; z: number }[]) => {
    const S = new Float32Array(pts.length * 4);
    const C = new Float32Array(pts.length * 4);
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i];
      for (let k = 0; k < 4; k++) {
        const O = OCT[k];
        const d = (q.x * O.w[0] + q.y * O.w[1] + q.z * O.w[2]) * O.k;
        S[i * 4 + k] = Math.sin(d);
        C[i * 4 + k] = Math.cos(d);
      }
    }
    return [S, C] as const;
  };
  const [MS, MC] = basis(MOTES);
  const [HS, HC] = basis(HUBS);
  const MR = new Float32Array(MOTES.length);
  for (let i = 0; i < MOTES.length; i++) {
    const q = MOTES[i];
    MR[i] = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z);
  }

  /*
     BLAST VELOCITIES.

     The last two attempts at this failed for the same reason and it is worth
     writing down: adding a fixed offset in a uniformly random direction is a
     CONVOLUTION WITH A BALL, and convolving a sphere with a ball gives a
     slightly larger, slightly blurrier sphere. It cannot ever stop being a
     sphere, however large the offset, which is why she kept coming apart into
     another sphere. Half the marks were also being sent inward, which cancels.

     An explosion is not that. It is OUTWARD, and its speeds vary enormously:
     that variance is the entire effect, because a shell whose points leave at
     wildly different speeds is a thinning cloud with no edge within a fraction
     of a second, while a shell whose points all leave at one speed is a bigger
     shell. `pow(r, 3)` on a long tail means most marks drift and a few are gone
     immediately, which is what an explosion looks like.

     A tangential share stops it being purely radial, so the web tears sideways
     as well as opening out.
  */
  const blast = (n: number, pts: { x: number; y: number; z: number }[]) => {
    const D = new Float32Array(n * 3), L = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const q = pts[i];
      const r = Math.hypot(q.x, q.y, q.z) || 1;
      const th = gr() * TAU, ph = Math.acos(2 * gr() - 1), sp = Math.sin(ph);
      /* A QUARTER OUTWARD AT MOST. A radial blast is the one thing guaranteed
         to preserve a shell -- push every point of a sphere along its own radius
         and it is still a sphere -- so the heading is very nearly free, with
         only enough outward bias to stop the middle staying crowded. */
      const rad = 0.10 + gr() * 0.22;
      const tan = 1 - rad;
      let vx = q.x / r * rad + sp * Math.cos(th) * tan;
      let vy = q.y / r * rad + Math.cos(ph) * tan;
      let vz = q.z / r * rad + sp * Math.sin(th) * tan;
      const vl = Math.hypot(vx, vy, vz) || 1;
      /* EVERY speck moves a long way, not a lucky few. A distribution bunched
         at nothing leaves the body's shape intact with a halo round it, which is
         exactly what kept reading as a sphere. */
      const speed = 0.25 + Math.pow(gr(), 1.8) * 2.2;
      vx = vx / vl * speed; vy = vy / vl * speed; vz = vz / vl * speed;
      D[i * 3] = vx; D[i * 3 + 1] = vy; D[i * 3 + 2] = vz;
      L[i] = speed;
    }
    return [D, L] as const;
  };
  const [MD, MDL] = blast(MOTES.length, MOTES);
  const [HD, HDL] = blast(HUB_N, HUBS);
  /* Their turn order, shuffled so it has nothing to do with where they sit --
     stars arriving from all over her at once, rather than a front sweeping
     across. */
  const HO = new Float32Array(HUB_N);
  { const idx = Array.from({ length: HUB_N }, (_, i) => i);
    for (let q = HUB_N - 1; q > 0; q--) { const r = (gr() * (q + 1)) | 0; const t2 = idx[q]; idx[q] = idx[r]; idx[r] = t2; }
    for (let q = 0; q < HUB_N; q++) HO[idx[q]] = HUB_N > 1 ? q / (HUB_N - 1) : 0; }

  return { HUBS, EDGES, MOTES, PULSES, HUB_N, groups: G,
           MS, MC, HS, HC, MR, MD, HD, MDL, HDL, HO,
           buckets: new Array(15).fill(null) };
}

/* ---------------------------------------------------------------------------
   DRAW

   o = {
     cx, cy, R      where and how big
     rot, t         turn, and seconds for the signals
     mine           how lit the marks that belong to no group are (0..1)
     litOf(own)     0 hides a group, 1 is settled, above 1 flares
     xformOf(own)   null, or {tx, ty, k, sx, sy, burst} to send that group away
     power          share of connections carrying a signal (0..1)
     paper          the page colour, for the bare cores
   }
   --------------------------------------------------------------------------- */
/* --- THE RECORDERS ---------------------------------------------------------
   Every mark she is made of used to go into a Path2D: fifteen for the marks,
   five for the connections, seventy-five each for the hoops and the discs, one
   for the bare cores -- all minted fresh every frame and dropped at its end.
   Chromium books a Path2D's native storage against the JavaScript heap and
   collects it in time; Firefox does not, so on the public site and on the
   dashboard's cluster body the browser's memory climbed for as long as she was
   on screen and came back down only when the tab was hidden long enough for a
   collection to run. Reported as "RAM grows with the sphere open in Firefox,
   fixes itself somewhat if I minimise".

   Nothing is allocated per frame now. Each pass RECORDS what it would have put
   in a path -- a few numbers per mark, in one typed array per bucket that lives
   for the life of the tab and grows only when she has more marks than it has
   ever held -- and then REPLAYS each bucket straight onto the context with
   beginPath / arc / rect / moveTo / lineTo, which allocate nothing at all. Same
   batches, same order, same picture; the only thing that changed is where the
   numbers wait between being computed and being drawn. */
type Rec = { a: Float32Array; n: number };
const REC: Record<string, Rec[]> = {};
/** `count` recorders under `key`, each holding `stride` floats per entry,
 *  emptied for this frame. Allocates only the first time a key or a slot is
 *  seen; after that it is a reset of `count` integers. */
function recorders(key: string, count: number, stride: number, cap: number): Rec[] {
  let list = REC[key];
  if (!list) list = REC[key] = [];
  while (list.length < count) list.push({ a: new Float32Array(cap * stride), n: 0 });
  for (let i = 0; i < count; i++) list[i].n = 0;
  return list;
}
/** Room for one more entry of `stride` floats; doubles on the rare frame she
 *  outgrows a buffer, which is the only allocation left in the whole draw. */
function room(r: Rec, stride: number) {
  if (r.n + stride > r.a.length) {
    const b = new Float32Array(Math.max(r.a.length * 2, stride * 64));
    b.set(r.a); r.a = b;
  }
}

export function draw(ctx: CanvasRenderingContext2D, M: HerModel, o: DrawOpts) {
  const { cx, cy, R } = o;
  const rot = o.rot || 0, t = o.t || 0;
  const mine = o.mine == null ? 1 : o.mine;
  const litOf = o.litOf || (() => 1);
  const xformOf = o.xformOf || (() => null);
  const paper = o.paper || '#EDE6D8';
  // The three ink ladders she is cut with. RAMP is the printed page's; the
  // dashboard hands over ladders derived from its own ground.
  const RM = o.ramp && o.ramp.length === 3 ? o.ramp : RAMP;
  const NEUTRAL = RM[0];
  const ca = Math.cos(rot), sa = Math.sin(rot);
  const PZ = 0.16;                        // how much perspective, kept slight
  const tilt = clamp(o.tilt || 0, -1.35, 1.35);
  const til = tilt !== 0;
  const ct = Math.cos(tilt), st = Math.sin(tilt);

  /* THE PROJECTION, in one place.
     It used to be copied at six sites, which is why she could only ever be
     turned about one axis: adding a second would have meant editing all six and
     getting all six right. Scratch numbers rather than a returned object,
     because this runs eight thousand times a frame and an allocation per mark
     is a garbage collection per second. */
  let _X = 0, _Y = 0, _D = 0, _F = 1;
  const proj = (x: number, y: number, z: number) => {
    let yy = y, zz = z;
    if (til) { yy = y * ct - z * st; zz = y * st + z * ct; }
    const gz = x * sa + zz * ca;
    const gx = x * ca - zz * sa;
    _F = 1 / (1 + gz * PZ);
    _D = (gz + 1) * 0.5;
    _X = cx + gx * R * _F;
    _Y = cy + yy * R * _F;
  };

  /* --- the live deformation, resolved once per frame --------------------- */
  const rings = o.rings && o.rings.length ? o.rings : null;
  const burst = o.burst || 0;
  const spike = o.spike || 0;
  const churn = o.churn || 0;
  const capPush = o.clampPush == null ? 0.85 : o.clampPush;
  const charge = clamp(o.charge || 0, 0, 2);
  const core = clamp(o.core || 0, 0, 1.5);

  /* --- the liquid, resolved once a frame -------------------------------- */
  // DEFAULTS MATCH THE DOCUMENTED INTENT ABOVE: at rest she is a TRUE SPHERE.
  // A caller that omits `liquid` gets none (no idle surface deformation -- the
  // ugly wobble the public pages had), and gets `sheen` instead so she is still
  // alive at rest (the field taken as light, not as displacement). Reaction
  // callers (kit/Cluster) pass their own eased `liquid`/`sheen` and are wholly
  // unaffected by these defaults.
  const liquid = o.liquid == null ? 0 : Math.max(0, o.liquid);
  const sheen = o.sheen == null ? 0.34 : Math.max(0, o.sheen);
  const pulseT = o.pulseT == null ? t : o.pulseT;
  const scatter = Math.max(0, o.scatter || 0);
  const scatterHub = o.scatterHub == null ? scatter : Math.max(0, o.scatterHub);
  const hubHome = o.hubHome == null ? 1 : clamp(o.hubHome, 0, 1);
  const jolt = o.jolt && o.jolt.amp > 0.001 ? o.jolt : null;
  const jd: [number, number, number] | null = jolt && jolt.dx != null
    ? [jolt.dx, jolt.dy || 0, jolt.dz || 0] : null;
  // 0.45px is where a mark stops being a mark; the caller can raise it.
  const minS = 0.45 + (1 - clamp(o.detail == null ? 1 : o.detail, 0.30, 1)) * 1.15;
  const erupt = Math.max(0, o.erupt || 0);
  const ridge = clamp(o.ridge || 0, 0, 1);
  const flow = o.flow == null ? 1 : o.flow;
  const PH = o.phase, PH2 = o.phase2;
  // eight trig calls for eleven thousand marks
  const pC = [0, 0, 0, 0], pS = [0, 0, 0, 0], qC = [0, 0, 0, 0], qS = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    // A caller that keeps its own phase gets it used verbatim. The `t * rate`
    // fallback is for a still or slowly-drifting body that never changes pace.
    const ph = PH ? PH[k] : t * OCT[k].sp * flow;
    pC[k] = Math.cos(ph); pS[k] = Math.sin(ph);
    const qh = PH2 ? PH2[k]
      : t * OCT[k].sp * 1.45 * flow + (o.eruptSeed || 0) * (1.7 + k * 2.3);
    qC[k] = Math.cos(qh); qS[k] = Math.sin(qh);
  }
  const A0 = OCT[0].a, A1 = OCT[1].a, A2 = OCT[2].a, A3 = OCT[3].a;
  const B0 = OCT[0].b, B1 = OCT[1].b, B2b = OCT[2].b, B3 = OCT[3].b;

  /** The living field at mark `i` of the array pair (S, C). -1..1. */
  const swell = (S: Float32Array, C: Float32Array, i: number): number => {
    const j = i * 4;
    return A0 * (S[j] * pC[0] + C[j] * pS[0])
      + A1 * (S[j + 1] * pC[1] + C[j + 1] * pS[1])
      + A2 * (S[j + 2] * pC[2] + C[j + 2] * pS[2])
      + A3 * (S[j + 3] * pC[3] + C[j + 3] * pS[3]);
  };
  /** The eruption field at the same mark, outward only. 0..~1. */
  const gush = (S: Float32Array, C: Float32Array, i: number): number => {
    const j = i * 4;
    const n = B0 * (S[j] * qC[0] + C[j] * qS[0])
      + B1 * (S[j + 1] * qC[1] + C[j + 1] * qS[1])
      + B2b * (S[j + 2] * qC[2] + C[j + 2] * qS[2])
      + B3 * (S[j + 3] * qC[3] + C[j + 3] * qS[3]);
    // Smooth swells, or -- as a detonation -- the ridged lumps the shader's
    // terrain makes out of `1 - abs(noise)` squared.
    if (ridge > 0.01) {
      const r = 1 - Math.abs(n) * 1.35;
      const rr = r > 0 ? r * r : 0;
      return n > 0 ? n * (1 - ridge) + rr * ridge : rr * ridge;
    }
    return n > 0 ? n : 0;
  };
  const flash = clamp(o.flash || 0, 0, 1);
  const jit = o.jitter || 0;
  const lean = o.lean;
  const squash = clamp(o.squash || 0, -0.6, 0.6);
  const equator = clamp(o.equator || 0, 0, 1);
  // She is never still: the liquid is always running, so this is always true.
  // It is written out anyway because the flags still decide which of the
  // OTHER, more expensive, channels get evaluated per mark.
  const anyWarp = true;

  /* A stable value in -1..1 for a point in her, turning slowly with `churn`.
     Three cheap sines rather than a noise texture: at eight thousand marks a
     frame this has to cost almost nothing, and the eye only needs the peaks to
     be uneven and to move coherently. */
  const bump = (x: number, y: number, z: number) => {
    const a1 = Math.sin(x * 4.7 + y * 2.3 + churn);
    const a2 = Math.sin(y * 5.9 - z * 3.1 + churn * 1.31);
    const a3 = Math.sin(z * 4.1 + x * 3.7 - churn * 0.77);
    return (a1 + a2 + a3) * 0.3333;
  };

  /** How far along its own radius a mark is pushed. Rings are a wave in
   *  radius; a burst is uniform; a spike erupts by direction. */
  const push = (dn: number, x0: number, y0: number, z0: number): number => {
    let d = burst * 0.42;
    if (spike) {
      // weighted toward the surface, because that is where a skin breaks
      d += spike * 0.30 * (0.35 + dn * 0.65) * (0.55 + bump(x0, y0, z0) * 0.75);
    }
    if (rings) {
      for (let i = 0; i < rings.length; i++) {
        const g = rings[i];
        const xx = (dn - g.r) / (g.w || 0.18);
        if (xx > -3 && xx < 3) d += g.amp * Math.exp(-xx * xx) * 0.5;
      }
    }
    return d > capPush ? capPush : d < -0.55 ? -0.55 : d;
  };
  /** A crest is bright as well as displaced, whichever kind it is. */
  const litBoost = (dn: number, x0: number, y0: number, z0: number): number => {
    let b = 0;
    if (rings) {
      for (let i = 0; i < rings.length; i++) {
        const g = rings[i];
        const x = (dn - g.r) / (g.w || 0.18);
        if (x > -3 && x < 3) b += Math.abs(g.amp) * Math.exp(-x * x) * 2.4;
      }
    }
    return b;
  };
  /* Shimmer has to be stable per mark, or it reads as static rather than as
     shimmer. It used to be two sines per mark per frame -- sixteen thousand of
     them the moment a supernova switched chaos on. The liquid basis is already a
     stable per-mark value in -1..1, so the same sin(a+b) expansion gives the
     same wander for two multiply-adds and no trig at all. */
  const jbA = Math.cos(t * 6.2), jbB = Math.sin(t * 6.2);
  const jcA = Math.cos(t * 4.1), jcB = Math.sin(t * 4.1);

  // A mark must NOT scale with her. Tie it to R directly and every galaxy is a
  // blob by the time she is at full size. At this exponent a mark grows about a
  // third while she grows two and a half times, so getting bigger means
  // resolving MORE of her, which is what moving closer to a cluster does.
  const sc = R * 0.026 * Math.pow(50 / R, 0.48);
  const HS = R * Math.pow(56 / R, 0.42);  // the same restraint, for the members

  /* --- the members, displaced once -------------------------------------- */
  const HN = M.HUB_N;
  if (!SCRATCH.x || SCRATCH.x.length < HN) {
    SCRATCH.x = new Float32Array(HN); SCRATCH.y = new Float32Array(HN);
    SCRATCH.z = new Float32Array(HN); SCRATCH.k = new Float32Array(HN);
    SCRATCH.p = new Float32Array(HN);
  }
  const HX = SCRATCH.x!, HY = SCRATCH.y!, HZ = SCRATCH.z!, HK = SCRATCH.k!, HP = SCRATCH.p!;
  if (!SCRATCH.b || SCRATCH.b.length < HN) SCRATCH.b = new Float32Array(HN);
  if (!SCRATCH.a || SCRATCH.a.length < HN) SCRATCH.a = new Float32Array(HN);
  if (!SCRATCH.f || SCRATCH.f.length < HN) SCRATCH.f = new Float32Array(HN);
  const HB = SCRATCH.b!, HA = SCRATCH.a!, HF = SCRATCH.f!;
  for (let i = 0; i < HN; i++) {
    const h = M.HUBS[i];
    const dn = h.r || Math.sqrt(h.x * h.x + h.y * h.y + h.z * h.z);
    // the field ONCE: it is the displacement when she is reacting and the
    // light on her when she is not
    const fld = swell(M.HS, M.HC, i);
    HF[i] = fld;
    let d = liquid * fld * (0.52 + dn * 0.48);
    if (erupt) d += erupt * gush(M.HS, M.HC, i) * (0.26 + dn * 0.74);
    d += push(dn, h.x, h.y, h.z);
    if (d > capPush) d = capPush; else if (d < -0.55) d = -0.55;
    const k2 = 1 + d / (dn || 1);
    HK[i] = k2; HP[i] = d;
    let hx = h.x * k2, hy = h.y * k2, hz = h.z * k2;
    /* HOW FAR HOME THIS MEMBER IS. Its place in the queue decides when it comes
       back, over a window a fifth of the whole return, so they land a few at a
       time from all over her rather than all together. */
    const arrive = hubHome >= 1 ? 1
      : clamp((hubHome - M.HO[i] * 0.62) / 0.30, 0, 1);
    HA[i] = arrive;
    const j = i * 3;
    // its heading, as a unit: one bounded number then decides how far EVERY
    // member goes, which is what a member needs and a speck of dust does not
    const uinv = 1 / (M.HDL[i] || 1);
    const ux = M.HD[j] * uinv, uy = M.HD[j + 1] * uinv, uz = M.HD[j + 2] * uinv;
    const spread = 0.65 + M.HO[i] * 0.95;
    if (scatterHub && arrive < 1) {
      const out = scatterHub * spread * (1 - arrive);
      hx += ux * out; hy += uy * out; hz += uz * out;
      // thrown clear and no longer drawn; nothing joins it either
      HB[i] = out > 0.50 ? Math.max(0, 1 - (out - 0.50) / 0.80) : 1;
    } else HB[i] = 1;
    if (jolt) {
      /* ITS OWN MOMENT. Staggered by its place in the queue over a quarter of a
         second, so a touch runs THROUGH the web instead of inflating it, and no
         two members are ever at the same point of their own kick. */
      /* The ones you touched go first and hardest, and it travels round her
         from there: the delay is the member's place in the queue MINUS how
         directly it faces the point of contact, so the near side snaps before
         the far side has started. */
      const face = jd ? (h.x * jd[0] + h.y * jd[1] + h.z * jd[2]) / (dn || 1) : 0;
      const a2 = jolt.age - M.HO[i] * 0.20 - (1 - face) * 0.13;
      if (a2 > 0 && a2 < 1.4) {
        const e = (1 - Math.exp(-a2 * 34)) * Math.exp(-a2 * 4.2);
        const k3 = jolt.amp * e * (0.45 + M.HO[i] * 0.8 + Math.max(0, face) * 0.85);
        hx += ux * k3; hy += uy * k3; hz += uz * k3;
      }
    }
    if (squash) { hy *= 1 - squash; hx *= 1 + squash * 0.5; hz *= 1 + squash * 0.5; }
    HX[i] = hx; HY[i] = hy; HZ[i] = hz;
  }

  const B = blooms(o.bloom);
  /* A flash lifts marks up their own ladder, which reads as light without laying
     a pale wash over her (that would be the grey halo). CONTINUOUS, not a
     threshold: a step function moved every mark at the same instant, so a
     cooling supernova made the whole body jump a shade twice on its way down.
     Subtracted from the depth value, each mark crosses its own boundary at its
     own time and the population dithers itself. */
  const STEP = flash * 2.6;
  const litCache = new Float32Array(M.groups);
  const xfCache: (Xform | null)[] = new Array(M.groups);
  for (let g = 0; g < M.groups; g++) { litCache[g] = litOf(g); xfCache[g] = xformOf(g); }
  const LIT = (own: number) => own < 0 ? mine : litCache[own];
  const XF = (own: number) => own < 0 ? null : xfCache[own];
  // Nothing has been sent away on almost every frame there has ever been, and
  // asking per mark cost four closure calls across eleven thousand of them.
  let anyXF = false;
  for (let g = 0; g < M.groups; g++) if (xfCache[g] && xfCache[g]!.k > 0) { anyXF = true; break; }

  // A group that has been sent away keeps its internal shape and travels: the
  // marks hold their offsets from her centre, scaled, around the new point.
  function place(own: number, X: number, Y: number): [number, number] | null {
    const xf = XF(own);
    if (!xf || xf.k <= 0) return null;
    const dx = X - cx, dy = Y - cy;
    let px = xf.tx + dx * (xf.sx == null ? 1 : xf.sx);
    let py = xf.ty + dy * (xf.sy == null ? 1 : xf.sy);
    if (xf.burst) {
      const n = Math.hypot(dx, dy) || 1;
      px += dx / n * xf.burst; py += dy / n * xf.burst;
    }
    return [lerp(X, px, xf.k), lerp(Y, py, xf.k)];
  }

  /* --- pass one: the blooms, under everything ---------------------------- */
  // `glow` is a multiplier on both the size and the opacity of the sprites, so
  // a click or a supernova reads as her giving off more light rather than as a
  // blurred copy of her being faded in over the top.
  const gl = o.glow === undefined ? 1 : Math.max(0, o.glow);
  let lastAlpha = 1;
  if (gl > 0.02) for (let i = 0; i < M.HUB_N; i++) {
    const h = M.HUBS[i];
    if (h.hue === 0) continue;                       // ink members do not glow
    const L = LIT(h.own);
    if (L <= 0.04) continue;
    proj(HX[i], HY[i], HZ[i]);
    const d = _D;
    let X = _X, Y = _Y;
    const mv = anyXF && place(h.own, X, Y); if (mv) { X = mv[0]; Y = mv[1]; }
    // the sprite grows with the square root of the light, the way a real one
    // does, so a doubling reads as brighter rather than as twice as big
    const bs = HS * 0.10 * h.m * (0.55 + d * 0.7) * Math.min(L, 1.6)
      * Math.sqrt(Math.min(2.6, gl)) * (1 + Math.min(0.55, Math.max(0, HP[i])) * 1.1);
    // Quantised to sixteenths, and only written when it actually changes: this
    // was seventy-eight state changes a frame for a value the eye reads as one
    // of about five.
    const al = Math.round(Math.min(1, Math.min(1, L) * (0.34 + d * 0.5) * gl) * 16) / 16;
    if (al !== lastAlpha) { ctx.globalAlpha = al; lastAlpha = al; }
    if (al > 0.02) ctx.drawImage(B[h.hue === 2 ? 0 : 1], X - bs, Y - bs, bs * 2, bs * 2);
  }
  ctx.globalAlpha = 1;

  /* --- pass two: what joins them ----------------------------------------- */
  // Sampled along the bow rather than stroked corner to corner, and started
  // short of each member so a connection meets a ring instead of crossing it.
  // A connection whose two ends are in different groups STRETCHES when one of
  // them is sent away, which is what gives a probe its tether back to her.
  // five shades; a connection is five projected points, so ten floats
  const LN = recorders('lines', 5, 10, 512);
  for (let i = 0; i < M.EDGES.length; i++) {
    const e = M.EDGES[i];
    const A = M.HUBS[e.a], B2 = M.HUBS[e.b];
    /* A CONSTELLATION IS ONLY DRAWN BETWEEN TWO STARS THAT HAVE ARRIVED. This
       one line is the whole of "you can see it picking them": while everything
       is thrown clear there are no lines at all, and as members land the lines
       between the ones that have landed strike in, a few at a time. */
    const born = Math.min(HA[e.a], HA[e.b]) * Math.min(HB[e.a], HB[e.b]);
    if (born <= 0.02) continue;
    const L = Math.max(LIT(A.own), LIT(B2.own)) * (0.35 + born * 0.65);
    if (L <= 0.10) continue;
    // its ink comes from the depth of its midpoint, so a connection running
    // away from you is laid in a paler ink for its whole length
    // the bow is carried between its two ends, so the web stays glued to the
    // members while they ride the liquid
    const ka = HK[e.a], kb = HK[e.b], km = (ka + kb) * 0.5;
    const ecx = e.cx * km, ecy = e.cy * km, ecz = e.cz * km;
    const ax = HX[e.a], ay = HY[e.a], az = HZ[e.a];
    const bx = HX[e.b], by = HY[e.b], bz = HZ[e.b];
    const mz = 0.25 * az + 0.5 * ecz + 0.25 * bz;
    const mx = 0.25 * ax + 0.5 * ecx + 0.25 * bx;
    const my = 0.25 * ay + 0.5 * ecy + 0.25 * by;
    proj(mx, my, mz);
    const md = _D;
    // A crest crossing a connection lights the whole connection: this is the
    // web CONDUCTING, and it is most of what makes her look alive rather than
    // elastic. Measured at the midpoint, so a connection lights as the wave
    // reaches its middle and fades as it leaves.
    const mdn = Math.sqrt(mx * mx + my * my + mz * mz) || 1;
    // a connection is at its brightest the instant it strikes in
    const strike = born < 1 ? Math.exp(-Math.pow((born - 0.72) / 0.22, 2)) * 1.5 : 0;
    const hot = litBoost(mdn, mx, my, mz) * 0.6 + charge * 0.5 + strike;
    // one step paler than a member at the same depth, so the connections sit
    // behind the things they connect instead of drawing over them
    const sh = clamp(Math.round(1 + (1 - md) * 3 + (1 - Math.min(L, 1)) * 2.4 - hot * 2.4), 0, 4);
    const LR = LN[sh]; room(LR, 10);
    const LA = LR.a; let lo = LR.n;
    for (let n = 0; n <= 4; n++) {
      const u = 0.15 + n * 0.175, v = 1 - u;
      const w0 = v * v, w1 = 2 * v * u, w2 = u * u;
      const ox = w0 * ax + w1 * ecx + w2 * bx;
      const oy = w0 * ay + w1 * ecy + w2 * by;
      const oz = w0 * az + w1 * ecz + w2 * bz;
      proj(ox, oy, oz);
      let X = _X, Y = _Y;
      // ends follow their own member; the middle is dragged between them
      const own = u < 0.5 ? A.own : B2.own;
      const mv = anyXF && place(own, X, Y); if (mv) { X = mv[0]; Y = mv[1]; }
      LA[lo++] = X; LA[lo++] = Y;
    }
    LR.n = lo;
  }
  for (let s = 0; s < 5; s++) {
    const LR = LN[s]; if (!LR.n) continue;
    // the near inks are HER colour while she is running, so a cascade reads as
    // current rather than as a set of pale rules getting paler
    ctx.strokeStyle = charge > 0.15 && s <= 1 ? RM[2][s] : NEUTRAL[s];
    ctx.lineWidth = Math.max(0.5, (0.9 - s * 0.1) * Math.max(1, R / 120)
      * (1 + Math.min(0.42, charge * 0.28)));
    const LA = LR.a;
    ctx.beginPath();
    for (let q = 0; q < LR.n; q += 10) {
      ctx.moveTo(LA[q], LA[q + 1]);
      ctx.lineTo(LA[q + 2], LA[q + 3]); ctx.lineTo(LA[q + 4], LA[q + 5]);
      ctx.lineTo(LA[q + 6], LA[q + 7]); ctx.lineTo(LA[q + 8], LA[q + 9]);
    }
    ctx.stroke();
  }

  /* --- pass three: every small mark she is made of ------------------------ */
  // Fifteen buckets, three hues by five inks, filled once each. No mark is
  // ever drawn at partial alpha, which is what keeps her out of grey.
  // A mark is a centre and a size: three floats.
  const MK = recorders('marks', 15, 3, 2048);
  for (let i = 0; i < M.MOTES.length; i++) {
    const m = M.MOTES[i];
    let L = LIT(m.own);
    if (L <= 0.05) continue;
    let ox = m.x, oy = m.y, oz = m.z;

    // the living field at this mark, kept for the size below
    let moved = 0, burn = 1, fld = 0;
    if (anyWarp) {
      // her own normalised radius decides how a wave or a burst moves her
      const dn = M.MR[i];
      /* THE LIQUID, first and always. The surface drifts at every radius --
         weighted toward the outside, because that is where a body of liquid
         shows its movement, but never zero inside, or the middle of her would
         be a rigid core with a moving skin stretched over it. */
      /* The cool marks are the minority accent, so they are the ones the eye
         picks individual movement out of. They answer about twice as hard as the
         structure does, which turns a uniform swell into something with grain in
         it: the blue reads as erratic against a body that is merely surging. */
      const hk = m.hue === 1 ? 2.1 : m.hue === 2 ? 1.25 : 0.88;
      fld = swell(M.MS, M.MC, i);
      let p = liquid * fld * (0.52 + dn * 0.48);
      if (erupt) p += erupt * gush(M.MS, M.MC, i) * (0.26 + dn * 0.74) * hk;
      p += push(dn, ox, oy, oz);
      if (p > capPush) p = capPush; else if (p < -0.55) p = -0.55;
      if (p) {
        moved = p;
        const k2 = 1 + p / (dn || 1);
        ox *= k2; oy *= k2; oz *= k2;
      }
      if (scatter) {
        const j = i * 3;
        const sk = scatter * hk;
        ox += M.MD[j] * sk; oy += M.MD[j + 1] * sk; oz += M.MD[j + 2] * sk;
        /* AND THEY BURN OUT. A mark that has travelled dims and shrinks to
           nothing, so the density genuinely FALLS instead of the same marks
           being spread thinner -- which is the difference between something
           coming apart and something being inflated. It is also what keeps the
           fastest of them, which are thrown three times her radius, from ever
           reaching the edge of the canvas: they are gone long before it. */
        const trav = M.MDL[i] * sk;
        if (trav > 0.25) { burn = 1 - (trav - 0.25) / 0.70; if (burn <= 0) continue; }
      }
      if (squash) { oy *= 1 - squash; ox *= 1 + squash * 0.5; oz *= 1 + squash * 0.5; }
      L += litBoost(dn, ox, oy, oz);
      // a crest carries light: where the liquid stands up it is brighter, which
      // is the only shading a body with no lighting model can have
      if (moved > 0) L += moved * 1.35;
      /* AND THE FIELD LIGHTS HER WHETHER OR NOT IT MOVES HER. Floored well
         above the cull threshold so a mark on the dark side of a swell is
         drawn in a paler ink rather than dropped, which would read as her
         losing density. */
      if (sheen) { const q = fld * sheen; L += q < -0.24 ? -0.24 : q; }
      if (spike) L += spike * 0.5 * Math.max(0, bump(ox, oy, oz));
      // the core burns through from the middle out
      if (core) L += core * 2.2 * Math.exp(-dn * dn * 3.4);
    }

    proj(ox, oy, oz);
    const d = _D;
    let s = sc * m.s * (0.55 + d * 0.8) * Math.min(L, 1.35);
    // A mark thrown TOWARD you gets bigger, and one thrown away gets smaller.
    // Perspective alone is far too slight to say that at this focal length, and
    // it is the single strongest reason a reaction reads as depth rather than as
    // a picture being scaled.
    if (burn < 1) s *= burn * burn;
    if (moved > 0.004) s *= Math.min(1.5, 1 + moved * (0.30 + d * 1.15));
    else if (moved < -0.004) s *= Math.max(0.45, 1 + moved * 1.2);
    /* AND THE FIELD SIZES HER TOO. The displacement used to do this on its way
       past -- a mark on a crest was drawn bigger -- and taking the displacement
       away at rest took the grain of her surface with it: every mark fell back
       to its base size, several thousand of them dropped under `minS`, and her
       limb went ragged. Same variation, no movement. */
    if (sheen) { const q = 1 + fld * sheen * 0.85; s *= q < 0.45 ? 0.45 : q; }
    // Below a third of a pixel a mark is a rounding error that still costs a
    // path segment and a rasterised span.
    if (s < minS) continue;
    // she is brightest around the equator while she speaks
    if (equator) L += equator * Math.exp(-(oy * oy) / 0.05) * 1.2;
    let v = (1 - d) * 3.6 + (1 - Math.min(L, 1)) * 2.2 - STEP;
    if (v < 0) v = 0;
    const k = m.hue * 5 + (v < 1 ? 0 : v < 2 ? 1 : v < 3 ? 2 : v < 4 ? 3 : 4);
    let X = _X, Y = _Y;
    if (jit) {
      const j0 = i * 4;
      X += (M.MS[j0 + 1] * jbA + M.MC[j0 + 1] * jbB) * jit;
      Y += (M.MS[j0 + 2] * jcA + M.MC[j0 + 2] * jcB) * jit;
    }
    if (lean) {
      // the near side follows the cursor more than the far side, which is what
      // makes a lean read as a body turning rather than the whole thing sliding
      const w = 0.35 + d * 0.65;
      X += lean.x * R * 0.10 * w; Y += lean.y * R * 0.10 * w;
    }
    const mv = anyXF && place(m.own, X, Y); if (mv) { X = mv[0]; Y = mv[1]; }
    if (flash > 0.25) s *= 1 + Math.min(0.35, flash * 0.5);
    const MR2 = MK[k]; room(MR2, 3);
    const MA = MR2.a; MA[MR2.n] = X; MA[MR2.n + 1] = Y; MA[MR2.n + 2] = s; MR2.n += 3;
  }
  for (let k = 0; k < 15; k++) {
    const MR2 = MK[k]; if (!MR2.n) continue;
    ctx.fillStyle = RM[(k / 5) | 0][k % 5];
    const MA = MR2.a;
    ctx.beginPath();
    for (let q = 0; q < MR2.n; q += 3) {
      const X = MA[q], Y = MA[q + 1], s = MA[q + 2];
      /* A CIRCLE ONLY WHERE ONE CAN BE SEEN. Below about two pixels across, an
         arc and a rect are the same three pixels on screen, and the rect costs
         a fraction of the path construction and of the rasterised span. Most of
         her is below that, so this alone is most of the drawing cost. */
      if (s > 2.0) { ctx.moveTo(X + s, Y); ctx.arc(X, Y, s, 0, TAU); }
      else ctx.rect(X - s, Y - s, s * 2, s * 2);
    }
    ctx.fill();
  }

  /* --- pass four: the members themselves --------------------------------- */
  /* Collected first, stroked once per (ink, line weight). The weight is
     quantised into six steps of 0.55px, which is finer than anyone can see and
     turns a hundred and ten stroke calls into a dozen. */
  const WQ = 0.9, WN = 5;
  // `rings` is already the radius-wave channel at the top of this function, so
  // these are hoops: the drawn outline of a member. A hoop is a centre and a
  // radius; a disc adds its squash and its angle; a hole is a hoop.
  const HOOP = recorders('hoops', 15 * WN, 3, 64);
  const DISC = recorders('discs', 15 * WN, 5, 16);
  const HOLE = recorders('holes', 1, 3, 128)[0];
  const wIdx = (w: number) => { const q = Math.round(w / WQ); return q < 1 ? 1 : q > WN - 1 ? WN - 1 : q; };

  for (let i = 0; i < M.HUB_N; i++) {
    const h = M.HUBS[i];
    let L = LIT(h.own);
    if (L <= 0.05 || HB[i] <= 0.02) continue;
    const hmoved = HP[i];
    if (anyWarp) {
      const dn = h.r || 1;
      L += litBoost(dn, HX[i], HY[i], HZ[i]);
      if (hmoved > 0) L += hmoved * 1.2;
      if (sheen) L += HF[i] * sheen * 0.85;
    }
    proj(HX[i], HY[i], HZ[i]);
    const d = _D;
    let X = _X, Y = _Y;
    if (lean) { const w = 0.35 + d * 0.65; X += lean.x * R * 0.10 * w; Y += lean.y * R * 0.10 * w; }
    const mv = anyXF && place(h.own, X, Y); if (mv) { X = mv[0]; Y = mv[1]; }
    const rr = Math.max(1, HS * 0.030 * h.m * (0.6 + d * 0.7) * Math.min(L, 1.3)
      * (1 + flash * 0.4) * (1 + Math.max(0, hmoved) * (0.3 + d * 1.3))
      * (sheen ? Math.max(0.6, 1 + HF[i] * sheen * 0.5) : 1));
    let v = (1 - d) * 3.2 + (1 - Math.min(L, 1)) * 2.4 - STEP;
    if (v < 0) v = 0;
    const step = v < 1 ? 0 : v < 2 ? 1 : v < 3 ? 2 : v < 4 ? 3 : 4;
    const slot = h.hue * 5 + step;

    // The paper is left bare at the core. In an engraving that is the only way
    // to say lit, and it is why she has light in her without a pale wash.
    if (h.m > 1.0 && rr > 2.2) {
      room(HOLE, 3);
      HOLE.a[HOLE.n] = X; HOLE.a[HOLE.n + 1] = Y; HOLE.a[HOLE.n + 2] = rr * 0.44; HOLE.n += 3;
    }
    const w1 = wIdx(Math.max(0.6, rr * 0.36));
    const HR = HOOP[slot * WN + w1]; room(HR, 3);
    HR.a[HR.n] = X; HR.a[HR.n + 1] = Y; HR.a[HR.n + 2] = rr; HR.n += 3;

    // a handful are near enough to resolve as a disc rather than a point.
    // ellipse carries its own rotation, so this needs no transform.
    if (h.disc && rr > 1.6) {
      const w2 = wIdx(Math.max(0.5, rr * 0.16));
      const DR = DISC[slot * WN + w2]; room(DR, 5);
      const DA = DR.a, dn = DR.n;
      DA[dn] = X; DA[dn + 1] = Y; DA[dn + 2] = rr; DA[dn + 3] = h.sq; DA[dn + 4] = h.ang;
      DR.n = dn + 5;
    }
  }
  if (HOLE.n) {
    ctx.fillStyle = paper;
    ctx.beginPath();
    const A = HOLE.a;
    for (let q = 0; q < HOLE.n; q += 3) { ctx.moveTo(A[q] + A[q + 2], A[q + 1]); ctx.arc(A[q], A[q + 1], A[q + 2], 0, TAU); }
    ctx.fill();
  }
  for (let k = 0; k < 15 * WN; k++) {
    const HR = HOOP[k]; if (!HR.n) continue;
    ctx.strokeStyle = RM[((k / WN) | 0) / 5 | 0][(((k / WN) | 0) % 5)];
    ctx.lineWidth = (k % WN) * WQ;
    const A = HR.a;
    ctx.beginPath();
    for (let q = 0; q < HR.n; q += 3) { ctx.moveTo(A[q] + A[q + 2], A[q + 1]); ctx.arc(A[q], A[q + 1], A[q + 2], 0, TAU); }
    ctx.stroke();
  }
  for (let k = 0; k < 15 * WN; k++) {
    const DR = DISC[k]; if (!DR.n) continue;
    ctx.strokeStyle = RM[((k / WN) | 0) / 5 | 0][(((k / WN) | 0) % 5)];
    ctx.lineWidth = (k % WN) * WQ;
    const A = DR.a;
    ctx.beginPath();
    for (let q = 0; q < DR.n; q += 5) {
      const X = A[q], Y = A[q + 1], rr = A[q + 2], sq = A[q + 3], ang = A[q + 4];
      ctx.moveTo(X + rr * 2.7 * Math.cos(ang), Y + rr * 2.7 * Math.sin(ang));
      ctx.ellipse(X, Y, rr * 2.7, rr * 2.7 * sq, ang, 0, TAU);
      ctx.moveTo(X + rr * 1.8 * Math.cos(ang), Y + rr * 1.8 * Math.sin(ang));
      ctx.ellipse(X, Y, rr * 1.8, rr * 1.8 * sq, ang, 0, TAU);
    }
    ctx.stroke();
  }

  /* --- pass five: signals running the connections ------------------------- */
  /*
     THE SIGNALS. At rest a third of the connections carry one, drifting. When
     something hits her every connection carries one, they run several times
     faster, and each is drawn as a bright streak rather than a dot -- a
     cascade rolling out through the web. This is the inside of her reacting,
     and it is the difference between a body and a shape.
  */
  const power = o.power == null ? 1 : o.power;
  const pn = Math.min(M.PULSES.length, ((M.PULSES.length * (power + charge * 0.9)) | 0));
  ctx.fillStyle = o.pulse || RM[2][1];
  ctx.beginPath();
  for (let i = 0; i < pn; i++) {
    const q = M.PULSES[i], e = M.EDGES[q.e];
    if (!e) continue;
    const A = M.HUBS[e.a], B2 = M.HUBS[e.b];
    if (Math.min(HA[e.a], HA[e.b]) <= 0.6) continue;
    const L = Math.max(LIT(A.own), LIT(B2.own));
    if (L <= 0.4) continue;
    // `pulseT` already carries the speed-up; multiplying it in again here is
    // what used to scatter every signal the instant the pace changed.
    let u = (q.ph + pulseT * q.sp * q.dir) % 1; if (u < 0) u += 1;
    const v = 1 - u, w0 = v * v, w1 = 2 * v * u, w2 = u * u;
    const km2 = (HK[e.a] + HK[e.b]) * 0.5;
    const ox = w0 * HX[e.a] + w1 * e.cx * km2 + w2 * HX[e.b];
    const oy = w0 * HY[e.a] + w1 * e.cy * km2 + w2 * HY[e.b];
    const oz = w0 * HZ[e.a] + w1 * e.cz * km2 + w2 * HZ[e.b];
    proj(ox, oy, oz);
    const s = Math.max(0.9, HS * 0.015 * (0.6 + _D * 0.7) * (1 + charge * 1.1));
    let X = _X, Y = _Y;
    const mv = anyXF && place(u < 0.5 ? A.own : B2.own, X, Y); if (mv) { X = mv[0]; Y = mv[1]; }
    ctx.moveTo(X + s, Y); ctx.arc(X, Y, s, 0, TAU);
    // while she is running each signal drags a short tail behind itself, which
    // is what turns a field of dots into something MOVING
    if (charge > 0.12) {
      const back = Math.max(0, u - 0.055 * (1 + charge));
      const v2 = 1 - back, w0b = v2 * v2, w1b = 2 * v2 * back, w2b = back * back;
      proj(w0b * HX[e.a] + w1b * e.cx * km2 + w2b * HX[e.b],
        w0b * HY[e.a] + w1b * e.cy * km2 + w2b * HY[e.b],
        w0b * HZ[e.a] + w1b * e.cz * km2 + w2b * HZ[e.b]);
      const s2 = s * 0.55;
      ctx.moveTo(_X + s2, _Y); ctx.arc(_X, _Y, s2, 0, TAU);
    }
  }
  ctx.fill();

  /* --- pass six: satellites, outside her limb --------------------------- */
  if (o.moons && o.moons.n > 0) {
    const mn = o.moons;
    ctx.fillStyle = RM[2][1];
    for (let i = 0; i < mn.n; i++) {
      const a2 = mn.phase + (i / mn.n) * TAU;
      const tilt = 0.34 + (i % 3) * 0.16;
      const rad = R * (mn.dist + (i % 2) * 0.06);
      const X = cx + Math.cos(a2) * rad;
      const Y = cy + Math.sin(a2) * rad * tilt;
      const near = Math.sin(a2) > 0 ? 1.25 : 0.8;   // in front reads bigger
      const s = Math.max(1, R * 0.012 * near);
      ctx.beginPath(); ctx.arc(X, Y, s, 0, TAU); ctx.fill();
    }
  }
}

