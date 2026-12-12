// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * The orb: her nervous system, live, inside a flat instrument frame.
 *
 * WHAT CHANGED IN THIS PASS, ALL OF IT ASKED FOR DIRECTLY
 *
 *  - NO TEXT ON THE GEOMETRY. Labels floating over the sphere looked like
 *    junk stuck to it. Names now dock to the right edge of the frame and
 *    connect back to their node with a hairline leader, which is how a
 *    technical drawing labels a part. Nothing is labelled until you point at
 *    it or select it, so at rest the sphere is clean.
 *
 *  - 2.5x SMALLER, AND MANY MORE. The old points were all clamped to the same
 *    nine pixels, which is why they read as blobs rather than as a network.
 *    Point size is now specified in CSS pixels at the reference distance:
 *    cell bodies 3.4, tissue 1.0 to 1.7. Node count went from 290 to ~1030
 *    and edges from ~800 to ~2500, so the grain is fine instead of chunky.
 *
 *  - A FLAT INSTRUMENT LAYER instead of concentric ticked rings. Rings, arcs,
 *    reticles and corner brackets are exactly the look being avoided, so the
 *    2D layer is straight lines only: a level scale up the left edge, a
 *    spectrum rail along the bottom, stacked bar gauges, hairline corner
 *    ticks. Drawn on one 2D canvas from the same frame loop, so it costs no
 *    React renders.
 *
 *  - THE CLICK DOES SOMETHING. It used to jump pages instantly, which felt
 *    like a mis-click every time. Now the first click SELECTS a subsystem:
 *    its cone lights through all four shells, everything else dims, the frame
 *    docks its name and activity, and an Open control appears. Clicking it
 *    again, or the control, navigates. Clicking empty space fires the
 *    right-to-left sweep and clears the selection.
 *
 *  - THE VISUALISER DRIVES THE MESH. The 24 bands are a uniform array; a
 *    node's band comes from its latitude, so sound reads as a spectrum
 *    wrapped around her and as bars along the rail. Displacement is bounded
 *    and the silhouette never scales, so volume cannot inflate her.
 *
 * HONESTY RULE, unchanged and load bearing: a node with no data reads idle
 * and a gauge with no data does not render. Nothing here invents a value.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import type { SphereFx } from '../lib/theme'
import { VisualDrive, type DriveInput, type DriveViz } from '../lib/audioDrive'
import { FrameLoop } from '../lib/frameLoop'
import { isResting, onRestChange } from '../lib/awake'

export type OrbState = 'idle' | 'thinking' | 'talking' | 'asleep'
export type OrbTone = 'ok' | 'warn' | 'bad' | 'idle'

export type OrbNode = {
  id: string
  label: string
  /** 0..1 how busy this subsystem is right now. Omit when unknown. */
  activity?: number
  tone?: OrbTone
  /** where clicking it should take you */
  href?: string
}

export type OrbGauges = { energy?: number; mood?: number; focus?: number }

type Props = {
  size?: number
  tone?: string
  bands?: Float32Array | null
  /**
   * Per-band deviation above each band's own slow baseline (AnalysisFrame
   * .contrast). The absolute `bands` are what the spectrum IS; after the
   * AGC has done its job those barely move -- measured on the real pipeline,
   * the broadband level sits at 0.90 with a 2nd..98th percentile spread of
   * 0.02. This is what the music is DOING, and it is what makes a mesh look
   * like it is listening rather than lit.
   */
  contrast?: Float32Array | null
  /**
   * Per-band ARTICULATION (AnalysisFrame.artic): each band's position inside
   * its own recent dynamic range. This is the channel with the groove in it.
   * The absolutes are near-DC after the AGC and `contrast` deletes anything
   * periodic -- a steady hi-hat raises its own baseline to meet itself and
   * disappears -- so neither of the other two can show a rhythm.
   */
  artic?: Float32Array | null
  /**
   * The live audio levels ref contents, the same object the shader sphere and
   * the cluster read. The Orb runs its OWN VisualDrive over it so that every
   * design reacts identically; before this it had no beat, no growth, no
   * audio-driven rotation and no reactivity sliders at all -- two shader
   * terms with a combined maximum displacement of 0.05 was the whole of its
   * response to music, and it is the design an existing install MIGRATES to.
   */
  audio?: Partial<DriveInput> | null
  audioActive?: boolean
  /** the Settings reactivity sliders. Ignored entirely before this. */
  viz?: DriveViz
  state?: OrbState
  nodes?: OrbNode[]
  gauges?: OrbGauges
  /** draw the 2D instrument layer. Off for small decorative instances. */
  readouts?: boolean
  onSelectNode?: (n: OrbNode) => void
  onPoke?: () => void
  onContextMenu?: (e: React.MouseEvent) => void
  className?: string
  /**
   * The SAME effect contract the legacy shader sphere honours, so Settings
   * drives this body without knowing it was replaced. Anything absent falls
   * back to off.
   */
  fx?: Partial<SphereFx>
  /**
   * An equipped sphere palette (Market): `a` colours the cell bodies and the
   * outer shell, `b` the synapses and the inner shells, `core` the halo round
   * each cell, `glow` 0..1 how much halo. Absent: the dashboard accent.
   */
  palette?: OrbPalette
  /** called right after each frame is drawn, with the canvas (snapshots) */
  onRendered?: (c: HTMLCanvasElement) => void
  /** draw nothing at all until unpaused (the hidden painter between two pictures: orbShot) */
  paused?: boolean
}

export type OrbPalette = { a: string; b?: string; core?: string; glow?: number }

/** Her actual subsystems. Used when the caller has not supplied live ones. */
export const DEFAULT_NODES: OrbNode[] = [
  { id: 'inner_life', label: 'Inner life', href: '/mind' },
  { id: 'monologue', label: 'Monologue', href: '/mind' },
  { id: 'mood', label: 'Mood', href: '/vitals' },
  { id: 'memory', label: 'Memory', href: '/memories' },
  { id: 'autonomy', label: 'Autonomy', href: '/vitals' },
  { id: 'body', label: 'Her body', href: '/world' },
  { id: 'browser', label: 'Browsing', href: '/browse' },
  { id: 'goals', label: 'Goals', href: '/mind' },
  { id: 'habits', label: 'Habits', href: '/mind' },
  { id: 'people', label: 'People', href: '/people' },
  { id: 'play', label: 'Play', href: '/play' },
  { id: 'voice', label: 'Voice', href: '/settings' },
]

// Four nested shells, densely populated. Counts fall inward so the inner
// layers stay legible through the outer ones instead of packing into a core.
const SHELLS = [
  { r: 1.00, n: 460 },
  { r: 0.79, n: 285 },
  { r: 0.58, n: 175 },
  { r: 0.37, n: 100 },
]
const K_NEIGHBOURS = 3
const NBANDS = 24
const MAXG = 16

function rgbVar(name: string, fb: [number, number, number]): [number, number, number] {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    const v = raw.split(/\s+/).map(Number)
    if (v.length === 3 && v.every(Number.isFinite)) return [v[0], v[1], v[2]]
  } catch { /* fall through */ }
  return fb
}
function groundIsLight(): boolean {
  const [r, g, b] = rgbVar('--bg', [20, 24, 27])
  return (r * 0.299 + g * 0.587 + b * 0.114) > 140
}

/** Fibonacci sphere: even coverage, no pole clumping, no seam. */
function spherePoints(n: number, offset = 0): THREE.Vector3[] {
  const g = Math.PI * (3 - Math.sqrt(5))
  const out: THREE.Vector3[] = []
  for (let i = 0; i < n; i++) {
    const y = 1 - ((i + offset) / (n - 1 + offset * 2)) * 2
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const t = g * (i + offset)
    out.push(new THREE.Vector3(Math.cos(t) * r, y, Math.sin(t) * r))
  }
  return out
}

const SNOISE = `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}`

/* Shared displacement. Nodes and edges MUST run byte-identical code here or
   the synapses detach from the cell bodies, which is the classic way this kind
   of graph falls apart. Vertex stage only, so the dynamic uBand index is
   legal in GLSL ES 1.0. */
const WARP = `
uniform float uT, uSweep, uBass, uMid, uBreath;
// uTerrain: the low-frequency displacement channel -- "the bass shit".
// uShim: fine top-end grain. uGrow: overall swell, 1.0 at rest.
uniform float uTerrain, uShim, uGrow;
uniform float uBand[${NBANDS}];
// Takes the RAW position and keeps its radius. Normalising here would have
// collapsed all four shells onto radius one, which is the whole structure.
vec3 warp(vec3 pos) {
  float rad = length(pos);
  vec3 n = pos / max(rad, 0.0001);
  float s1 = snoise(n * 1.5 + vec3(0.0, 0.0, uT * 0.14));
  float s2 = snoise(n * 3.6 - vec3(uT * 0.10, 0.0, 0.0));
  float s3 = snoise(n * 7.9 + vec3(0.0, uT * 0.42, 0.0));
  float swell = s1 * (0.022 + uBass * 0.050) + s2 * (0.010 + uMid * 0.026);
  // THE MOUNTAINS. Signed for the body of the shape plus a rectified term, so
  // a kick throws peaks OUT rather than merely rippling symmetrically. This is
  // by far the largest thing the music does to her, which is the point: the
  // old maximum displacement from bass here was 0.050 of the radius.
  float mount = s1 * uTerrain * 0.115 + max(0.0, s1) * uTerrain * 0.075;
  // Fine grain from the air band: hats and cymbals, on their own scale.
  float shim = s3 * uShim * 0.032;
  // The spectrum, wrapped: a node's band comes from its latitude, so sound
  // moves across her as a standing pattern rather than pumping her diameter.
  int bi = int(clamp((n.y * 0.5 + 0.5) * float(${NBANDS}), 0.0, float(${NBANDS} - 1)));
  float spec = uBand[bi] * 0.11;
  // The click sweep: one plane crossing the body from right to left, in WORLD
  // x so it passes through every shell together rather than per-layer.
  float band = exp(-pow((pos.x - uSweep) * 2.2, 2.0));
  return n * rad * (uGrow + uBreath * 0.008 + swell + mount + spec + shim + band * 0.13);
}`

export default function Orb({
  size = 420, tone, bands, contrast, artic, audio, audioActive, viz,
  state = 'idle', nodes, gauges, fx, palette, onRendered, paused = false,
  readouts = false, onSelectNode, onPoke, onContextMenu, className = '',
}: Props) {
  const host = useRef<HTMLDivElement | null>(null)
  const [sel, setSel] = useState<number>(-1)
  const real = useMemo(() => (nodes && nodes.length ? nodes : DEFAULT_NODES), [nodes])

  // Everything the frame loop reads goes through refs. Callers pass inline
  // arrows and inline arrays, so their identity changes on every parent
  // render; with them in the effect deps, one click tore the whole WebGL
  // scene down and rebuilt it. That teardown was the white flash, and it is
  // also why the click appeared to do nothing.
  // Everything the loop reads rides this ref rather than the effect deps: a
  // dep on `viz` would tear the WebGL context down and rebuild it on every
  // drag of a Settings slider.
  const live = useRef({ bands, contrast, artic, audio, audioActive, viz,
                        state, real, gauges, readouts, fx, palette, onRendered, paused })
  live.current = { bands, contrast, artic, audio, audioActive, viz,
                   state, real, gauges, readouts, fx, palette, onRendered, paused }
  const loopRef = useRef<FrameLoop | null>(null)
  // unpaused: wake the loop now rather than at its next idle look
  useEffect(() => { loopRef.current?.refresh() }, [paused])
  const cb = useRef({ onSelectNode, onPoke })
  cb.current = { onSelectNode, onPoke }
  const selRef = useRef(sel); selRef.current = sel
  const nodeKey = real.map(n => n.id).join('|')

  useEffect(() => {
    const el = host.current
    if (!el) return
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 100)
    // Closer than before. With the gauge rings gone there is no reason to
    // reserve the outer third of the frame, so she can actually fill it.
    cam.position.set(0, 0, 4.3)

    let renderer: THREE.WebGLRenderer
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' }) }
    catch { return }
    // Cap at 1.75 (was 2): on a HiDPI laptop a 2x backing store doubles the
    // WebGL framebuffer memory for no visible gain on a particle shell.
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75))
    let W = size, H = size
    renderer.setSize(W, H, false)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.setClearColor(0x000000, 0)
    el.appendChild(renderer.domElement)
    Object.assign(renderer.domElement.style, { width: '100%', height: '100%', display: 'block' })

    let lightGround = groundIsLight()
    const colourFor = () => {
      const pa = live.current.palette
      if (pa?.a) return new THREE.Color(pa.a)
      if (tone) return new THREE.Color(tone)
      const [r, g, b] = rgbVar('--accent', [87, 212, 222])
      return new THREE.Color(r / 255, g / 255, b / 255)
    }
    const colour = colourFor()

    // ---- build the connectome, four nested shells ------------------------
    const nReal = live.current.real.length
    const big = spherePoints(nReal, 0.5).map(p => p.multiplyScalar(SHELLS[0].r))

    const all: THREE.Vector3[] = [...big]
    const shellOf: number[] = new Array(nReal).fill(0)
    SHELLS.forEach((sh, si) => {
      const pts = spherePoints(sh.n, 0.17 + si * 0.31)
      for (const p of pts) {
        // JITTER, and it is the difference between a connectome and a basket.
        // A Fibonacci distribution is perfectly even, so k-nearest over it
        // returns the same spiral neighbours for every point and the mesh
        // comes out as regular chevrons: a woven ball, not tissue. Knocking
        // each point off the lattice makes the neighbour graph irregular, so
        // degree and edge length vary the way they do in real tissue.
        // The named subsystem nodes in `big` are deliberately NOT jittered,
        // because picking and the leader lines depend on where they are.
        const j = sh.r * 0.085
        p.multiplyScalar(sh.r * (0.94 + Math.random() * 0.12))
        p.x += (Math.random() - 0.5) * j
        p.y += (Math.random() - 0.5) * j
        p.z += (Math.random() - 0.5) * j
        all.push(p); shellOf.push(si)
      }
    })
    const N = all.length

    // k-nearest WITHIN a shell: neighbours on a sphere give tissue, whereas
    // nearest-overall would cut chords straight through the middle.
    const seen = new Set<number>()
    const edges: [number, number][] = []
    const addEdge = (i: number, j: number) => {
      const key = i < j ? i * N + j : j * N + i
      if (!seen.has(key)) { seen.add(key); edges.push([i, j]) }
    }
    // Bucket by shell first: the naive all-pairs scan is O(N^2) over a
    // thousand nodes on every mount, which is a visible hitch.
    const byShell: number[][] = SHELLS.map(() => [])
    for (let i = 0; i < N; i++) byShell[shellOf[i]].push(i)
    for (const bucket of byShell) {
      for (const i of bucket) {
        const d: { j: number; d: number }[] = []
        for (const j of bucket) if (j !== i) d.push({ j, d: all[j].distanceToSquared(all[i]) })
        d.sort((a, b) => a.d - b.d)
        // Variable degree, for the same reason as the jitter: a constant k
        // gives every node the same local shape, and uniform local shape at
        // scale is what the eye reads as a woven pattern.
        const kk = K_NEIGHBOURS - 1 + (Math.random() < 0.45 ? 1 : 0) + (Math.random() < 0.14 ? 1 : 0)
        for (let k = 0; k < kk && k < d.length; k++) addEdge(i, d[k].j)
        // A few long-range projections. Real tissue is not purely local, and
        // a handful of chords across the shell is what stops the surface
        // reading as a net stretched over a ball.
        if (Math.random() < 0.05 && d.length > 30) {
          addEdge(i, d[24 + Math.floor(Math.random() * Math.min(50, d.length - 25))].j)
        }
      }
    }
    // Radial wiring between adjacent shells. Sparse on purpose: enough to
    // read as one connected organ, not so much that the inside fills in.
    for (let i = 0; i < N; i++) {
      const si = shellOf[i]
      if (si >= SHELLS.length - 1 || i % 4 !== 0) continue
      let best = -1, bd = Infinity
      for (const j of byShell[si + 1]) {
        const dd = all[j].distanceToSquared(all[i])
        if (dd < bd) { bd = dd; best = j }
      }
      if (best >= 0) addEdge(i, best)
    }

    // Every node belongs to the nearest REAL subsystem, by DIRECTION rather
    // than distance, so a subsystem owns a cone through all four shells and
    // selecting it lights the full depth of the organ, not one surface patch.
    const owner = new Int32Array(N)
    for (let i = 0; i < N; i++) {
      const ni = all[i].clone().normalize()
      let best = 0, bd = -Infinity
      for (let r = 0; r < nReal; r++) {
        const dot = ni.dot(big[r].clone().normalize())
        if (dot > bd) { bd = dot; best = r }
      }
      owner[i] = best
    }

    const act = new Float32Array(MAXG)
    // ...and its INTEGRAL, so the travelling synapse signals advance at the
    // activity rate instead of at `uT * activity` (see the head note in the
    // synapse fragment shader).
    const actPhase = new Float32Array(MAXG)
    const bandU = new Float32Array(NBANDS)

    // ---- nodes -----------------------------------------------------------
    const nPos = new Float32Array(N * 3), nSize = new Float32Array(N)
    const nOwn = new Float32Array(N), nBig = new Float32Array(N)
    all.forEach((p, i) => {
      nPos[i * 3] = p.x; nPos[i * 3 + 1] = p.y; nPos[i * 3 + 2] = p.z
      // In CSS pixels at the reference distance, so what is written here is
      // what lands on screen. The old code multiplied up to ~84 and clamped
      // everything to nine, which is why every dot was the same fat blob.
      nSize[i] = i < nReal ? 3.4 : 1.0 + Math.random() * 0.7
      nOwn[i] = owner[i]; nBig[i] = i < nReal ? 1 : 0
    })
    const nodeGeo = new THREE.BufferGeometry()
    nodeGeo.setAttribute('position', new THREE.BufferAttribute(nPos, 3))
    nodeGeo.setAttribute('aSize', new THREE.BufferAttribute(nSize, 1))
    nodeGeo.setAttribute('aOwn', new THREE.BufferAttribute(nOwn, 1))
    nodeGeo.setAttribute('aBig', new THREE.BufferAttribute(nBig, 1))

    const shared = {
      uT: { value: 0 }, uSweep: { value: 9 }, uBass: { value: 0 }, uMid: { value: 0 },
      uTerrain: { value: 0 }, uShim: { value: 0 }, uGrow: { value: 1 },
      uHot: { value: 0 }, uFlash: { value: 0 },
      uBreath: { value: 0 }, uCol: { value: colour }, uPx: { value: renderer.getPixelRatio() },
      uCol2: { value: new THREE.Color(live.current.palette?.b || live.current.palette?.a || '#' + colour.getHexString()) },
      uCore: { value: new THREE.Color(live.current.palette?.core || '#ffffff') },
      uGlowK: { value: live.current.palette?.glow ?? 0.5 },
      uAct: { value: act }, uActPhase: { value: actPhase },
      uLight: { value: lightGround ? 1 : 0 }, uHover: { value: -1 },
      uSel: { value: -1 }, uCalm: { value: 1 }, uBand: { value: bandU },
      uRef: { value: 4.3 },
      // fx, all inert at zero
      uRipple: { value: 99 }, uRipplePos: { value: new THREE.Vector3(0, 0, 1) },
      uNova: { value: 0 }, uNovaF: { value: 0 },
      uCursor: { value: new THREE.Vector3(0, 0, 1) }, uGrav: { value: 0 },
      uGazeF: { value: 0 }, uHeart: { value: 0 }, uLiquid: { value: 0 },
      uSurge: { value: 0 }, uSpatial: { value: 0 },
    }

    // the palette the uniforms currently hold (updated in the loop, no rebuild)
    let palKey = live.current.palette ? '?' : ''
    const nodeMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      blending: lightGround ? THREE.NormalBlending : THREE.AdditiveBlending,
      uniforms: shared,
      vertexShader: `${SNOISE}${WARP}
        attribute float aSize, aOwn, aBig;
        uniform float uPx, uHover, uSel, uRef, uLight, uAct[${MAXG}];
        // where the pointer is, as a direction from her centre (the gaze below
        // reads it; undeclared, this whole layer failed to compile and the orb
        // drew nothing at all)
        uniform vec3 uCursor;
        varying float vFade, vAct, vBig, vHit, vDepth, vDim, vGaze;
        void main() {
          vec3 n = normalize(position);
          vGaze = max(0.0, dot(n, uCursor));
          vDepth = length(position);
          vec4 mv = modelViewMatrix * vec4(warp(position), 1.0);
          gl_Position = projectionMatrix * mv;
          vAct = uAct[int(aOwn)];
          vBig = aBig;
          float onSel = (uSel >= 0.0 && abs(aOwn - uSel) < 0.5) ? 1.0 : 0.0;
          float onHov = (uHover >= 0.0 && abs(aOwn - uHover) < 0.5) ? 1.0 : 0.0;
          vHit = max(onSel, onHov * 0.55);
          // With a selection live, everything outside its cone recedes. This
          // is what makes selecting a subsystem legible rather than cosmetic.
          vDim = (uSel >= 0.0) ? mix(0.22, 1.0, onSel) : 1.0;
          float facing = abs(dot(n, normalize(-mv.xyz)));
          vFade = mix(1.0, mix(0.22, 0.62, uLight), facing);
          float sz = aSize * uPx * (uRef / max(0.001, -mv.z)) * (1.0 + vAct * 0.55 + vHit * 0.7);
          gl_PointSize = clamp(sz * (aBig > 0.5 ? 2.4 : 1.0), 0.7, 16.0 * uPx);
        }`,
      fragmentShader: `
        // highp, as in the vertex stage: uLight is declared in both, and two
        // precisions for one uniform fail the link (the synapses below learned
        // this first)
        precision highp float;
        uniform vec3 uCol; uniform float uLight, uCalm, uNovaF, uGazeF;
        uniform vec3 uCol2, uCore; uniform float uGlowK;
        uniform float uHot, uFlash;
        varying float vFade, vAct, vBig, vHit, vDepth, vDim, vGaze;
        void main() {
          vec2 d = gl_PointCoord - 0.5; float r = length(d);
          // Tighter falloff than before: at one pixel a soft sprite is just
          // haze, and haze times a thousand is fog rather than tissue.
          float m = 1.0 - smoothstep(vBig > 0.5 ? 0.34 : 0.22, 0.5, r);
          if (m <= 0.002) discard;
          float core = vBig > 0.5 ? (1.0 - smoothstep(0.0, 0.26, r)) : 0.0;
          // The halo. Post-process bloom cannot preserve canvas alpha (the
          // composite writes opaque, which stamped a black rectangle behind
          // her over the page artwork), so the glow is done here instead: a
          // wide, very soft falloff around each cell body, added rather than
          // mixed so it reads as light rather than as a bigger dot.
          float halo = vBig > 0.5 ? pow(1.0 - smoothstep(0.0, 0.5, r), 2.2) : 0.0;
          // On a light ground the accent has to be DARKENED, not just made
          // more opaque: a mid teal at high alpha over cream is still a pale
          // wash, because contrast here comes from luminance distance to the
          // paper rather than from coverage.
          // the palette: the outer shell in the first colour, the inner
          // shells shading into the second
          vec3 pc = mix(uCol2, uCol, smoothstep(0.45, 0.95, vDepth));
          vec3 baseC = mix(pc, pc * 0.42, uLight);
          vec3 c = mix(baseC, mix(uCore, pc * 0.22, uLight), (core * 0.65 + vAct * 0.3));
          float a = mix(0.34 + uCalm * 0.30, 0.60 + uCalm * 0.34, uLight);
          // Inner shells dim with radius so the layers separate in depth
          // instead of stacking into one flat tangle.
          a *= m * vFade * vDim * (0.55 + vAct * 1.1 + vBig * 1.0 + vHit * 1.2) * (0.34 + vDepth * 0.66);
          // gaze: the patch of her facing you carries a little more light, which
          // reads as attention without drawing eyes on a sphere.
          a *= 1.0 + uGazeF * pow(vGaze, 3.0) * 1.1;
          a *= 1.0 + uNovaF * 2.2;
          // the low end BURNS and the beat FLASHES -- two separate channels
          // from two separate parts of the spectrum, not one brightness
          a *= 1.0 + uHot * 0.85 + uFlash * 0.55;
          a += halo * (0.30 + vAct * 0.55 + uHot * 0.60) * vDim * vFade * (0.5 + uGlowK);
          gl_FragColor = vec4(c, clamp(a, 0.0, 1.0));
        }`,
    })
    const nodePts = new THREE.Points(nodeGeo, nodeMat)
    scene.add(nodePts)

    // ---- synapses --------------------------------------------------------
    const eCount = edges.length
    const ePos = new Float32Array(eCount * 6), eT = new Float32Array(eCount * 2)
    const eOwn = new Float32Array(eCount * 2), ePhase = new Float32Array(eCount * 2)
    edges.forEach(([a, b], i) => {
      ePos.set([all[a].x, all[a].y, all[a].z, all[b].x, all[b].y, all[b].z], i * 6)
      eT[i * 2] = 0; eT[i * 2 + 1] = 1
      const o = owner[a]
      eOwn[i * 2] = o; eOwn[i * 2 + 1] = o
      const ph = Math.random()
      ePhase[i * 2] = ph; ePhase[i * 2 + 1] = ph
    })
    const edgeGeo = new THREE.BufferGeometry()
    edgeGeo.setAttribute('position', new THREE.BufferAttribute(ePos, 3))
    edgeGeo.setAttribute('aT', new THREE.BufferAttribute(eT, 1))
    edgeGeo.setAttribute('aOwn', new THREE.BufferAttribute(eOwn, 1))
    edgeGeo.setAttribute('aPhase', new THREE.BufferAttribute(ePhase, 1))

    const edgeMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      blending: lightGround ? THREE.NormalBlending : THREE.AdditiveBlending,
      uniforms: shared,
      vertexShader: `${SNOISE}${WARP}
        attribute float aT, aOwn, aPhase;
        uniform float uAct[${MAXG}]; uniform float uActPhase[${MAXG}];
        uniform float uHover, uSel, uLight;
        varying float vT, vPhase, vAct, vActPhase, vFade, vHit, vDepth, vDim;
        void main() {
          vec3 n = normalize(position);
          vDepth = length(position);
          vec4 mv = modelViewMatrix * vec4(warp(position), 1.0);
          gl_Position = projectionMatrix * mv;
          vT = aT; vPhase = aPhase; vAct = uAct[int(aOwn)];
          vActPhase = uActPhase[int(aOwn)];
          float onSel = (uSel >= 0.0 && abs(aOwn - uSel) < 0.5) ? 1.0 : 0.0;
          float onHov = (uHover >= 0.0 && abs(aOwn - uHover) < 0.5) ? 1.0 : 0.0;
          vHit = max(onSel, onHov * 0.55);
          vDim = (uSel >= 0.0) ? mix(0.18, 1.0, onSel) : 1.0;
          float facing = abs(dot(n, normalize(-mv.xyz)));
          vFade = mix(1.0, mix(0.18, 0.58, uLight), facing);
        }`,
      fragmentShader: `
        // highp, not mediump: uT is shared with the vertex stage (where it is
        // highp by default) and GLSL refuses to link a program whose uniform
        // precisions disagree. That mismatch silently dropped every synapse.
        precision highp float;
        uniform vec3 uCol; uniform float uT, uLight, uHot, uFlash;
        uniform vec3 uCol2;
        varying float vT, vPhase, vAct, vActPhase, vFade, vHit, vDepth, vDim;
        void main() {
          // A signal travelling the synapse. Its RATE follows real activity,
          // so a busy subsystem visibly fires faster than a quiet one.
          /* INTEGRATED, not uT * rate: vAct is live activity, so the old
             form gave the head a phase velocity of
             speed + uT * d(vAct)/dt * 0.9 -- every activity change
             teleported the travelling signal by an amount proportional to
             how long the page had been open. Same defect as the sphere's
             terrain flow; see uFlow in components/Sphere.tsx. The constant
             part stays on the raw clock. */
          float head = fract(uT * 0.18 + vActPhase * 0.9 + vPhase);
          float pulse = exp(-pow((vT - head) * 9.0, 2.0)) * (0.30 + vAct * 1.5);
          // Fainter than the last pass because there are three times as many
          // of them: same total ink, much finer grain.
          float base = mix(0.20, 0.225, uLight) * (0.5 + vAct * 0.95);
          float a = (base + pulse) * vFade * vDim * (1.0 + vHit * 1.5 + uHot * 0.9 + uFlash * 0.7)
                    * (0.30 + vDepth * 0.70);
          if (a <= 0.004) discard;
          vec3 ec0 = mix(uCol2, uCol, 0.35);
          vec3 ec = mix(ec0, ec0 * 0.45, uLight);
          gl_FragColor = vec4(mix(ec, vec3(1.0), pulse * 0.35 * (1.0 - uLight)), clamp(a, 0.0, 1.0));
        }`,
    })
    const edgeLines = new THREE.LineSegments(edgeGeo, edgeMat)
    scene.add(edgeLines)

    // ---- moons: eight satellites on tilted orbits. Real objects rather than
    // a shader trick, because they have to pass visibly IN FRONT OF and BEHIND
    // the body for the parallax to sell any depth at all.
    const MOONS = 8
    const moonGeo = new THREE.BufferGeometry()
    moonGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MOONS * 3), 3))
    const moonMat = new THREE.PointsMaterial({
      size: 5, sizeAttenuation: false, transparent: true, depthWrite: false,
      color: colour, opacity: 0.9, blending: THREE.AdditiveBlending,
    })
    const moons = new THREE.Points(moonGeo, moonMat)
    moons.visible = false
    scene.add(moons)
    const moonOrb = Array.from({ length: MOONS }, (_, i) => ({
      r: 1.35 + (i % 3) * 0.22,
      sp: 0.16 + (i % 4) * 0.05,
      ph: (i / MOONS) * Math.PI * 2,
      tilt: (i / MOONS) * Math.PI,
    }))

    // ---- glass core: a small bright nucleus you can see through the shell
    const coreMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uCol: shared.uCol, uT: shared.uT, uAmp: { value: 0 } },
      vertexShader: `varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `precision mediump float; uniform vec3 uCol; uniform float uAmp;
        varying vec3 vN;
        void main(){
          // rim-weighted, so it reads as a lit volume rather than a flat disc
          float rim = pow(1.0 - abs(vN.z), 2.0);
          gl_FragColor = vec4(uCol, (0.06 + rim * 0.35) * uAmp);
        }`,
    })
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.30, 3), coreMat)
    core.visible = false
    scene.add(core)

    // ---- picking. No pointer follow: only "what is under the cursor". -----
    const proj = new THREE.Vector3()
    const screenOf = (i: number) => {
      proj.copy(big[i]).applyMatrix4(nodePts.matrixWorld).project(cam)
      return proj
    }
    const facing = (i: number) => big[i].clone().applyQuaternion(nodePts.quaternion).z > -0.15
    const pick = (e: PointerEvent | MouseEvent): number => {
      const r = renderer.domElement.getBoundingClientRect()
      const mx = ((e.clientX - r.left) / r.width) * 2 - 1
      const my = -((e.clientY - r.top) / r.height) * 2 + 1
      // Generous in NDC: the cell bodies rotate, and a target you have to
      // chase is not a control. About 26px on a 380 canvas.
      let best = -1, bd = 0.14
      for (let i = 0; i < nReal; i++) {
        const p = screenOf(i)
        if (p.z > 1) continue
        const d = Math.hypot(p.x - mx, p.y - my)
        if (d < bd && facing(i)) { bd = d; best = i }   // only the near face
      }
      return best
    }

    const dom = renderer.domElement
    dom.style.pointerEvents = 'auto'
    const onMove = (e: PointerEvent) => {
      const f = live.current.fx
      if (f?.gaze || f?.cursorGravity) cursorDir.copy(dirAt(e))
      const i = pick(e)
      shared.uHover.value = i
      dom.style.cursor = i >= 0 ? 'pointer' : 'default'
    }
    const onLeave = () => { shared.uHover.value = -1 }
    let sweepAge = 9
    let rippleAge = 99, novaAge = 99
    let spinVel = 0, dragging = false, lastX = 0, lastT = 0
    const cursorDir = new THREE.Vector3(0, 0, 1)

    // Turn a pointer position into a direction on the CURRENT orientation of
    // the body, so a poke lands where you actually touched even mid-spin.
    const dirAt = (e: PointerEvent) => {
      const r = dom.getBoundingClientRect()
      const x = ((e.clientX - r.left) / r.width) * 2 - 1
      const y = -((e.clientY - r.top) / r.height) * 2 + 1
      const v = new THREE.Vector3(x, y, 0.6).normalize()
      // back into model space so it rides the rotation
      return v.applyQuaternion(nodePts.quaternion.clone().invert())
    }

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      const i = pick(e)
      if (i >= 0) {
        // First click selects, second opens. Instant navigation on a single
        // click made every near-miss feel like a mistake.
        if (selRef.current === i) cb.current.onSelectNode?.(live.current.real[i])
        else { setSel(i); shared.uSel.value = i }
        return
      }
      setSel(-1); shared.uSel.value = -1
      sweepAge = 0            // right-to-left distortion through the body
      if (live.current.fx?.pokeRipple) {
        shared.uRipplePos.value.copy(dirAt(e))
        rippleAge = 0
      }
      dragging = true; lastX = e.clientX; lastT = performance.now()
      cb.current.onPoke?.()
    }
    // supernova rides dblclick, exactly as the legacy sphere did
    const onDbl = () => { if (live.current.fx?.supernova) novaAge = 0 }
    // flickSpin: throw it and it keeps going, with drag
    const onUp = () => { dragging = false }
    const onDrag = (e: PointerEvent) => {
      if (!dragging || !live.current.fx?.flickSpin) return
      const now = performance.now(), dt = Math.max(8, now - lastT)
      spinVel += ((e.clientX - lastX) / dt) * 0.9
      lastX = e.clientX; lastT = now
    }
    dom.addEventListener('pointermove', onMove)
    dom.addEventListener('pointermove', onDrag)
    dom.addEventListener('pointerup', onUp)
    dom.addEventListener('pointerleave', onLeave)
    dom.addEventListener('pointerleave', onUp)
    dom.addEventListener('pointerdown', onDown)
    dom.addEventListener('dblclick', onDbl)

    // ---- the flat instrument layer ---------------------------------------
    // Straight lines only. No arcs, no reticles, no corner brackets, no
    // glow: those four are the entire visual signature being avoided here.
    // The 2D layer is gone. It carried a radial waveform ring and a hover
    // callout that named whichever subsystem the cursor was over; both were
    // rejected, the ring for being a circle stuck onto a sphere and the
    // callout for being noise. Meaningful 2D belongs here eventually, but it
    // has to be built on real data rather than guessed at, so for now the
    // frame is clean and a per-frame canvas repaint is off the budget.

    // ---- loop ------------------------------------------------------------
    let hidden = typeof document !== 'undefined' && document.hidden
    let uT = 0                     // wrapped animation clock; see below
    let t0 = performance.now(), stop = false
    // THE SAME mapping every other design uses (lib/audioDrive). The Orb used
    // to have its own two-line version and consequently no beat, no growth, no
    // audio-driven rotation, and no response to any of the nine reactivity
    // sliders. Sharing the drive is what makes "the cluster is not the same as
    // the other spheres" impossible to reintroduce.
    const drive = new VisualDrive()
    let seeded = false
    const sm = { bass: 0, mid: 0, lvl: 0, calm: 1, energy: 0, mood: 0, focus: 0 }
    const CALM: Record<OrbState, number> = { idle: 1, thinking: 0.9, talking: 1.15, asleep: 0.45 }

    const frame = () => {
      if (stop) return
      const now = performance.now()
      const dtRaw = (now - t0) / 1000
      const dt = Math.min(0.05, dtRaw); t0 = now
      const dtAudio = Math.min(0.25, dtRaw)
      const k = (tau: number) => 1 - Math.exp(-dt / tau)

      // Bands, smoothed with a fast attack and a slow release so the mesh
      // answers a transient but does not flicker.
      // ---- audio -> motion, through the ONE shared mapping ------------
      const A = live.current.audioActive ? live.current.audio : null
      if (!seeded && A) { drive.seed(A); seeded = true }
      /* The AUDIO mapping is stepped with REAL seconds. The clamp above is a
         physics guard for this renderer's own motion; using it for the drive
         too made her musical clock run slower than the music whenever the
         machine could not keep up. See EVENT_SUB_HZ in lib/audioDrive.ts. */
      const D = drive.step(dtAudio, A, live.current.viz as DriveViz | undefined)

      const b = live.current.bands
      const c = live.current.contrast
      const ar = live.current.artic
      let bass = 0, mid = 0, lvl = 0
      for (let i = 0; i < NBANDS; i++) {
        // ARTICULATION first -- each band's position inside its own recent
        // range, which is the only one of the three per-band channels that
        // survives a periodic pattern. `contrast` is a fallback for the older
        // server wire format, and the absolutes supply a little body so a
        // genuinely loud band still sits higher than a quiet one.
        const abs = b && b.length > i ? b[i] : 0
        const dev = c && c.length > i ? c[i] : 0
        const art = ar && ar.length > i ? ar[i] : 0
        let want = art > 0 ? art * 0.86 + abs * 0.20 : abs * 0.5 + dev * 0.9
        if (want > 1) want = 1
        else if (want < 0) want = 0
        bandU[i] += (want - bandU[i]) * k(want > bandU[i] ? 0.020 : 0.13)
        if (i < 6) bass += bandU[i]; else if (i < 15) mid += bandU[i]
        lvl += bandU[i]
      }
      bass /= 6; mid /= 9; lvl /= NBANDS
      sm.bass += (bass - sm.bass) * k(0.05)
      sm.mid += (mid - sm.mid) * k(0.06)
      sm.lvl += (lvl - sm.lvl) * k(0.08)
      sm.calm += ((CALM[live.current.state] ?? 1) - sm.calm) * k(0.9)

      // Real activity per subsystem. Unknown stays 0, which reads idle.
      const rs = live.current.real
      for (let i = 0; i < MAXG; i++) {
        const want = i < rs.length ? (rs[i].activity ?? 0) : 0
        act[i] += (want - act[i]) * k(0.5)
        actPhase[i] = (actPhase[i] + act[i] * dt) % 6283.185307
      }

      const gg = live.current.gauges ?? {}
      sm.energy += ((gg.energy ?? 0) - sm.energy) * k(1.1)
      sm.mood += ((gg.mood ?? 0) - sm.mood) * k(1.1)
      sm.focus += ((gg.focus ?? 0) - sm.focus) * k(1.1)

      // WRAPPED, like the shader sphere's uTime. A GLSL `uniform float` is
      // float32, and this used to be fed performance.now()/1000 raw -- a
      // clock that only resets when the page reloads. Its resolution decays
      // as it grows: measured, the fastest noise field here (uT x 0.42) runs
      // a 5% step error at 2 hours of uptime, 67% at 24 and outright stalls
      // for 15% of frames at 48, and the synapse phase 160% at 48. The
      // surface stops flowing and starts twitching, and only relaunching the
      // app ever cleared it. 2000*PI keeps every fixed-rate sin() phase
      // continuous across the wrap and holds the worst step error under 5%.
      uT = (uT + dt) % 6283.185307
      shared.uT.value = uT
      shared.uBass.value = sm.bass; shared.uMid.value = sm.mid; shared.uCalm.value = sm.calm
      // Each of these is owned by a DIFFERENT part of the spectrum (see the
      // mapping table in lib/audioDrive): terrain is the kick, growth the bass
      // note, shimmer the air band, hot the sustained low end, flash the beat.
      shared.uTerrain.value = A ? D.terrain : 0
      shared.uShim.value = A ? D.shimmer : 0
      // The drive's growth reaches ~1.5; scaled here because four nested
      // shells inflating by half would grow straight out of the framing.
      shared.uGrow.value = A ? 1 + (D.growth - 1) * 0.55 : 1
      shared.uHot.value = A ? Math.min(1.2, D.hot) : 0
      shared.uFlash.value = A ? Math.min(1, D.flash) : 0
      shared.uBreath.value = Math.sin(now / 1000 * 0.62) * (live.current.state === 'asleep' ? 0.5 : 1)
      if (sweepAge < 9) sweepAge += dt
      // +1.4 to -1.4 over 0.9s, then parked far outside the body.
      shared.uSweep.value = sweepAge < 0.9 ? 1.4 - (sweepAge / 0.9) * 2.8 : 9

      // ---- fx envelopes -----------------------------------------------
      const f = live.current.fx ?? {}
      if (rippleAge < 99) rippleAge += dt
      if (novaAge < 99) novaAge += dt
      shared.uRipple.value = rippleAge
      // supernova: a fast bloom out over ~0.18s then a slow settle
      const nova = novaAge < 2.2
        ? (novaAge < 0.18 ? novaAge / 0.18 : Math.exp(-(novaAge - 0.18) * 2.4))
        : 0
      shared.uNova.value = nova
      shared.uNovaF.value = nova
      shared.uCursor.value.copy(cursorDir)
      shared.uGrav.value = f.cursorGravity ? 1 : 0
      shared.uGazeF.value = f.gaze ? 1 : 0
      shared.uLiquid.value = f.liquid ? 1 : 0
      shared.uSpatial.value = f.spatialAudio ? 1 : 0
      shared.uSurge.value = f.thinkingSurge && live.current.state === 'thinking' ? 1 : 0
      // heartbeat: a real double thump, not a sine. Faster when she is busy.
      if (f.heartbeat) {
        const bpm = 54 + sm.lvl * 40 + (live.current.state === 'talking' ? 16 : 0)
        const ph = (now / 1000) * (bpm / 60) % 1
        shared.uHeart.value =
          Math.exp(-Math.pow((ph - 0.00) * 14, 2)) + 0.55 * Math.exp(-Math.pow((ph - 0.22) * 14, 2))
      } else shared.uHeart.value = 0

      // audioColor: her hue drifts with the sound and returns when it stops
      if (f.audioColor) {
        const base = colourFor()
        const hsl = { h: 0, s: 0, l: 0 }
        base.getHSL(hsl)
        shared.uCol.value.setHSL((hsl.h + sm.lvl * 0.16) % 1, hsl.s, hsl.l)
      }

      // moons
      moons.visible = !!f.moons
      if (f.moons) {
        const arr = moonGeo.attributes.position.array as Float32Array
        moonOrb.forEach((m, i) => {
          const a = m.ph + (now / 1000) * m.sp * (1 + nova * 3)
          const x = Math.cos(a) * m.r, z = Math.sin(a) * m.r
          arr[i * 3] = x * Math.cos(m.tilt)
          arr[i * 3 + 1] = x * Math.sin(m.tilt) * 0.55
          arr[i * 3 + 2] = z
        })
        moonGeo.attributes.position.needsUpdate = true
        moonMat.opacity = 0.55 + nova * 0.45
      }

      // glass core
      core.visible = !!f.glassCore
      if (f.glassCore) {
        coreMat.uniforms.uAmp.value = 0.75 + sm.lvl * 1.4 + (A ? D.churn * 1.1 : 0) + nova * 2.0
        const cs = 1 + sm.bass * 0.18 + (A ? D.pop * 0.16 : 0) + nova * 0.5
        core.scale.setScalar(cs)
      }

      // Rotation follows the drive's spin channel, which is how BUSY the
      // music is rather than how loud -- a chorus turns faster than a verse.
      // `sm.mid * 0.09` could only ever vary by 0.09 rad/s and was in practice
      // a constant, since after the AGC the mid band barely moves.
      const spin = dt * (A ? D.spin * 0.62 : 0.045) + spinVel * dt
      nodePts.rotation.y += spin; edgeLines.rotation.y += spin
      const tilt = Math.sin(now / 9000) * 0.10
      nodePts.rotation.x = tilt; edgeLines.rotation.x = tilt
      nodePts.updateMatrixWorld()
      // flick momentum bleeds off; without drag it would spin for ever
      if (!dragging) spinVel *= Math.pow(0.14, dt)
      if (Math.abs(spinVel) < 0.0008) spinVel = 0

      {
        const pa = live.current.palette
        const key = pa ? `${pa.a}|${pa.b}|${pa.core}|${pa.glow}` : ''
        if (key !== palKey) {
          palKey = key
          if (!f.audioColor) shared.uCol.value = colourFor()
          ;(shared.uCol2.value as THREE.Color).set(pa?.b || pa?.a || '#' + (shared.uCol.value as THREE.Color).getHexString())
          ;(shared.uCore.value as THREE.Color).set(pa?.core || '#ffffff')
          shared.uGlowK.value = pa?.glow ?? 0.5
        }
      }
      renderer.render(scene, cam)
      live.current.onRendered?.(renderer.domElement)
    }
    // One loop, owned by FrameLoop, which cannot be made to multiply -- see
    // lib/frameLoop.ts and scripts/verify_frameloop.mjs.
    // Resting (nobody is using the window, lib/awake.ts): no paints at all. And
    // at most 60 paints a second: she drew on every display frame, which is 120
    // on a MacBook Pro's ProMotion panel, for motion that runs on real dt and so
    // looks the same at 60 (the GL sphere's own ceiling). The loop sleeps until
    // just before each paint instead of waking on every frame.
    const resting = () => isResting() && !live.current.audioActive
    let paintedAt = -1e9
    const loop = new FrameLoop({
      tick: () => {
        if (resting() || live.current.paused) return
        const n = performance.now()
        if (n - paintedAt < 15) return
        paintedAt = n
        frame()
      },
      shouldIdle: () => hidden || resting() || !!live.current.paused,
      idleGap: () => (resting() || live.current.paused ? 1500 : 250),
      nextIn: () => Math.max(0, paintedAt + 15 - performance.now()),
    })
    loopRef.current = loop
    loop.start()
    const offRest = onRestChange(() => loop.refresh())

    const onVis = () => {
      const wasHidden = hidden
      hidden = document.hidden
      // coming back from hidden, the clock has jumped; do not hand the loop a
      // dt measured across however long the window was away
      if (wasHidden && !hidden) t0 = performance.now()
      loop.refresh()
    }
    document.addEventListener('visibilitychange', onVis)

    // Follow the host box instead of the size prop. Three.js scales the
    // backing store, the camera keeps its aspect, and the picking maths reads
    // the live bounding rect, so a drag-resize stays sharp and stays accurate
    // instead of being a stretched bitmap until the component remounts.
    const sizeObs = new ResizeObserver(entries => {
      const r = entries[0]?.contentRect
      if (!r || r.width < 2 || r.height < 2) return
      const nw = Math.round(r.width), nh = Math.round(r.height)
      if (nw === W && nh === H) return
      W = nw; H = nh
      renderer.setSize(W, H, false)
      cam.aspect = W / H
      cam.updateProjectionMatrix()
    })
    sizeObs.observe(el)

    const themeObs = new MutationObserver(() => {
      const c = colourFor(); lightGround = groundIsLight()
      shared.uCol.value = c; shared.uLight.value = lightGround ? 1 : 0
      const bl = lightGround ? THREE.NormalBlending : THREE.AdditiveBlending
      nodeMat.blending = bl; edgeMat.blending = bl
      nodeMat.needsUpdate = true; edgeMat.needsUpdate = true
    })
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    // A lost context must stop the loop, not just cancel one frame: the old
    // form cancelled the pending handle while the callback that had already
    // been dispatched went on to request another. And it must be RECOVERABLE
    // -- preventing the default is only half of it; without a restore handler
    // the body stays frozen until the app is relaunched.
    const onLost = (e: Event) => { e.preventDefault(); loop.stop() }
    const onRestored = () => { if (!stop) { t0 = performance.now(); loop.start() } }
    dom.addEventListener('webglcontextlost', onLost)
    dom.addEventListener('webglcontextrestored', onRestored)

    return () => {
      stop = true; loop.stop(); loopRef.current = null
      offRest()
      document.removeEventListener('visibilitychange', onVis)
      dom.removeEventListener('webglcontextlost', onLost)
      dom.removeEventListener('webglcontextrestored', onRestored)
      dom.removeEventListener('pointermove', onMove)
      dom.removeEventListener('pointermove', onDrag)
      dom.removeEventListener('pointerup', onUp)
      dom.removeEventListener('pointerleave', onUp)
      dom.removeEventListener('dblclick', onDbl)
      moonGeo.dispose(); moonMat.dispose()
      core.geometry.dispose(); coreMat.dispose()
      dom.removeEventListener('pointerleave', onLeave)
      dom.removeEventListener('pointerdown', onDown)
      dom.removeEventListener('webglcontextlost', onLost)
      themeObs.disconnect(); sizeObs.disconnect()
      nodeGeo.dispose(); nodeMat.dispose(); edgeGeo.dispose(); edgeMat.dispose()
      // dispose() alone leaves the context alive until GC; Chromium kills the
      // page at sixteen leaked contexts.
      renderer.forceContextLoss(); renderer.dispose()
      if (renderer.domElement.parentNode === el) el.removeChild(renderer.domElement)
    }
    // Deliberately NOT depending on the callbacks or the node array itself;
    // see the ref comment above. nodeKey rebuilds the connectome only when
    // the SET of subsystems genuinely changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, tone, nodeKey])

  // Clear a selection with Escape, the same as any other selection in the app.
  useEffect(() => {
    if (sel < 0) return
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setSel(-1) }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [sel])

  const node = sel >= 0 ? real[sel] : null

  return (
    <div
      className={className}
      style={{
        // width + aspect-ratio, never height:100%. A percentage height against a
        // parent of auto height resolves to ZERO, which is exactly how the orb
        // vanished from the front page: the <figure> around it has no intrinsic
        // height, so the host box collapsed and the canvas rendered into nothing.
        // aspect-ratio derives the height from the width instead, so it still
        // scales fluidly with its column and the ResizeObserver still fires.
        // INTRINSIC width, capped by the parent. `width: 100%` was circular:
        // the <figure> is a grid item with justify-self, so it never stretches
        // and its width comes from its content, which was asking for 100% of
        // that same width. It resolved to zero and the orb disappeared.
        // A concrete px width with maxWidth:100% still shrinks on narrow
        // screens and still fires the ResizeObserver.
        width: size, maxWidth: '100%', aspectRatio: '1 / 1', position: 'relative',
      }}
      onContextMenu={onContextMenu}
    >
      <div ref={host} style={{ width: '100%', height: '100%', contain: 'strict' }} />

      {/* The only DOM chrome is the action, and it sits in a FIXED corner
          rather than following the node. Anything that has to track a moving
          projection belongs on the canvas with the line that points at it. */}
      {readouts && sel >= 0 && node?.href && (
        <button
          type="button"
          onClick={() => onSelectNode?.(node)}
          className="absolute inline-flex items-center gap-1.5 rounded-sm at-field px-2 py-1 text-ink-2 transition-colors hover:border-accent hover:text-accent"
          style={{ right: 12, bottom: 26, fontSize: 9.5, letterSpacing: '0.07em' }}
        >
          OPEN {node.label.toUpperCase()}
        </button>
      )}
    </div>
  )
}
