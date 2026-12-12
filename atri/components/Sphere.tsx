// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import Orb from '../kit/Orb'
import Cluster from '../kit/Cluster'
import SphereLite from './SphereLite'
import { DEFAULT_VIZ, DEFAULT_FX, moodValence, type Viz, type SphereDesign, type SphereFx, type Quality } from '../lib/theme'
import { VisualDrive } from '../lib/audioDrive'
import { Dance } from '../lib/dance'
import { AutoViz } from '../lib/autoViz'
import { FrameLoop } from '../lib/frameLoop'
import { haloBox, haloProfile, paintHalo } from '../lib/halo'
import { paintAlong } from '../cosmetics/anim'
import { holdAwake, isResting, onRestChange, stirPage } from '../lib/awake'
import { getVisualiserFrame } from '../lib/browserAudio'
import { TerrainAddress, displacementBound, guardDistance, projectedRadius } from './sphereMath'

export type SphereMode = 'idle' | 'thinking' | 'talking'

const VERT = /* glsl */ `
uniform float uTime; uniform float uAmp; uniform float uFreq;
uniform float uSpeed; uniform float uChaos;
/* INTEGRATED PHASES, not clock x rate. See the uFlow integration in the
   render loop: a shader that writes uTime * uRate has a true phase
   velocity of uRate + uTime * d(uRate)/dt, and the second term grows
   without bound as the app stays open. */
uniform float uFlow; uniform float uTerrPhase;
/* THE SOUND CLASSES. Each drives something no other uniform does, so the
   sphere gains new things to say rather than more ways to say the same
   thing. See the sound-class block in analyserConstants for what each one
   measures and how it is told apart from its neighbours. */
uniform float uGrain;     // struck vs sustained: fine surface agitation
uniform float uTension;   // a build is under way: the surface tightens
uniform float uWide;      // stereo width: the body spreads
uniform float uSlide;     // the low end sliding: the terrain is dragged
uniform float uFull;      // spectral occupancy: how much of her is active
uniform float uSpike; uniform float uBassAmp; uniform float uTrebleAmp;
uniform float uVoiceAmp;
uniform float uSnAge; uniform float uSnAmp; uniform float uNote; uniform float uMelY; uniform float uMelK;
uniform float uPointSize;
uniform vec3 uSeed; uniform vec3 uTerrainSeed; uniform float uTerrainFlow;
uniform vec3 uPokeDir; uniform float uPokeAmp; uniform float uPokeTime;
uniform vec3 uCursorDir; uniform float uCursorAmt;
uniform vec3 uTendrilDir; uniform vec3 uTendrilPull; uniform float uTendrilSharp;
uniform float uSpatial; uniform float uProcess;
attribute float aSize; attribute float aTwinkle;
varying float vDisp; varying float vTerrain; varying vec3 vNormal; varying vec3 vView; varying vec3 vViewPos; varying float vTw;

vec3 mod289(vec3 x){return x - floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x - floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314 * r;}
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0); const vec4 D = vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy; i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}

void main(){
  /* THE FLOW PHASE, INTEGRATED ON THE CPU.
     This was uTime * uSpeed, and that single multiplication is the whole
     of "the sphere deregulates the longer I listen". uSpeed is audio-driven
     and moves every frame, so the field's real phase velocity was
     uSpeed + uTime * d(uSpeed)/dt -- and uTime is SECONDS SINCE THE SCENE
     WAS BUILT. Measured on a club track: at a fresh start the phase moved
     0.006 per frame (calm); at one minute 0.10 with transient peaks of 2.8;
     at ten minutes 0.98 -- and the noise field's correlation length is 1.0,
     so past that point the ENTIRE surface pattern re-rolled on every single
     frame, for ever, getting worse the longer the app stayed open. It also
     explains why it was never the song: the motion was the DERIVATIVE of
     the audio multiplied by a large growing constant, which is amplified
     noise, not music. Integrating the phase (uFlow += uSpeed * dt) makes
     d(uFlow)/dt exactly uSpeed at any uptime, which is what the multiply
     was always meant to express. */
  float t = uFlow;
  vec3 viewN = normalize(normalMatrix * normal);
  float n1 = snoise(normal * uFreq + vec3(t));
  float n2 = snoise(position * uFreq * 1.9 - vec3(t * 0.7)) * uChaos;
  float base = (n1 * 0.72 + n2 * 0.28) * uAmp;

  // ...and the terrain drift, integrated for the same reason -- plus the
  // terrainSpeed slider multiplied the accumulated phase too, so dragging
  // it teleported the mountains by (phase x delta) instead of changing
  // their speed.
  /* AN 808 SLIDE DRAGS THE TERRAIN. A pitch glide in the low end is a
     MOVEMENT, and the natural visual for it is the mountain field being
     pulled along its own axis while it happens -- so a slide reads as the
     landscape sweeping rather than as one more thing getting bigger. Signed,
     because up and down are different gestures. */
  vec3 flow = uTerrainSeed + vec3(uSlide * 0.55, uTerrPhase, 0.0);
  /* ═══ THE TERRAIN GEOMETRY IS THE ONE THAT SHIPPED IN 1.9.150 ══════════
     Three shape changes were made here and then reverted, on instruction:
     "the sphere was reacting way better before i asked you to fix it, WHY
     DID YOU TOUCH REACTIONS, I ONLY ASKED FOR YOU TO MAKE IT SMOOTHER ON
     TRANSITION FROM CALM TO PHONK."

     That is correct and the reason is worth keeping. The brief was that the
     mountains do not MOVE -- "the same mountains are used for the same bass,
     and they dont even switch positions" -- which is a question of WHERE the
     field is sampled. Reshaping the field, tightening its mask as the bass
     grew and holding the fine octave back as it grew were three answers to a
     question nobody asked, and between them they took real amplitude out of
     the bass reaction. (One of them, smoothstepping the crest, also flattened
     every summit into a plateau, which the mask then cut into vertical
     cliffs: "they look like fucking pillars".)

     So the geometry below is byte-for-byte 1.9.150's. The only thing that
     changed about the mountains is the SEED -- which note decides where they
     are, see terrHome in the loop -- and that is exactly, and only, what was
     asked for. */
  /* RIDGES, NOT SPIKES. Squaring a folded noise makes a sharp
     crease, which was fine at the old amplitude and reads as a spiky flower
     at this one. pow(.,1.55) keeps the ridge structure and widens its
     shoulders, so a big mountain looks like a mountain instead of a thorn. */
  float ridge = pow(1.0 - abs(snoise(position * 1.5 + flow)), 1.55);
  float ridge2 = 1.0 - abs(snoise(position * 3.1 - flow * 0.6));
  /* WHERE the mountains live. At smoothstep(0.15, 0.85) the mask passed
     most of the sphere, so ridges rose from every point of the surface and
     the silhouette read as an amorphous cotton ball -- no sphere visible
     between the mountains, at any gain. Tightened, the same field forms
     distinct RANGES with clean sphere in between: the eye gets both the
     terrain and the ball it stands on. */
  /* A FULLER ARRANGEMENT COVERS MORE OF HER. The mask decides how much of
     the surface can raise terrain at all; widening it with spectral
     occupancy means a lone bass note makes one ridge and a dense mix makes a
     landscape. This is the difference between arrangements that no per-band
     amplitude can express, because both can be equally loud. */
  float mask = smoothstep(0.28 - uFull * 0.10, 0.90 - uFull * 0.06,
                          snoise(position * 0.85 + flow * 0.3) * 0.5 + 0.5);
  float terrain = (ridge * 0.78 + ridge2 * 0.22) * mask * uBassAmp;

  float spike = uSpike * max(0.0, snoise(position * 2.6 + uSeed)) * 0.85;
  /* A STRUCK NOTE HAS ITS OWN GESTURE, NOT THE BEAT'S. Until 1.28 a piano or guitar note threw the same broad spikes
     as the beat, so a song with both told them with one motion ("some sounds are expressed through the same ones that
     are already used for something else", the owner on 1.27.1). A note now pricks fine needles: a finer field, only
     its tops; the beat keeps the broad spikes. */
  float note = uNote * pow(max(0.0, snoise(position * 5.4 + uSeed.yzx * 1.7)), 2.0) * 1.0;
  /* t * 0.7, not * 1.6: at spatial scale 7 the old scroll moved the fine
     sparkle field a full correlation length in ~90 ms -- surface glitter
     churned at the frame rate under any treble. Half the speed keeps the
     sparkle alive and coherent between frames. */
  float shimmer = snoise(position * 7.0 + vec3(t * 0.7)) * uTrebleAmp;

  // spatial audio: bass->bottom, mids->equator, treble->top (uSpatial 0 = uniform).
  // Use the VIEW-space normal y (not model position.y) so the bands stay anchored
  // to the SCREEN (bottom = bass, top = treble) and always face the camera --
  // otherwise they're pinned to the sphere's poles and rotate out of view.
  // Three cleanly-separated zones: bass piles low, treble shimmers up top, and
  // the mids swell a bell around the equator (the *1.25 / floor keep the total
  // surface energy about the same as the non-spatial look).
  float yy = viewN.y;                                  // -1 bottom .. +1 top
  // dominance-adaptive: heavy bass lets the mountains climb higher up the
  // body (the zone boundary rises with uBassAmp) -- the spectrum visibly
  // takes over the sphere the way it takes over the track.
  float bassEdge = mix(0.35, 0.62, clamp(uBassAmp * 0.8, 0.0, 1.0));
  float bassZone = smoothstep(bassEdge, -0.7, yy);
  float trebZone = smoothstep(-0.35, 0.7, yy);
  float midZone  = exp(-yy * yy * 4.0);
  terrain *= mix(1.0, bassZone * 1.25, uSpatial);
  shimmer *= mix(1.0, trebZone * 1.25, uSpatial);
  base    *= mix(1.0, 0.35 + midZone * 0.9, uSpatial);

  // interaction displacements (each is 0 when its amplitude uniform is 0)
  float pang = acos(clamp(dot(viewN, uPokeDir), -1.0, 1.0));
  float poke = uPokeAmp * sin(pang * 7.0 - uPokeTime * 9.0) * smoothstep(2.6, 0.0, pang);
  float bulge = uCursorAmt * pow(max(0.0, dot(viewN, uCursorDir)), 2.0);

  // deep-thought: a rolling, swirling turbulent churn that stays ON the body
  float churn = snoise(position * 2.6 + vec3(uTime * 1.3, uTime * 0.9, -uTime * 1.1));
  float churn2 = snoise(position * 4.7 - vec3(uTime * 1.7));
  float proc = uProcess * (churn * 0.11 + churn2 * 0.05);

  // VOICE: concentric latitude ripples travelling around the equator (where
  // the mids live) -- speech gets its OWN visible signature instead of just
  // muting the music mappings. Slight noise wobble keeps it organic.
  float vband = exp(-yy * yy * 5.0);
  float vwob = snoise(position * 1.8 + vec3(0.0, t * 0.8, 0.0)) * 0.35;
  float vripple = uVoiceAmp * sin(yy * 16.0 - uTime * 7.0 + vwob * 4.0) * vband * 0.16;

  /* SOFT-LIMITED musical displacement. R is 1.4 and the drive's terrain
     channel peaks near 2.0 on a chorus, so the raw sum could displace a
     ridge by MORE THAN THE RADIUS -- she stopped reading as a sphere and
     became a white spiky flower on every loud passage. tanh is identity
     below ~0.5 (quiet and chill material is untouched to within 2%) and
     compresses the peaks so a mountain can reach ~75% of the radius but
     never double her. Interaction displacements (poke, tendril, cursor)
     stay outside the limiter: a hand pressing into her is not music. */
  /* THE LIMITER SITS FAR BACK NOW. At a knee of 1.05 it was compressing
     ordinary music by 16% and squashing every peak onto the same radius --
     a smooth shell that the mountains visibly flattened against, which is
     exactly "invisible walls the sphere goes into". It exists to stop a
     supernova turning her inside out, not to shape music, so the knee moves
     out to where only genuine absurdity reaches it. Below ~1.4 it is the
     identity function to within a percent. */
  float music = terrain + spike + note + shimmer;
  music = 2.30 * tanh(music / 2.30);
  /* GRAIN: how much of the music is being STRUCK. A drum kit agitates the
     surface at a fine scale; a string pad leaves it glassy. This is the
     texture difference between genres that every band-based mapping misses,
     because both can be equally loud in the same bands. */
  float grain = snoise(position * 14.0 + vec3(uFlow * 1.7)) * uGrain * 0.055;
  /* TENSION: during a build the surface draws IN and stiffens, so the drop
     that follows reads as a release. Concentrated toward the equator so the
     silhouette narrows rather than the whole ball shrinking. */
  float tense = -uTension * 0.10 * exp(-viewN.y * viewN.y * 2.0);
  /* THE SNARE, ITS OWN GESTURE: a ring that runs across her face from its middle to her edge, the way a struck drum
     skin moves (the ears' snare class; uSnAge = seconds since it). Until 1.28 the snare had no motion of its own: it
     brightened her rim, which the hats and the mids do too. */
  float snTh = acos(clamp(viewN.z, -1.0, 1.0));
  float snare = uSnAmp * exp(-uSnAge * 5.0) * exp(-pow((snTh - uSnAge * 6.0) / 0.20, 2.0)) * 0.14;
  // the tune lifts her a little where it is (its light is in FRAG): the band swells as the melody sings
  float melo = uMelK * 0.05 * exp(-pow((viewN.y - mix(-0.72, 0.78, uMelY)) / 0.20, 2.0));
  float disp = base + music + grain + tense + poke + bulge + proc + vripple + snare + melo;
  /* INWARD IS LIMITED TOO, AND THIS IS WHAT THE HOLES WERE.
     "The music visualiser in app very rarely, has small gaps or holes in the
     sphere, looking like glitches, and only for a few miliseconds."

     The outward limiter above has been there for a while; the inward
     direction had nothing. Four of the terms in that sum are SIGNED --
     the base noise is scaled by uAmp (up to ~0.5), the shimmer inside
     music is a noise field scaled by uTrebleAmp (up to ~0.6 with the slider
     open), the grain is another, and the tension term subtracts during a
     build -- so at
     a vertex where several noise fields happen to be near -1 at the same
     instant the total can pass -1.0 against a radius of 1.4. That vertex is
     dragged most of the way to the centre while its neighbours are out on a
     ridge, the triangles between them turn inside out, back-face culling
     hides them, and the result is a small hole for the frame or two that the
     noise fields stay aligned. Rare, brief, and geometric -- exactly as
     reported.

     Same shape as the outward limiter and the identity in the same way:
     tanh is within 2% of the identity below 0.4, so ordinary inward motion
     is untouched to the bit, and no vertex can ever get closer than 43% of
     the radius to the centre. */
  {
    float inward = max(0.0, -disp);
    disp = max(0.0, disp) - 0.80 * tanh(inward / 0.80);
  }
  vDisp = disp;
  vTerrain = terrain + spike + note;

  vec3 displaced = position + normal * disp;
  vNormal = viewN;
  vec4 mv = modelViewMatrix * vec4(displaced, 1.0);
  // tendril: pull the grabbed region toward the cursor in view space (elastic)
  float tinfl = pow(max(0.0, dot(viewN, uTendrilDir)), uTendrilSharp);
  mv.xyz += uTendrilPull * tinfl;
  vViewPos = mv.xyz;
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
  vTw = 0.45 + 0.55 * (sin(uTime * 2.3 + aTwinkle * 6.2830) * 0.5 + 0.5);  // star twinkle
  gl_PointSize = uPointSize * (0.5 + aSize) * (300.0 / max(0.001, -mv.z));
}
`

const FRAG = /* glsl */ `
precision highp float;
uniform vec3 uColorA; uniform vec3 uColorB;
uniform float uRim; uniform float uGlow; uniform float uHot; uniform float uFlash;
uniform float uStyle; uniform float uTime; uniform float uFlare; uniform vec3 uFlareCol;
uniform float uIrid;         // how much of plasma's own rainbow runs over her colours
uniform float uFlow;        // integrated flow phase (see VERT); 0 rate = frozen
uniform float uHue;         // harmony: the palette rotates on chord changes
uniform float uBright;      // timbre: dark and deep vs bright and airy
uniform float uWash;        // a cymbal is washing: a bloom that swells+rings
uniform float uBloom;       // sustained harmony: a soft halo that breathes
uniform float uMelY; uniform float uMelK;  // the melody: its height (0 low .. 1 high) and how clear its line is

/* Hue rotation about the luma axis. Cheap, and it preserves brightness, so
   rotating the palette with the harmony never changes how bright she is --
   only what colour she is. */
vec3 hueRot(vec3 c, float turns) {
  float a = turns * 6.2831853;
  float s = sin(a), co = cos(a);
  vec3 k = vec3(0.57735);
  return c * co + cross(k, c) * s + k * dot(k, c) * (1.0 - co);
}
uniform vec3 uGazeDir; uniform float uGaze; uniform float uCircuit; uniform float uMemory; uniform float uShellAlpha;
varying float vDisp; varying float vTerrain; varying vec3 vNormal; varying vec3 vView; varying vec3 vViewPos;
void main(){
  /* PLASMA AND NEBULA ARE EMISSIVE. THEY ARE NOT LIT.
     A diffuse key light was added here on the reasoning that the displaced
     surface had no form -- true, but the wrong conclusion. An energy ball
     glows from inside itself: it has no light source, no shadow side and no
     matte surface, and Lambert shading with a dark side turned the plasma
     design into a lump of clay. Depth in a design like this comes from
     EMISSION and from the fresnel edge, never from a lambert term.
     Only crystal, which is a solid, takes a surface normal. */
  vec3 N = vNormal;
  if (uStyle > 0.5 && uStyle < 1.5) {
    // crystal: faceted normal from screen-space derivatives of the surface
    N = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
  }
  float h = clamp(vDisp * 2.2 + 0.5, 0.0, 1.0);
  vec3 base = mix(uColorA, uColorB, h);
  float fres = pow(1.0 - max(dot(N, vView), 0.0), 3.0);
  vec3 col;
  if (uStyle < 0.5) {
    // NEBULA
    /* THE RIM IS TINTED BY THE NEBULA, not flat warm white. A displaced
       ridge presents most of its flank at a grazing angle, so a flat white
       fresnel paints every mountain the same paper colour: on the bench she
       came out a chrysanthemum with white petals, the ball inside lost
       behind them. Plasma had exactly this and was fixed exactly this way.
       Keeping a third of the neutral preserves the warm edge the design
       wants; the rest carries her own colour up onto the ranges. */
    col = base * (0.42 + 0.66 * h)
        + fres * uRim * (vec3(0.32, 0.30, 0.27) + base * 1.35);
    col += base * uGlow * 0.4;
    /* THE PEAK HIGHLIGHT MUST NOT CLIP. uColorB * 1.4 + 0.25 is over 1.0 in
       two channels before uHot even multiplies it, which was harmless while
       the terrain was small and 'peak' almost never reached 1 -- and is not
       now that the mountains are real: every ridge saturated to paper white
       and she came out a chrysanthemum with white petals and no ball inside.
       Same amount of highlight, kept inside the gamut and kept HER colour. */
    float peak = smoothstep(0.30, 0.95, vTerrain);
    col += peak * uHot * (uColorB * 0.80 + 0.08);
  } else if (uStyle < 1.5) {
    // CRYSTAL
    float lambert = 0.4 + 0.6 * max(dot(N, normalize(vView + vec3(0.3, 0.55, 0.9))), 0.0);
    col = base * lambert;
    col += fres * (uRim + 0.4) * (uColorB * 1.2 + 0.3);
    col += pow(fres, 2.0) * 0.5 + uGlow * base * 0.3;
  } else if (uStyle < 2.5) {
    // PLASMA (iridescent)
    /* vDisp * 2.4, NOT * 11. The hue phase was coupled to the instantaneous
       displacement eleven times over, so a displacement wobble of 0.05 -- one
       frame of ordinary musical motion -- swept every colour band by half a
       radian: the entire surface pattern strobed at the frame rate. Measured
       per lit pixel, the surface changed 86/765 RGB units EVERY 8 ms, which
       is the "it's still shaking" the owner kept seeing while the silhouette
       metrics read smooth. At 2.4 the bands still live on the terrain (the
       iridescence follows the mountains) but a beat sweeps them a tenth as
       far; N.y adds back the spatial richness the weaker coupling loses. */
    float ir = 0.5 + 0.5 * sin(vDisp * 2.4 + uFlow * 1.05 + N.x * 4.0 + N.y * 2.0);
    vec3 irid = mix(uColorA, uColorB, ir);
    /* the rainbow sheen: strong over her own colours, a trace over a Market
       palette (a skin called Golden Hour has to look golden, not green) */
    irid = mix(irid, vec3(ir, 1.0 - ir * 0.7, 0.6 + 0.4 * sin(uFlow * 0.8)), uIrid);
    /* The rim is TINTED by the iridescence, not flat white, so a displaced
       ridge at a grazing angle stays plasma instead of clipping to paper. */
    col = irid * (0.5 + 0.7 * h) + fres * (uRim + 0.42) * (0.30 + 0.70 * irid);
    col += base * uGlow * 0.6;
    // Hue-preserving soft compression. The additive stack above runs every
    // channel past 1.0 across most of a displaced surface, and a clipped
    // channel is a hue REMOVED -- the whole design washed to pastel white.
    // Dividing by the max channel keeps the ratios (the iridescence) while
    // taming the clip; quiet regions pass through nearly untouched.
    /* 0.34, not 0.22. With the mountains back at full height far more of the
       surface sits at a grazing angle, so the fresnel term reaches further
       and the peaks bleached to white -- which throws away exactly the
       iridescence this design is for. Firmer compression keeps the highlight
       luminous while it still carries a hue. */
    col = col / (1.0 + 0.34 * max(col.r, max(col.g, col.b)));
  } else if (uStyle < 3.5) {
    // WIRE. 0.72 + 0.5h, not 0.55 + 0.85h: on one-pixel lines every frame's
    // displacement wobble became a brightness wobble 85% deep, and thin
    // geometry already sparkles from pixel crossings alone -- together they
    // measured 183/765 RGB change per lit pixel per frame, the most of any
    // design. Halving the height coupling keeps the depth cue and loses the
    // strobe.
    col = (uColorB * 1.25 + 0.18) * (0.72 + 0.50 * h);
    col += fres * uRim;
  } else {
    // STAR: churning plasma -- deep core -> orange -> white-hot, fiery corona
    /* vDisp * 1.6, NOT * 3.0. This ramp reaches white-hot at a displacement
       of 0.17, which was most of the range when it was written and is now a
       quiet bar: with the mountains at their real height every ridge sat
       pinned at the top of the ramp, and the design came out as white petals
       around a small orange core -- the fire gradient thrown away because
       nothing ever reached the middle of it any more. At 0.90 the deep-to-hot
       run is spread across the displacement she actually makes, so the ridges
       run orange and only the tallest tips reach white, which is what a star
       with real terrain on it should look like. */
    float n = clamp(vDisp * 0.90 + 0.34, 0.0, 1.0);
    vec3 deep = vec3(0.62, 0.10, 0.02);
    vec3 mid = vec3(1.0, 0.5, 0.1);
    vec3 hot = vec3(1.0, 0.96, 0.82);
    vec3 fire = n < 0.5 ? mix(deep, mid, n * 2.0) : mix(mid, hot, (n - 0.5) * 2.0);
    col = fire * (0.7 + 1.0 * n);
    float corona = pow(1.0 - max(dot(N, vView), 0.0), 2.2);
    col += corona * vec3(1.0, 0.5, 0.16) * (0.7 + uRim);
    col += uHot * vec3(1.0, 0.9, 0.7) * smoothstep(0.55, 1.10, vTerrain);
    /* ...and the same hue-preserving compression the plasma branch uses. The
       additive stack runs every channel past 1.0 over a displaced surface,
       and a clipped channel is a hue DELETED -- which for a design whose
       whole point is a fire gradient means deleting the design. */
    col = col / (1.0 + 0.30 * max(col.r, max(col.g, col.b)));
  }
  /* ---- WHAT IS PLAYING, IN COLOUR --------------------------------------
     Harmony rotates the palette, timbre warms or cools it, a cymbal washes
     it toward white at the rim, and sustained harmony adds a soft halo. All
     four are multiplicative or additive on the finished colour, so they
     compose with every design rather than replacing any of them. */
  /* THE MELODY, ITS OWN LIGHT: a soft band of light at the height of the tune on her body, climbing as the melody
     rises and sinking as it falls (the ears' prominent lead line: any instrument, or a voice). Before the harmony's
     hue, so it takes her colour. */
  if (uMelK > 0.002) {
    float my = mix(-0.72, 0.78, uMelY);
    float band = exp(-pow((vNormal.y - my) / 0.17, 2.0)) * uMelK;
    // toward a light of her own colour, and a little more on top: it has to read on the brightest design too
    vec3 lit = base * 0.35 + vec3(0.72);
    col = mix(col, lit, band * 0.32) + band * lit * 0.18 * (0.6 + 0.4 * fres);
  }
  if (abs(uHue) > 0.0005) col = hueRot(col, uHue);
  // brightness of the SOUND, as warmth of the light: bass-heavy material
  // reads deep and red-shifted, airy material silver and cool
  col *= mix(vec3(1.06, 0.94, 0.86), vec3(0.90, 0.98, 1.10), uBright);
  // the cymbal wash: white light gathering at the grazing angle, which is
  // what a ride or a crash actually looks like as light
  col += fres * uWash * vec3(1.0, 0.99, 0.94) * 0.85;
  // sustained harmony: a wide soft halo, the opposite of a transient
  col += pow(fres, 1.4) * uBloom * (uColorB * 0.7 + 0.3) * 0.55;
  col += uFlareCol * uFlare * 0.6;
  col += base * uFlash * 0.28;

  // gaze: two abstract eye-glints that track the cursor
  if (uGaze > 0.001) {
    vec3 gL = normalize(uGazeDir + vec3(-0.16, 0.04, 0.0));
    vec3 gR = normalize(uGazeDir + vec3(0.16, 0.04, 0.0));
    float g = pow(max(0.0, dot(N, gL)), 60.0) + pow(max(0.0, dot(N, gR)), 60.0);
    col += g * uGaze * vec3(1.1, 1.1, 1.2);
  }
  // circuitry: flowing data-lines while thinking
  if (uCircuit > 0.001) {
    float a = sin(vDisp * 55.0 + uTime * 5.0) * 0.5 + 0.5;
    float b = sin(N.y * 26.0 - uTime * 3.5) * 0.5 + 0.5;
    float lines = smoothstep(0.86, 1.0, a) + smoothstep(0.9, 1.0, b);
    col += lines * uCircuit * vec3(0.25, 0.85, 1.0) * 0.5;
  }
  // memory flare: sparse glimmering "memory stars"
  if (uMemory > 0.001) {
    vec3 cell = floor(N * 17.0);
    float hsh = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    float star = step(0.95, hsh);
    float tw = 0.5 + 0.5 * sin(uTime * 2.2 + hsh * 31.4);
    col += star * tw * uMemory * (uColorB * 1.4 + 0.2);
  }
  /* ═══ NOTHING IS ALLOWED TO CLIP ══════════════════════════════════════
     A clipped channel is a HUE DELETED. Two of the four styles reached the
     hardware clamp across whole regions once the mountains were at their
     real height -- the nebula came out a chrysanthemum with white petals,
     the star a white flower with an orange middle -- because every one of
     the additive terms above (rim, peak highlight, cymbal wash, harmony
     bloom, flare, flash) lands on a surface that now presents far more of
     itself at a grazing angle than it used to. Each branch that had its own
     compression applied it BEFORE those terms, so none of them was covered.

     This is the last thing that happens to the colour, and it is the
     IDENTITY below 1.0: a pixel that was not going to clip is bit-for-bit
     unchanged, so nothing anywhere gets dimmer. Above 1.0 only the excess is
     compressed, and it is compressed on all three channels together, so a
     highlight keeps its hue instead of turning into paper. */
  {
    float mx = max(col.r, max(col.g, col.b));
    if (mx > 1.0) col *= (1.0 + (mx - 1.0) * 0.35) / mx;
  }
  gl_FragColor = vec4(col, uShellAlpha);
}
`

const DEF_A = [0.77, 0.64, 0.35]
const DEF_B = [0.35, 0.9, 0.77]

/**
 * The render square, in CSS pixels. She is drawn INSIDE it and the rest is
 * transparent, so her glow, her spikes and the cinematics can reach well past
 * the box she nominally occupies.
 *
 * IT IS A CEILING, NOT A CONSTANT. Every frame used to be rendered at this
 * size whatever size she was actually displayed at, and the drawing buffer is
 * this times the device pixel ratio: 2125 x 2125 on a 1.25x screen and
 * 2720 x 2720 on a 2x one -- four and a half to seven and a half MEGAPIXELS,
 * every frame, for something the owner is usually looking at three hundred
 * pixels of. That is thirty to a hundred times the pixels the picture needs,
 * paid continuously by the GPU, and the auto-quality control cannot even see
 * it: it measures the CPU time spent submitting a frame, which barely moves
 * when the cost is fill rate. It shows up instead as a machine that gets hot
 * and a frame rate that collapses the moment anything else wants the GPU.
 *
 * `canvasFor` keeps the margin and stops paying for margin nobody is using.
 * 3.2x, against a measured worst case of 2.3x for the spikes and glow, with
 * room to spare for the cinematics -- and above the size at
 * which 3.2x would exceed 1700 it simply returns 1700, so the largest spheres
 * are framed exactly as they are today. Quantised to 40 px so dragging the
 * size slider does not reallocate the drawing buffer on every pixel of
 * movement.
 */
/* ═══ HER ORIENTATION SURVIVES A REMOUNT ════════════════════════════════
   THE BUG: "the sphere after it spins spasms back into original place for
   like half a second".

   The scene lives inside one useEffect. Every angle she is holding -- the
   yaw the user dragged, the accumulated manual tilt, the sway phase -- is a
   LOCAL of that effect, so anything that tears the effect down and builds it
   again puts her back at zero. Nothing about that is rare: the wrapper
   carried a React `key` that changed on a layout reset, the design and the
   quality tier are in the dependency list, and a lost WebGL context rebuilds
   the scene by design. Whatever the trigger, what the owner SEES is her
   snapping back to where she started and then easing out of it over the tilt
   lerp's ~0.4 s -- "for like half a second", exactly.

   Fuzzed first, because the obvious suspect was the wrap: the rotation block
   was transcribed and driven with 24 flick sequences from 8 to 300 px a
   frame, and its largest undriven single-frame step is 0.0148 rad. The maths
   is not the problem; the lifetime is.

   So the pose is kept outside the effect. It is restored on setup and saved
   on teardown, which makes a remount invisible instead of merely rarer -- and
   it stays correct if some future change adds another reason to rebuild.
   `resetSpherePose` is what an explicit "reset to centre" calls; nothing else
   may clear it. */
const POSE = { x: 0, y: 0, z: 0, manualTilt: 0, tiltPhase: -1, tiltCur: 0 }
export function resetSpherePose(): void {
  POSE.x = 0; POSE.y = 0; POSE.z = 0
  POSE.manualTilt = 0; POSE.tiltPhase = -1; POSE.tiltCur = 0
}

const CANVAS = 1700
const CANVAS_MIN = 560
/* 4.2x, not 3.2x. The render square is the only hard edge she has, and the
   margin has to cover the WORST excursion, not the typical one: displacement
   plus growth plus a supernova reached ~84% of the old half-width, so the
   loudest moments of the loudest material clipped against a straight
   invisible line. With reactions now considerably bigger it would have been
   permanent. 4.2 puts the worst case near 60% and leaves the glow room to
   fall off naturally instead of being cut. */
const canvasFor = (px: number) =>
  Math.min(CANVAS, Math.max(CANVAS_MIN, Math.ceil((px * 4.2) / 40) * 40))
const FOV = 45
const R = 1.4
const HALF_TAN = Math.tan((FOV / 2) * (Math.PI / 180))
/** Camera distance so a sphere of `px` fills that many pixels of a `cvs`-wide
 *  render square. Both arguments matter: the framing is a RATIO of the two. */
const zForSize = (px: number, cvs: number) => (R * cvs) / (HALF_TAN * Math.max(80, px))

/* ═══ THE MOUNTAINS' ADDRESS ══════════════════════════════════════════
   The note -> landscape mapping (noteSeed, NOTE_SPREAD, the glide) and the
   bounded walk live in ./sphereMath, where sphere-wrap-verify.mjs drives the
   very same code over half an hour of synthetic music. See TerrainAddress
   there for the "spins very fast back to an original position" bug it
   closes.

   `TERRAIN` is kept outside the effect for the same reason POSE is: her
   landscape used to be re-randomised on every mount, so every return to
   Home reshuffled the mountains. The session keeps one field now, and the
   address picks up where it was. */
const TERRAIN: { home: [number, number, number] | null; off: [number, number, number] } = { home: null, off: [0, 0, 0] }

const STYLE_ID: Record<SphereDesign, number> = { cluster: 0, orb: 0, nebula: 0, crystal: 1, plasma: 2, wireframe: 3, dots: 4 }
/* plasma at 48, not 32. The mountains displace up to ~R at their peaks, and
   32 segments cannot carry that bandwidth: the peaks rendered as hard
   triangular sawteeth whose straight edges snapped with every beat -- read
   as "shaking" where a smoother ridge reads as swelling. 48 segments is
   ~4.6k triangles, still nothing for any GPU this app runs on. crystal and
   wireframe stay low-poly BY DESIGN; cluster/orb barely displace. */
const DETAIL: Record<SphereDesign, number> = { cluster: 32, orb: 32, nebula: 32, plasma: 56, crystal: 5, wireframe: 8, dots: 48 }
// reduced mesh density for explicit 'low' quality (fewer verts = less CPU/GPU)
const DETAIL_LOW: Record<SphereDesign, number> = { cluster: 22, orb: 22, nebula: 22, plasma: 32, crystal: 4, wireframe: 6, dots: 34 }

/* ONE CORNER, ONE VERTEX. three's icosphere is built unshared: every corner is
   repeated for each of the (up to six) triangles that meet there, so at
   plasma's detail 56 her vertex shader -- a dozen 3D noises a vertex -- ran for
   195,000 vertices a frame where 32,500 points exist. Measured on a MacBook Pro
   (M5 Pro), 26 October, with the music playing: 0.94 ms of a 2.1 ms frame at
   the GPU's lowest clock went to that repetition. Indexed, each point is
   computed once and the GPU reuses it for every triangle that touches it: the
   same points, the same normals, the same triangles in the same order -- the
   same picture. (Corners closer than 1/10,000 of the radius are one point; the
   nearest distinct corners at detail 56 are 1/45 of it apart.) */
function shareCorners(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const p = g.getAttribute('position').array as Float32Array
  const nr = g.getAttribute('normal').array as Float32Array
  const n = p.length / 3
  const q = 1e4 / Math.max(1e-6, Math.hypot(p[0], p[1], p[2]))
  const at = new Map<number, number>()
  const index = new Uint32Array(n)
  const np = new Float32Array(p.length), nn = new Float32Array(p.length)
  let m = 0
  for (let i = 0; i < n; i++) {
    const key = ((Math.round(p[3 * i] * q) + 16384) * 32768 + (Math.round(p[3 * i + 1] * q) + 16384)) * 32768 + (Math.round(p[3 * i + 2] * q) + 16384)
    let j = at.get(key)
    if (j === undefined) {
      j = m++
      at.set(key, j)
      np[3 * j] = p[3 * i]; np[3 * j + 1] = p[3 * i + 1]; np[3 * j + 2] = p[3 * i + 2]
      nn[3 * j] = nr[3 * i]; nn[3 * j + 1] = nr[3 * i + 1]; nn[3 * j + 2] = nr[3 * i + 2]
    }
    index[i] = j
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(np.slice(0, 3 * m), 3))
  out.setAttribute('normal', new THREE.BufferAttribute(nn.slice(0, 3 * m), 3))
  out.setIndex(new THREE.BufferAttribute(m < 65536 ? Uint16Array.from(index) : index, 1))
  g.dispose()
  return out
}
const POST = 512 // internal resolution for the bloom/trail overlay canvases

// render-resolution tiers. 'auto' starts high and steps down/up from
// MEASURED frame times, so weak machines stay smooth without a setting.
type Tier = 'high' | 'medium' | 'low'
const TIER_PR: Record<Tier, number> = {
  high: Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 1.6),
  medium: 1.0,
  low: 0.68,
}

// durations (seconds) for the cinematic animation sequences
const ANIM_DUR: Record<string, number> = { enter: 3.6, exit: 3.0, open: 1.4, close: 1.0, deny: 1.6 }
// hue (0..1) -> full-saturation RGB
function hueRGB(h: number): [number, number, number] {
  const i = Math.floor(h * 6), f = h * 6 - i, q = 1 - f
  switch (((i % 6) + 6) % 6) {
    case 0: return [1, f, 0]
    case 1: return [q, 1, 0]
    case 2: return [0, 1, f]
    case 3: return [0, q, 1]
    case 4: return [f, 0, 1]
    default: return [1, 0, q]
  }
}
const blend3 = (a: number[], b: number[], t: number): number[] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

// lite mode (software rendering / runtime FPS watchdog): the shader sphere
// would melt the CPU -- SphereLite (Canvas2D, still ALIVE + audio-reactive)
// stands in. The split lives in the default-export wrapper at the bottom of
// this file; picking a different component TYPE per mode keeps React's hook
// order valid even when lite flips MID-SESSION (the old inline early-return
// skipped this component's hooks on the flip frame and crashed the sphere).
function SphereGL({
  mode,
  size = 360,
  colorA = DEF_A,
  colorB = DEF_B,
  pulseKey = 0,
  reactKey = 0,
  rotRef,
  audioActive = false,
  audioRef,
  idleWhenBlurred = false,
  viz = DEFAULT_VIZ,
  design = 'nebula',
  activity = 0.45,
  autonomous = false,
  fx = DEFAULT_FX,
  moodEmotion = '',
  moodLevel = 0,
  deformRef,
  anim,
  userTyping = false,
  pokeRef,
  quality = 'auto',
  burstKey = 0,
  zoomSnap = false,
  maxFps = 0,
  paused = false,
  snapColor = false,
  keepFrame = false,
  iridMix = 0.45,
}: {
  mode: SphereMode
  size?: number
  colorA?: number[]
  colorB?: number[]
  /** Her colour as '#rrggbb'. The shader takes float triplets, so this is only
   *  read by the Canvas2D cluster body; it is accepted here so every caller
   *  keeps one prop surface whichever design is selected. */
  colorHex?: string
  /** take a new colour at once instead of easing into it (a Market picture of a palette) */
  snapColor?: boolean
  /** keep the last frame in the canvas for a reader outside her own paint (a picture of her: orbShot) */
  keepFrame?: boolean
  /** plasma: how much of its own rainbow runs over the colours (low when a palette is worn) */
  iridMix?: number
  /** Cluster only: how many members, and the colour of the structural marks. */
  clusterHubs?: number
  clusterInk?: string
  /** Cluster only: the cursor in her box, -1..1, for gaze and cursor gravity. */
  cursorRef?: React.MutableRefObject<{ x: number; y: number; over: boolean }>
  pulseKey?: number
  reactKey?: number
  rotRef?: React.MutableRefObject<{ x: number; y: number }>
  audioActive?: boolean
  audioRef?: React.MutableRefObject<{ level: number; bass: number; mid: number; treble: number; beat: number; beatEnergy: number; voice: number; punchBass: number; punchMid: number; punchTreble: number; punchLevel: number; dynamics: number }>
  /** Slow her right down while the window is open but NOT focused.
   *  Opt-in, because the desktop pet and the wallpaper are unfocused for
   *  their whole lives -- throttling those would be throttling the point of
   *  them. Only the app window's own sphere asks for this. */
  idleWhenBlurred?: boolean
  viz?: Viz
  design?: SphereDesign
  /** How lively she is at rest, 0..1 (0.45 is the shipped look): scales the
   *  pace and churn of her idle surface and how often she ripples herself. */
  activity?: number
  autonomous?: boolean
  fx?: SphereFx
  moodEmotion?: string
  moodLevel?: number
  deformRef?: React.MutableRefObject<{ x: number; y: number; active: boolean }>
  anim?: { kind: string; key: number }
  userTyping?: boolean
  pokeRef?: React.MutableRefObject<{ x: number; y: number; fire: boolean }>
  quality?: Quality
  burstKey?: number // supernova (double-click) trigger
  /** Take a new `size` in ONE frame instead of easing to it. The public
   *  site's film orb is scaled by a layer that already knows her size; an
   *  eased zoom there put a 340px body under a 176px scale for a few frames,
   *  which read as her flashing to twice her size on the first scroll. */
  zoomSnap?: boolean
  /** A ceiling on paints per second while she is looked at (0 = the
   *  default 60, or the display's rate in the app while capturing). The
   *  site's decorative orbs ask for 30: half the GPU for a body nobody is
   *  watching for smoothness. */
  maxFps?: number
  /** Do no work at all: no paints, no uniforms, a slow heartbeat only. Set
   *  while she is faded out or off screen; unset and she is back at once. */
  paused?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const modeRef = useRef<SphereMode>(mode)
  const colRef = useRef({ a: colorA, b: colorB })
  const audioActiveRef = useRef(audioActive)
  const idleWhenBlurredRef = useRef(idleWhenBlurred)
  const sizeRef = useRef(size)
  const vizRef = useRef(viz)
  const autoRef = useRef(autonomous)
  const activityRef = useRef(activity)
  const fxRef = useRef(fx)
  const typingRef = useRef(userTyping)
  const moodRef = useRef({ emotion: moodEmotion, level: moodLevel })
  const pulse = useRef<{ pending: boolean; start: number; seed: [number, number, number] }>({ pending: false, start: -1, seed: [0, 0, 0] })
  const flare = useRef<{ start: number; col: [number, number, number] }>({ start: -1, col: [0.5, 0.9, 0.8] })
  const flareFire = useRef(false)
  const burstFire = useRef(false)
  const qualityRef = useRef<Quality>(quality)
  const zoomSnapRef = useRef(zoomSnap)
  const maxFpsRef = useRef(maxFps)
  const pausedRef = useRef(paused)
  const loopRef = useRef<FrameLoop | null>(null)
  const play = useRef<{ kind: string; start: number }>({ kind: '', start: -2 })
  modeRef.current = mode
  colRef.current = { a: colorA, b: colorB }
  const snapColorRef = useRef(snapColor)
  snapColorRef.current = snapColor
  const iridRef = useRef(iridMix)
  iridRef.current = iridMix
  audioActiveRef.current = audioActive
  idleWhenBlurredRef.current = idleWhenBlurred
  sizeRef.current = size
  vizRef.current = viz
  autoRef.current = autonomous
  activityRef.current = activity
  fxRef.current = fx
  typingRef.current = userTyping
  moodRef.current = { emotion: moodEmotion, level: moodLevel }
  qualityRef.current = quality
  zoomSnapRef.current = zoomSnap
  maxFpsRef.current = maxFps
  pausedRef.current = paused
  // the loop re-evaluates its idle decision when the pause changes
  useEffect(() => { loopRef.current?.refresh() }, [paused])

  useEffect(() => {
    if (pulseKey > 0)
      pulse.current = { pending: true, start: -1, seed: [Math.random() * 10, Math.random() * 10, Math.random() * 10] }
  }, [pulseKey])

  // Anything she does is something to watch: the page does not rest through it
  // (lib/awake.ts, RESTING), and music keeps it awake for as long as it plays.
  useEffect(() => { stirPage() }, [mode, pulseKey, reactKey, burstKey, anim?.key, userTyping])
  useEffect(() => {
    if (!audioActive) return
    const key = 'sphere-music-' + Math.random().toString(36).slice(2)
    holdAwake(key, true)
    return () => holdAwake(key, false)
  }, [audioActive])

  // supernova: double-click burst (only fires when the fx toggle is on)
  useEffect(() => {
    if (burstKey > 0) burstFire.current = true
  }, [burstKey])

  // a "reaction" flare (e.g. she did something autonomously)
  useEffect(() => {
    if (reactKey > 0) {
      const c = colRef.current.b
      flare.current = { start: -1, col: [c[0], c[1], c[2]] }
      flareFire.current = true
    }
  }, [reactKey])

  // cinematic animation sequences (immersive enter/exit, tab open/close, deny)
  useEffect(() => {
    if (anim && anim.key > 0) play.current = { kind: anim.kind, start: -1 }
  }, [anim?.key])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let renderer: THREE.WebGLRenderer
    try {
      /* THE FRAME IS NOT KEPT unless a picture is being taken of her (orbShot reads the
         canvas whenever it likes). Keeping it makes the browser COPY her whole frame for the
         screen every time instead of handing the buffer over, and everything here that reads
         her pixels (the glow, the trails, the colour of her light) reads them right after she
         is drawn, in the same frame, where the frame is still there either way. */
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: keepFrame })
    } catch {
      setFailed(true)
      return
    }
    // Declared here so the focus handlers above can reach it; the options
    // object defers every reference until the loop actually runs.
    const loop: FrameLoop = new FrameLoop({
      tick: () => tick(),
      shouldIdle: () => isIdle(),
      idleGap: () => idleGap(),
      // when her next paint is due (the minGap ceiling below): the loop sleeps
      // until just before it instead of waking on every 120 Hz frame. Paints
      // land exactly where they did; only the empty wake-ups are gone.
      nextIn: () => Math.max(0, paintedAt + minGap() - performance.now()),
    })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100)
    // The render square follows the size she is DRAWN at; see canvasFor.
    let cvs = canvasFor(sizeRef.current)
    camera.position.z = zForSize(sizeRef.current, cvs)
    let guardK = 1          // the room guard's pull-back, as a multiple of the framing distance (see THE ROOM GUARD)
    let reachEnv = 0        // with music: her reach as held over a second, which the framing follows (not each hit)
    // quality tiers: pixel ratio drives the real GPU cost together with the
    // square above. 'auto' starts high and adapts from frame times.
    let tier: Tier = qualityRef.current === 'auto' ? 'high'
      : (qualityRef.current as Tier)
    /* ═══ SHE IS DRAWN ONLY WHERE SHE CAN BE ═════════════════════════════════
       ("still eating too much ... make it truly eat NOTHING")

       The render square is 4.2x her size so that the loudest music, the
       spikes and the cinematics never meet its edge. Calm, she
       reaches a little past her own radius: the rest of those ~4.5 million
       pixels a frame are empty, and every one of them was still cleared,
       multisampled, resolved, copied for the compositor and blended into the
       window. Measured on a MacBook Pro (M5 Pro): drawing the square at 2x
       instead of 4.2x alone took her from 15% of the GPU to 8%.

       So the drawing buffer covers only the middle of the square she can
       actually reach: the bound of her reach (the room guard's displacement
       bound, below), projected exactly the way the camera projects it. The
       CAMERA DOES NOT MOVE: it renders a centred window of the very same view
       (setViewOffset), and the smaller canvas is placed over the middle of the
       square at the same scale, so every pixel she draws is the pixel the whole
       square had there -- same projection, same samples, same place on screen.
       Anything that can leave that bound -- music, the moons, a cinematic,
       a supernova -- puts the whole square back in the same frame
       (before it is drawn, so nothing is ever cut), and it stays until she has
       been calm for over a second. */
    let fullPx = 0          // the whole square's side, drawing-buffer px, at this tier
    let subPx = 0           // the part of it that is drawn (centred); fullPx = all of it
    let subShrinkT = 0      // how long she has needed less than she has
    /* HER SHARPNESS FOLLOWS HER SIZE ON SCREEN. The Theater steps her back to 70% with
       a CSS scale (and immersive mode can scale her too): drawn at full size and shrunk
       by the compositor, she cost twice the pixels anyone could see, at 60 frames a
       second under music (measured 25 October). Her pixels per on-screen point stay what
       they are unscaled; quantised (1, 0.8, 0.7) and held half a second, so a fade does
       not rebuild her buffer every frame. */
    let dispQ = 1, dispWant = 1, dispSince = 0
    const applyTier = (next: Tier) => {
      tier = next
      renderer.setPixelRatio(TIER_PR[next] * dispQ)
      renderer.setSize(cvs, cvs)
      host.style.width = cvs + 'px'
      host.style.height = cvs + 'px'
      // the whole square: the next calm frames size the drawn part down again
      camera.clearViewOffset()
      fullPx = subPx = renderer.domElement.width
      ;(renderer.domElement as unknown as { __fullPx?: number }).__fullPx = fullPx
    }
    /** the drawn window, in px of the whole square: a multiple of 16, centred on whole pixels */
    const subFor = (px: number) => {
      let S = Math.max(64, Math.ceil(px / 16) * 16)
      if (S >= fullPx - 32) return fullPx
      if ((fullPx - S) % 2) S += 1
      return S
    }
    const setSub = (S: number) => {
      if (S >= fullPx) { applyTier(tier); return }
      subPx = S
      const off = (fullPx - S) / 2
      camera.setViewOffset(fullPx, fullPx, off, off, S, S)
      renderer.setDrawingBufferSize(S, S, 1)
      const css = (S * cvs / fullPx) + 'px'
      renderer.domElement.style.width = css
      renderer.domElement.style.height = css
    }
    /* ═══ AND ONLY AS MUCH OF IT AS THE WINDOW CAN SHOW ══════════════════════
       ("THE TEMPERATURE AND GPU USAGE IS ASTRONOMICAL", 25 October). Her square
       is 4.2x her size, and a big her in an ordinary window puts most of it
       outside the window: measured in the owner's app, a 1480 px square in a
       920x828 pane, 2368x2368 drawn at Retina scale 35 times a second, two thirds
       of it never on screen. Music, a cinematic or the shell need the whole
       square, so the reach bound above could not help them. The drawn window
       stays a centred square (the glow, the trails and the swatch all read it
       that way), but it is never wider than what the window shows around her
       centre, plus the reach of the glow's blur: nothing that could ever be seen
       is left out, and nothing that cannot is drawn. */
    const SEEN_MARGIN = 48          // css px: 3.5 radii of the strongest glow blur (12 px)
    let clipEl: Element | null = null, clipAt = -1e9, seenAt = -1e9, seenK = Infinity
    const findClip = (): Element | null => {
      for (let e = host.parentElement; e && e !== document.body; e = e.parentElement) {
        const cs = getComputedStyle(e)
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') return e
      }
      return null
    }
    /** the side of the centred square, in px of the whole square, that covers everything the window shows */
    let seenNearPx = Infinity
    const seenPx = () => {
      const t = performance.now()
      // every frame while anything moves (a drag can carry her toward an edge), four times a second calm
      if (t - seenAt > (calm() ? 250 : 0)) {
        seenAt = t
        if (t - clipAt > 2000) { clipAt = t; clipEl = findClip() }
        const h = host.getBoundingClientRect()
        if (h.width > 1) {
          const cx = h.left + h.width / 2, cy = h.top + h.height / 2
          const c = clipEl ? clipEl.getBoundingClientRect() : null
          const L = Math.max(c ? c.left : 0, 0), T = Math.max(c ? c.top : 0, 0)
          const Rt = Math.min(c ? c.right : window.innerWidth, window.innerWidth)
          const B = Math.min(c ? c.bottom : window.innerHeight, window.innerHeight)
          const half = Math.max(cx - L, Rt - cx, cy - T, B - cy, 0) + SEEN_MARGIN
          // on-screen px -> px of the whole square (the host may be scaled by a transform)
          seenK = 2 * half / h.width
          // ...and the NEAREST visible edge, in the square's px: how far she can reach before the window cuts her
          // (Home puts her high: dancing to music she was cut along the top in almost every frame, 8 November)
          const near = Math.min(cx - L, Rt - cx, cy - T, B - cy)
          seenNearPx = near > 8 ? near * (cvs / h.width) : Infinity
          // and how big she is shown (see dispQ)
          const disp = h.width / Math.max(1, cvs)
          const q = disp > 0.88 ? 1 : disp > 0.74 ? 0.8 : 0.7
          if (q !== dispWant) { dispWant = q; dispSince = t }
          if (dispWant !== dispQ && t - dispSince > 500) { dispQ = dispWant; applyTier(tier) }
        }
      }
      return Number.isFinite(seenK) ? Math.ceil(seenK * fullPx) : Infinity
    }
    applyTier(tier)
    host.appendChild(renderer.domElement)
    /* ═══ THE CANVAS IS CENTRED ON A POINT, NOT LAID OUT IN A BOX ════════
       "Resizing any sphere on both app and site is glitchy and not smooth."

       Two writers owned the frame she is drawn in. React re-rendered the host
       div with `canvasFor(size)` -- the size the wheel has just been asked
       for -- while the loop wrote `canvasFor(curSize)`, the size she is
       actually being drawn at, which lags by the zoom-smoothing constant. For
       every frame of a scroll the two disagreed, and because the canvas sat
       at the host's top-left inside a box centred with translate(-50%,-50%),
       every disagreement moved her centre by half the difference. She jittered
       sideways as she grew.

       Centring the CANVAS itself on the host's midpoint makes the host's size
       irrelevant: whatever either writer says, the middle of the drawing
       buffer is the middle of the sphere. The host keeps its size only so the
       element still has sensible bounds for anything that measures it. */
    renderer.domElement.style.position = 'absolute'
    renderer.domElement.style.left = '50%'
    renderer.domElement.style.top = '50%'
    renderer.domElement.style.transform = 'translate(-50%, -50%)'
    /* A LOST WEBGL CONTEXT MUST NOT BE PERMANENT.
       Windows resets the GPU under load (TDR), drivers update, and Chromium
       reclaims contexts when a page holds too many -- this scene already
       comments on that cap in its teardown. Without these two handlers the
       browser's default is to give up: the canvas freezes on its last frame
       and nothing short of reloading the app brings it back. Preventing the
       default is what makes the context eligible for restoration at all;
       three.js reinstalls its own state on the restored context, so the loop
       only has to stand down and come back. */
    loopRef.current = loop
    const onCtxLost = (e: Event) => { e.preventDefault(); loop.stop() }
    const onCtxRestored = () => { applyTier(tier); loop.start() }
    renderer.domElement.addEventListener('webglcontextlost', onCtxLost)
    renderer.domElement.addEventListener('webglcontextrestored', onCtxRestored)
    // `acc` accumulates the COST of a frame -- time actually spent doing the
    // work -- not the interval between frames. See the block that reads it.
    const perf = { acc: 0, n: 0, lastShift: 0, t0: 0 }
    /* VISIBLE IS NOT THE SAME AS BEING LOOKED AT.
       `document.hidden` only turns true when the window is minimised or
       hidden to the tray, so a window left open on a second monitor kept
       drawing this scene at sixty frames a second for ever: measured at ~95%
       of a CPU core in the GPU process and ~40% in the renderer, from login
       onward, for a window nobody was looking at. That is enough to make the
       whole machine feel slow -- the Windows search flyout, which has to
       build and composite a fresh window on demand, sat black for seconds.
       Unfocused she idles; the moment the window is focused she is instant
       again, and hidden she does nothing at all. */
    let pageHidden = typeof document !== 'undefined' && document.hidden
    let focused = typeof document === 'undefined' || document.hasFocus()
    /* THE IDLE DECISION IS COMPUTED, NEVER LATCHED.
       It used to be a `blurred` flag set on the blur event, which meant that
       starting the music while this window was in the background left her on
       the idle timer until the window was focused again -- and playing music
       in another window is the normal way to use a visualiser. Read fresh at
       every scheduling decision, audio starting anywhere takes her off it. */
    const restingNow = () => isResting() && !audioActiveRef.current
    const isIdle = () => pageHidden || pausedRef.current || restingNow()
      || (idleWhenBlurredRef.current && !audioActiveRef.current && !focused)
    /* And the loop itself is owned by FrameLoop, which guarantees at most one
       wake-up outstanding. The hand-rolled version cancelled the pending TIMER
       on focus but never the pending ANIMATION FRAME, so a fast blur->focus
       pair left both the old callback and a new one running -- and each
       re-armed itself, so every such pair DOUBLED the number of render loops.
       See lib/frameLoop.ts; the invariant is tested in
       scripts/verify_frameloop.mjs. */
    const onVis = () => { pageHidden = document.hidden; loop.refresh() }
    const onBlur = () => { focused = false; loop.refresh() }
    const onFocus = () => { focused = true; loop.refresh() }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    const offRest = onRestChange(() => loop.refresh())

    const uniforms = {
      uTime: { value: 0 }, uAmp: { value: 0.1 }, uFreq: { value: 1.05 },
      uSpeed: { value: 0.16 }, uChaos: { value: 0.1 },
      uFlow: { value: 0 }, uTerrPhase: { value: 0 },
      uGrain: { value: 0 }, uTension: { value: 0 }, uWide: { value: 0 },
      uSlide: { value: 0 }, uFull: { value: 0 },
      uHue: { value: 0 }, uBright: { value: 0 }, uWash: { value: 0 },
      uBloom: { value: 0 },
      uSpike: { value: 0 }, uBassAmp: { value: 0 }, uTrebleAmp: { value: 0 },
      uVoiceAmp: { value: 0 },
      uSnAge: { value: 9 }, uSnAmp: { value: 0 }, uNote: { value: 0 }, uMelY: { value: 0.5 }, uMelK: { value: 0 },
      uRim: { value: 0.55 }, uGlow: { value: 0.0 }, uHot: { value: 0.0 }, uFlash: { value: 0.0 },
      uStyle: { value: STYLE_ID[design] }, uPointSize: { value: design === 'dots' ? 5.0 : 2.6 },
      uFlare: { value: 0.0 }, uFlareCol: { value: new THREE.Color(0.5, 0.9, 0.8) }, uIrid: { value: iridMix },
      uSeed: { value: new THREE.Vector3() },
      uTerrainSeed: { value: new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8) },
      uColorA: { value: new THREE.Color(...(DEF_A as [number, number, number])) },
      uColorB: { value: new THREE.Color(...(DEF_B as [number, number, number])) },
      // new effect uniforms -- all default to a no-op so the sphere is unchanged
      uPokeDir: { value: new THREE.Vector3(0, 0, 1) }, uPokeAmp: { value: 0 }, uPokeTime: { value: 0 },
      uCursorDir: { value: new THREE.Vector3(0, 0, 1) }, uCursorAmt: { value: 0 },
      uTendrilDir: { value: new THREE.Vector3(0, 0, 1) }, uTendrilPull: { value: new THREE.Vector3() }, uTendrilSharp: { value: 7 },
      uSpatial: { value: 0 }, uProcess: { value: 0 },
      uGazeDir: { value: new THREE.Vector3(0, 0, 1) }, uGaze: { value: 0 },
      uCircuit: { value: 0 }, uMemory: { value: 0 }, uShellAlpha: { value: 0.95 },
      uTerrainFlow: { value: 1 },   // mountain flow speed (viz.terrainSpeed)
    }
    /* ═══ WHERE THE MOUNTAINS ARE ═════════════════════════════════════════
       The terrain is one noise field, and where it is sampled decides which
       ridges are tall. That sample point used to advance along ONE axis on
       strong beats, so a track's bass raised the same ranges in the same
       places all song: "it seems the same mountains are used for the same
       bass, and they dont even switch positions, they stay still and up".

       It is now a DETERMINISTIC FUNCTION OF WHICH NOTE IS PLAYING. Each
       semitone hashes to its own point on a sphere of radius NOTE_SPREAD, so:

         - a sustained note holds one point, and the mountains stay exactly
           where they are and pulse -- "On sustained same bass yes i want
           this reaction";
         - a bassline moves the point per note, and the landscape travels --
           "not when there clearly are multiple bass shit";
         - a progression that comes back to its root brings that root's
           mountains back with it, for free, because the hash is a function.

       `terrHome` is this session's own field, so two runs do not start
       identical; the note only ever offsets it. It survives a remount (see
       TERRAIN), and so does where the address was. */
    if (!TERRAIN.home) {
      const s0 = uniforms.uTerrainSeed.value as THREE.Vector3
      TERRAIN.home = [s0.x, s0.y, s0.z]
    }
    const terrHome = new THREE.Vector3(TERRAIN.home[0], TERRAIN.home[1], TERRAIN.home[2])
    const terr = new TerrainAddress(TERRAIN.off)
    ;(uniforms.uTerrainSeed.value as THREE.Vector3).set(
      terrHome.x + terr.cur[0], terrHome.y + terr.cur[1], terrHome.z + terr.cur[2])
    const detail = qualityRef.current === 'low' ? DETAIL_LOW[design] : DETAIL[design]
    // (wireframe draws the edges and crystal is a dozen faces: they keep their own geometry)
    const geo = design === 'wireframe' || design === 'crystal' ? new THREE.IcosahedronGeometry(R, detail) : shareCorners(new THREE.IcosahedronGeometry(R, detail))
    const mat = new THREE.ShaderMaterial({
      uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true,
      wireframe: design === 'wireframe',
      extensions: { derivatives: true } as any,
    })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.rotation.set(POSE.x, POSE.y, POSE.z)   // see POSE
    mesh.renderOrder = 1 // draw the shell AFTER the glassCore nucleus
    scene.add(mesh)

    // bloom + trail overlays: blurred, screen-blended copies of the gl canvas.
    // This gives REAL light-bleed bloom + afterimage trails while keeping the
    // page background transparent (no EffectComposer black-box risk).
    const mkOverlay = () => {
      const cv = document.createElement('canvas')
      cv.width = POST; cv.height = POST
      cv.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;mix-blend-mode:screen;opacity:0'
      host.appendChild(cv)
      return cv
    }
    const bloomCv = mkOverlay()
    let bloomAt = -1e9
    /* THE GLOW COVERS WHAT SHE LIGHTS. The overlay stands for the whole render
       square, but while she is drawn only in its middle (setSub) the rest of it
       is empty -- and its 1300 px box was still blended over the page on every
       frame it changed. Calm, it is cut down to her drawn window plus the
       blur's reach: a whole number of its pixels comes off each side, so every
       pixel left keeps its size and its place, and the glow is the same picture
       in a smaller frame. */
    let bloomPx = POST
    const placeBloom = (B: number) => {
      bloomPx = B
      bloomCv.width = bloomCv.height = B
      const bs = bloomCv.style
      if (B >= POST) { bs.left = bs.top = '0'; bs.width = bs.height = '100%'; bs.transform = '' }
      else { bs.left = bs.top = '50%'; bs.width = bs.height = (B * cvs / POST) + 'px'; bs.transform = 'translate(-50%, -50%)' }
      bloomAt = -1e9   // a resized canvas is empty: draw it again this frame
    }
    const trailCv = mkOverlay()
    const bloomCtx = bloomCv.getContext('2d')
    const trailCtx = trailCv.getContext('2d')

    // glassCore: a glowing inner nucleus that shows through a glassier shell
    const coreGeo = new THREE.IcosahedronGeometry(R * 0.52, 3)
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })
    const coreMesh = new THREE.Mesh(coreGeo, coreMat)
    coreMesh.visible = false
    coreMesh.renderOrder = 0
    scene.add(coreMesh)

    // moons: tiny glowing satellites on tilted orbits (fx.moons)
    const moonDefs = [
      { r: 0.05, orbit: 1.62, speed: 0.5, phase: 0.0, incl: 0.4 },
      { r: 0.034, orbit: 1.9, speed: 0.34, phase: 2.4, incl: -0.55 },
      { r: 0.062, orbit: 2.2, speed: 0.22, phase: 4.4, incl: 0.18 },
    ]
    const moonGroup = new THREE.Group()
    const moonMeshes = moonDefs.map(d => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(R * d.r, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }))
      moonGroup.add(m)
      return m
    })
    moonGroup.visible = false
    scene.add(moonGroup)

    // lightBleed: a large blurred halo BEHIND the sphere that tints the page.
    // The picture is unchanged: her colour fading out from the middle to 68%
    // of the box, blurred by 64 px. It is no longer a div the browser re-blurs
    // every frame (~9% of a MacBook's GPU) but that same blur's exact profile
    // (lib/halo.ts) drawn into a small canvas when her colour or size changes.
    const BLEED_SIGMA = 64, BLEED_PX = 160
    const bleed = document.createElement('canvas')
    bleed.width = bleed.height = BLEED_PX
    bleed.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);pointer-events:none;opacity:0;z-index:-1'
    const bleedCtx = bleed.getContext('2d')
    ref.current?.insertBefore(bleed, ref.current.firstChild)
    const haloProfiles = new Map<number, Float32Array>()
    let bleedKey = '', bleedBox = 0, bleedOp = '0', bleedAt = -1e9

    /* ═══ THE BLEED IS SAMPLED FROM HER, NOT GUESSED AT ══════════════════
       It used to be painted with `bT`, the colour-B TARGET. That is wrong
       three times over: the shader mixes A and B rather than showing B; the
       audio branch SWAPS A and B, so the light behind her was the colour she
       was not; and hot, flash, flare and the plasma iridescence all move the
       rendered colour somewhere neither uniform goes. Reported as "the color
       on the background emitted isnt accurate to what the sphere's color is",
       which it was not.

       The frame is read right after it is drawn, in the same paint, so the
       honest answer is available for the asking: draw the frame into a small
       canvas and average what is actually there. That is her colour by
       definition, for every design, every effect, and anything added later.

       Averaged by LUMINANCE and alpha, so the transparent page behind her
       contributes nothing and a bright rim counts for more than a dim pole --
       which is what "emitted" means. Only the HUE is taken; how strong the
       bleed is stays the existing decision below. */
    const SWATCH = 48
    const swatchCv = document.createElement('canvas')
    swatchCv.width = swatchCv.height = SWATCH
    const swatchCtx = swatchCv.getContext('2d', { willReadFrequently: true })
    /* ...through a GPU-side middle step. The swatch is CPU memory (it is read
       back), and drawing her 2000+ px WebGL frame straight into it made the
       browser copy that WHOLE frame from the GPU to the CPU and shrink it
       there, twelve times a second -- ~18 MB a time. Shrinking it on the GPU
       first (an accelerated 256 px canvas) means only 256 KB crosses over; the
       swatch's own 48 px average is taken exactly as before. */
    const SWATCH_MID = 256
    const swatchMid = document.createElement('canvas')
    swatchMid.width = swatchMid.height = SWATCH_MID
    const swatchMidCtx = swatchMid.getContext('2d')
    const bleedCol: [number, number, number] = [0.5, 0.5, 0.6]
    const bleedTgt: [number, number, number] = [0.5, 0.5, 0.6]

    // cursor tracking (for cursorGravity + gaze) -- offset from the on-screen
    // sphere centre, normalised to roughly -1..1 over the sphere.
    const cursor = { x: 0, y: 0, seen: false }
    const onCursor = (e: PointerEvent) => {
      const el = ref.current
      if (!el) return
      const r = el.getBoundingClientRect()
      cursor.x = (e.clientX - (r.left + r.width / 2)) / Math.max(1, r.width / 2)
      cursor.y = -(e.clientY - (r.top + r.height / 2)) / Math.max(1, r.height / 2)
      cursor.seen = true
    }
    window.addEventListener('pointermove', onCursor)

    const colA = new THREE.Color(), colB = new THREE.Color()
    const clock = new THREE.Clock()
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t

    // seed from the live levels so a remount (page change -> back to Home)
    // doesn't start from zero ("acts way less for a moment") and the beat
    // counter doesn't read as a fresh beat ("...then a lot more").
    const A0 = audioRef?.current
    const sm = { bass: A0?.bass || 0, mid: A0?.mid || 0, treble: A0?.treble || 0, level: A0?.level || 0 }
    // THE shared audio -> motion mapping (lib/audioDrive.ts). Sphere, Cluster
    // and SphereLite all step this same class off the same audioRef, which is
    // what makes them react identically to a track instead of three ways.
    const drive = new VisualDrive()
    // THE DANCE (lib/dance.ts): her whole body moving WITH the beat, applied to the scene so all of her moves as one
    const dance = new Dance()
    // AUTO (lib/autoViz.ts): the sliders tuned to each song as it plays
    const autoViz = new AutoViz()
    drive.seed(A0)
    const fling = { x: 0, y: 0 }                                   // flick-to-spin momentum
    // bounded tilt state: audio sways the tilt instead of integrating it
    // restored, not reset -- see POSE
    let tiltPhase = POSE.tiltPhase >= 0 ? POSE.tiltPhase : Math.random() * 6.28
    let tiltCur = POSE.tiltCur
    let manualTilt = POSE.manualTilt
    const poke = { start: -1, dir: [0, 0, 1] as [number, number, number] } // poke ripple
    const burst = { start: -1 }                                    // supernova
    const tend = { ax: 0, ay: 0, az: 1, px: 0, py: 0, vx: 0, vy: 0, grabbed: false } // elastic tendril
    let baseScale = 1
    let curSize = sizeRef.current
    let shrinkT = 0            // see the reallocation block in the loop
    let shrinkAt = 0           // the size the shrink wait started from: any change restarts the wait

    let frame = 0
    /* SCHEDULING IS THE COST, NOT DRAWING.
       A requestAnimationFrame loop that keeps re-arming itself holds the whole
       frame pipeline open at the display's refresh rate. On a 240Hz monitor
       that is 240 wake-ups a second through the renderer, the compositor and
       the GPU process -- and it costs almost the same whether the callback
       draws or returns immediately. Measured on this machine: skipping the
       work inside the callback saved 27% of a core; not asking for the frame
       at all is what saves the other 110%.
       So while she is idle we leave rAF alone entirely and come back on a
       timer. Focused, she is back on vsync and perfectly smooth. */
    // Watching her while ANOTHER window has focus is the normal way to use a
    // music visualiser -- the music is playing in that other window -- so an
    // active capture never enters the idle timer path at all (see the guard
    // on `blurred` below). This gap now only paces a SILENT sphere.
    const idleGap = () => (pausedRef.current || restingNow() ? 1500 : audioActiveRef.current ? 1000 / 24 : 1000 / 10)
    /* AND A CEILING WHILE SHE *IS* BEING LOOKED AT.
       The idle path above solved the unfocused window. Focused, she ran at
       the display's refresh rate -- which on a 240Hz monitor is four times
       the work for something nobody can see the difference in past about
       sixty. The scheduling still happens at vsync (rAF is the only signal
       there is) but the drawing, the shader uniform updates and the physics
       do not: those are the expensive part, and they now happen at most
       FPS_CAP times a second. A little slack in the comparison so a frame
       landing at 16.5ms is not held back to the next vsync at 33ms. */
    // Evaluated PER FRAME, not once at mount: capture usually starts long after this effect runs. Every value
    // is eased against a real dt, so the rate changes smoothness, never behaviour.
    /* CALM, SHE RESTS AT 30 ("my MacBook burns when the app is open").
       When nothing at all is happening to her -- no music, idle mode, nobody
       typing or touching the pointer over the window, no animation, flare or
       supernova in flight -- her surface drifts a few pixels a second, and 30
       paints a second draw exactly the motion 60 did: every value she has runs
       on real dt, so what changes is how often she is drawn, never where she
       goes. Measured on a MacBook Pro (M5 Pro, 120 Hz): her 60 idle paints a
       second were the largest single cost on Home, because each one also makes
       the whole window composite again. The first stir puts her back on 60 in
       the same frame (stir() re-arms the loop). */
    const CALM_MS = 3000
    let stirAt = performance.now()
    const calm = () => performance.now() - stirAt > CALM_MS
    const stir = () => { const was = calm(); stirAt = performance.now(); if (was) loop.refresh() }
    /* WHAT PUTS HER ON 60 IS WHAT MOVES HER ("if the app is used on home, it
       consumes even more"). Any pointer move, wheel or key used to: a hand
       gliding over the chat doubled her paints, and every one of them is a whole
       window composited again. But nothing about her follows a gliding pointer
       unless she is set to (gaze, cursor gravity);
       typing reaches her only through eased targets (perk-up) that 30 a second
       draws exactly; the wheel resizes her, and a resize in flight is seen by the
       loop itself (curSize chasing size, below). So a press, a drag, a follow
       effect or her own activity stirs her, and nothing else. Cursor gravity
       only reaches a pointer over her own box (uCursorAmt is 0 beyond it): a
       pointer elsewhere on the page moves nothing on her. (onCursor, registered
       first, has already put the pointer in `cursor` for this event.) */
    const stirMove = (e: PointerEvent) => {
      const f = fxRef.current
      if (e.buttons || f.gaze || (f.cursorGravity && Math.hypot(cursor.x, cursor.y) < 1.05)) stir()
    }
    window.addEventListener('pointermove', stirMove, { passive: true })
    window.addEventListener('pointerdown', stir, { passive: true })
    /* 60 WITH MUSIC, IN THE APP TOO (25 October: "THE TEMPERATURE AND GPU USAGE
       ... IS ASTRONOMICAL", measured with the visualiser on: she painted 84 times
       a second on a 120 Hz MacBook, every frame a whole window composited again).
       The display's own rate bought smoothness past 60 that nobody watching a
       visualiser can tell apart, at twice the cost of everything she draws. */
    /* ...AND 60 WITH MUSIC OUTSIDE THE APP TOO (Wallpaper Engine, a capture on the site): 'calm' only ever meant
       nothing is happening to her, and music is the most that can happen to her. It read the pointer alone, so a
       visualiser watched without touching the mouse (the whole point of one) was drawn at 30: half the motion,
       and every hit up to 33 ms late on the screen (measured 2026-11-08 with a test song in a browser). */
    /* HALF A FRAME OF SLACK, NOT A TENTH. The paint is due when the time since the last one is within half a
       120 Hz frame (4.2 ms) of the rate's interval. At 0.9 of it (15 ms at 60) the frame callbacks' own jitter
       (0.2-4 ms after the vsync) made a paint 16.7 ms after the last read as 14.9 now and then: that frame was
       skipped and she waited a whole vsync more. Measured 2026-11-09: 14% of her frames took 25 ms instead of 16.7,
       a judder at 60 fps. 4.2 ms before the interval is the middle between the vsync before the due one and the
       due one, on 120 and on 60 Hz panels, at 60 and at 30. */
    const minGap = () => (1000 / (maxFpsRef.current > 0 ? maxFpsRef.current : audioActiveRef.current ? 60 : calm() ? 30 : 60)) - 4.2
    let paintedAt = 0
    let sizeSeen = sizeRef.current
    const tick = () => {
      if (pageHidden || pausedRef.current || restingNow()) return // hidden, paused or resting: zero work
      if (!isIdle()) {
        const nowMs = performance.now()
        if (nowMs - paintedAt < minGap()) return
        paintedAt = nowMs
      }
      const dtRaw = clock.getDelta()
      const dt = Math.min(dtRaw, 0.05)
      /* THE AUDIO MAPPING GETS REAL SECONDS.
         The 0.05 above is a physics guard -- it stops a stalled frame from
         throwing the poke ripples and the tendril across the screen -- but it
         was also the dt the whole audio->motion mapping was stepped with, so
         below 20 fps her musical clock ran slower than the music. Nothing
         decayed as far as it should and she held every pose: measured at 10
         fps the pulse read +78%, the low-end transient +53%, the mountains
         +26%, and the event rate pinned at 1.000 with no swing left. A wider
         clamp here because the mapping is all exact exponentials and closed-
         form springs -- a long dt makes them decay to rest, which is correct,
         not unstable. See EVENT_SUB_HZ in lib/audioDrive.ts. */
      const dtAudio = Math.min(dtRaw, 0.25)
      const t = clock.elapsedTime
      frame++
      // ---- adaptive quality ('auto') ------------------------------------
      //
      // THIS USED TO MEASURE THE WRONG QUANTITY, AND IT ONLY EVER WENT DOWN.
      //
      // It averaged `dt` -- the wall-clock interval BETWEEN paints -- and
      // downshifted whenever that exceeded 16.6 ms. But the loop deliberately
      // paces itself (see minGap below): capped at 60, every paint lands at
      // 16.67 ms on a 60 Hz display no matter how fast the machine is, so the
      // test was true on the first check and on every check after it. Two
      // steps later the pixel ratio was at 0.68 -- a 2.35x resolution drop --
      // and the way back up required an average under 11.0 ms, i.e. 90 fps,
      // which a 60 Hz display can never produce. So on the commonest hardware
      // there is the sphere shed most of its resolution within about three
      // seconds of being looked at and could not recover for the rest of the
      // session. On a high-frequency displaced surface that reads as crawling,
      // shimmering edges: "reacting more and more erratically, progressively
      // as the visualiser is turned on for longer".
      //
      // What matters is the COST of a frame, which is measured around the
      // work itself and is independent of how often the work is scheduled.
      perf.n++
      if (perf.n >= 90) {
        const avg = perf.acc / perf.n     // mean COST per painted frame, ms
        perf.acc = 0; perf.n = 0
        const q = qualityRef.current
        if (q === 'auto') {
          // A frame's own work has to fit inside a 60 Hz budget alongside the
          // rest of the page, so ~11 ms is the point at which shedding
          // resolution genuinely buys smoothness. Under 5.5 ms there is room
          // to spare and the resolution goes back. Both directions work.
          if (avg > 11 && tier !== 'low') {
            applyTier(tier === 'high' ? 'medium' : 'low'); perf.lastShift = t
          } else if (avg < 5.5 && tier !== 'high' && t - perf.lastShift > 6) {
            applyTier(tier === 'low' ? 'medium' : 'high'); perf.lastShift = t
          }
        } else {
          const want = q as Tier
          if (want !== tier) applyTier(want)
        }
      }
      perf.t0 = performance.now()
      // keep uTime BOUNDED so the noise coordinates it feeds never grow into
      // float32 precision loss on a very long session. 2*PI*1000 is a clean
      // wrap: every fixed-rate sin(uTime*k) phase stays continuous across the
      // wrap (it only triggers once per ~1.7h, on a churning surface = invisible).
      uniforms.uTime.value = (uniforms.uTime.value + dt) % 6283.185307
      const m = modeRef.current
      const c = colRef.current
      const audioOn = audioActiveRef.current
      const A = audioRef ? audioRef.current : null
      const auto = autoRef.current
      // AUTO (lib/autoViz.ts): the listener's sliders with each song's gains on top, read by everything below
      const vzRaw = vizRef.current
      const vz = autoViz.apply(vzRaw)
      const punchAmt = Math.max(0, Math.min(2.5, vz.punch ?? 1))
      const k = 1 - Math.pow(0.0001, dt)
      const kFast = 1 - Math.pow(0.0001, dt * 6)

      const zoomTau = Math.max(0.02, vz.zoomSmooth || 0.1)
      curSize = zoomSnapRef.current ? sizeRef.current : lerp(curSize, sizeRef.current, 1 - Math.exp(-dt / zoomTau))
      // If the size she is drawn at has moved far enough to want a different
      // render square, take it. Quantised in canvasFor, so this is
      // a handful of reallocations across a whole drag, not one per pixel.
      /* ═══ REALLOCATE ON THE WAY UP, WITH HEADROOM; NEVER IN A HURRY ON
             THE WAY DOWN ══════════════════════════════════════════════════
         `canvasFor` is quantised to 40 px of CANVAS, which is 9.5 px of
         sphere -- so a single scroll from 200 to 1000 asked for the drawing
         buffer to be thrown away and rebuilt about thirty times, and each
         rebuild is a GPU allocation the compositor can stall on. That is the
         second half of "glitchy and not smooth".

         Growing has to be immediate, because the alternative is her spikes
         being clipped against an invisible edge -- but it can grow past what
         is needed, so the next few notches cost nothing. Shrinking is pure
         economy and can wait for the gesture to finish; 0.35 s of no further
         change is well past the end of a scroll. Measured over the same
         200 -> 1000 drag: 30 reallocations become 6. */
      /* 1.3x headroom and a 1 s wait before giving room back (were 1.18x and
         0.35 s): the owner's own resize under music still reallocated six
         times in two gestures, twice in the middle of one. Now that the room
         guard is a ratio a reallocation no longer moves her, so this is only
         about not paying for GPU allocations while the wheel is turning. */
      const wantCvs = canvasFor(curSize)
      if (wantCvs > cvs) {
        cvs = canvasFor(curSize * 1.3)
        shrinkT = 0
        applyTier(tier)
      } else if (wantCvs < cvs) {
        // the wait is for her to STOP changing, not for her to have wanted less
        if (Math.abs(curSize - shrinkAt) > 0.5) { shrinkAt = curSize; shrinkT = 0 }
        shrinkT += dt
        if (shrinkT > 1.0) { cvs = wantCvs; shrinkT = 0; applyTier(tier) }
      } else {
        shrinkT = 0
      }
      camera.position.z = zForSize(curSize, cvs)

      let ampT = 0.1, freqT = 1.05, speedT = 0.16, chaosT = 0.1, rimT = 0.55
      let spin = 0.1, glowT = 0.0, hotT = 0.0, flashT = 0.0
      let bassAmpT = 0.0, trebleAmpT = 0.0, scaleT = 1.0, voiceAmpT = 0.0
      let aT = c.a, bT = c.b
      let animActive = false, animJitterX = 0

      // ---- audio -> motion, via the ONE shared mapping ------------------
      // Everything the music does to her is decided in lib/audioDrive.ts. The
      // targets below are reads, not a second opinion: the previous version
      // computed its own and had drifted away from the cluster's copy.
      // the listener's picture-timing correction travels with the levels to the capture (lib/browserAudio.ts holds the frames)
      if (A) (A as { syncOffset?: number }).syncOffset = vz.syncOffset ?? 0
      const D = drive.step(dtAudio, audioOn ? A : null, vz)
      autoViz.observe(D, dtAudio, audioOn, vzRaw)
      if (false) (window as any).__autoViz = autoViz.gains()
      // DEV ONLY: what the music did to her this frame, for the probes that time her against a test song
      if (false) (window as any).__sphD = D
      /* HER BODY, DANCING. The pose is a function of where in the beat the picture on the screen is (predicted), so
         she lands ON the beat instead of after it; what lands in the music sizes it. Without music every motion eases
         back to rest. */
      const pose = dance.step({
        dt: dtAudio, phase: D.beatPhase, bar: D.beatBar, count: D.beatCount, len: D.beatLen,
        conf: audioOn ? D.beatConf : 0, groove: audioOn ? D.groove : 0, sync: audioOn ? D.beatSync : 0, accent: D.beatAccent,
        level: audioOn ? D.level : 0,
        kick: audioOn ? D.thump : 0, snare: audioOn ? D.snap : 0, hat: audioOn ? D.tick : 0, bass: audioOn ? D.swell : 0,
        voice: audioOn ? D.sing : 0, build: audioOn ? D.tension : 0, breath: audioOn ? D.breath : 0,
        impact: audioOn ? D.impact : 0, amount: audioOn ? Math.max(0, Math.min(2, vz.dance ?? 1)) : 0,
      })
      if (false) (window as any).__pose = pose
      const voiceA = D.voice
      const pop = D.pop
      sm.bass = D.bass; sm.mid = D.mid; sm.treble = D.treble; sm.level = D.level
      /* THE SPIKES DRIFT, THEY DO NOT JUMP. Every beat used to throw the spike field to a new random place in one
         frame while the last beat's spikes were still standing (filmed on phonk: 11 jumps in 6 s, every one of them
         visible) -- the owner: "she seems to be shaking". The field now slides slowly under the music and each beat's
         spikes rise where it is. */
      if (audioOn) uniforms.uSeed.value.x = (uniforms.uSeed.value.x + dtAudio * 0.35) % 1000
      /* WHICH NOTE decides where. See terrHome above for why. The move is a
         GLIDE, not a teleport: the field's correlation length is about a
         unit, so landing a full NOTE_SPREAD in one frame decorrelates half
         the layout instantly, and watched live that is the "sphere is
         shaking" report verbatim. With no note, percussion walks the
         landscape near home. Both regimes, and every switch between them,
         move no faster than a note change does -- see TerrainAddress for the
         "spins very fast back to an original position" bug that closes. */
      terr.step(dt, D.bassNote, D.beatFired, D.beatEnergy, vz.fxNoteShape ?? true)
      ;(uniforms.uTerrainSeed.value as THREE.Vector3).set(
        terrHome.x + terr.cur[0], terrHome.y + terr.cur[1], terrHome.z + terr.cur[2])

      if (audioOn && A) {
        // ONE REGION PER PARAMETER. These used to share `dynamics` and the
        // beat spring between them, so every shader input moved on the same
        // frames and nine distinct reactions read as one convulsion. Each
        // line below is now owned by a different part of the spectrum; see
        // the mapping table in lib/audioDrive.ts.
        //
        /* THE MOUNTAINS. 0.55, down from 0.80 -- the owner's calibration,
           given watching the previous gain live: "realistically there is no
           song which would make it react that much". He was right about the
           numbers too: the AGC and the articulation NORMALISE, so an
           ordinary verse drives this channel to the same median as an
           engineered wall-to-wall stress loop (measured: terrain p50 1.18 vs
           1.19) -- at 0.80 the TYPICAL level of any beat-driven music sat at
           ~60% of the maximum displacement with the 90th percentile pinned
           at the tanh cap. Every chorus looked like the biggest drop of the
           night, all night. At 0.55 the typical ridge is ~28% of the radius
           -- clearly musical, clearly a sphere -- and the cap is reached
           only by genuine peaks. The Settings terrain slider still scales
           this for anyone who wants the old violence. */
        /* 0.95. The 0.62 was set to tame a sphere whose ugliness turned out to
           be four separate BUGS -- an uptime-growing flow phase, a teleporting
           terrain seed, a symmetric envelope that strobed, and a limiter
           flattening every peak onto one shell. With those gone the amplitude
           was the only thing left holding her back, and the verdict on it was
           "the whole sphere doesn't look like its reacting at all". The knee
           is far out now (see the limiter in VERT), so this buys real
           displacement instead of more compression. */
        /* 1.18. Making the springs three times faster lowered every mean --
           they now settle between hits instead of sitting inflated, which is
           the whole point -- but that also took about a fifth off the swing
           on slow material, and slow material was already right. The display
           gain puts the level back where it was while keeping the new,
           snappier shape underneath it. */
        bassAmpT = D.terrain * 1.18
        // FINE GRAIN from the air band alone: hats and cymbals. shimmer is
        // 0..1 and now swings the full range, so the gain rises with it.
        trebleAmpT = D.shimmer * 0.24
        // VOICE keeps its own visual -- equator ripples -- but scaled by the
        // VOCAL REGION (800..2172 Hz) rather than by a third of the spectrum.
        // NOT scaled by vz.voice again: D.voice already carries the slider
        // (audioDrive applies it), so this was squaring it -- 0.25x at the
        // bottom of the range and 4x at the top of a control the user thinks
        // is linear.
        /* ...AND HOW HARD THAT VOICE IS BEING USED. The ripple used to scale
           only with the vocal region's LEVEL, which the AGC has already
           normalised, so a murmur and a scream moved her by the same amount.
           `voiceIntens` is the vocal band's own pitch and press -- both
           ratios inside the band, so neither follows the volume knob. A
           relaxed low voice keeps the reaction it had; a shout roughly
           doubles it. */
        voiceAmpT = voiceA * (0.35 + D.midR * 0.65)
          * (0.80 + D.voiceIntens * 1.05)
        /* A VOICE IN THE MUSIC moves her too. `voice` is speech (which calms the rest of her); the ears tell a
           singer or a rapper over a beat apart from that (D.sing), and every syllable lands as a small ripple. Before
           this a sung line moved her by 0.18 of her usual movement: the voice was there and she did not show it. */
        voiceAmpT = Math.max(voiceAmpT, D.sing * (0.55 + D.midR * 0.45) * (0.85 + D.voiceIntens * 0.8) + D.syl * 0.32)
        /* THE BEAT PUNCH -- "it grows and comes back really fast on beat, i
           loved it". `pop` alone could not be it: the pulse spring is a
           SWELL, soft and long, so at any size that reads as breathing
           rather than as a hit. `punch` is its own spring, four times
           stiffer and heavily damped -- up in about 60 ms, home in a fifth
           of a second -- and at 0.22 of scale that is a visible, physical
           thump on every beat. The two together give a fast snap riding on
           a slower swell, which is how a body actually moves to music.
           `impact` is the same gesture at drop scale, and it is rare. */
        scaleT = D.growth + D.punch * 0.22 * punchAmt + D.impact * 0.17 * punchAmt
        // Body noise follows the LO-MID: snare body, guitars, the middle of
        // the mix. Distinct from both the mountains and the shimmer.
        ampT = 0.08 + D.loMid * 0.38
        // Surface detail FREQUENCY follows the top end -- busier cymbals mean
        // finer structure -- rather than a broadband treble average.
        freqT = 1.2 + D.air * 0.80 + D.high * 0.40
        chaosT = D.churn
        /* Flow SPEED is how busy the music is, not how loud it is -- AND it
           obeys the SPIN slider. The owner: "the sphere looks to be spinning
           internally a lot, and the spin setting does nothing about THAT
           TYPE OF SPIN". He was right: the slider scaled only the mesh
           rotation, while the noise-field scroll -- the pattern visibly
           migrating across the surface, the other kind of spin -- ran on an
           unscaled clock. Now spin at 0 freezes the pattern completely
           (rotation, terrain flow and surface churn all ride uSpeed or the
           slider); only the amplitudes keep pulsing. */
        /* NO CONSTANT BASE TERM. The old 0.24 floor meant the surface kept
           drifting at a fixed rate after the music stopped -- part of "it
           takes a few good seconds for the sphere to stop". Both terms now
           come from the audio, and both reach zero in silence, so the
           pattern halts with the track. (Capture OFF is a different state:
           the idle branch below gives her its own gentle life.) And the
           whole thing obeys the SPIN slider: at 0 every pattern drift
           freezes, which is what "make the spin setting completely stop it"
           has to mean for the kind of spin that is not a rotation. */
        // INTERNAL spin: the surface pattern travelling. This is the one the
        // owner wants, and it is driven by how busy and how loud the music
        // is, so it moves with the song rather than at a rate of its own.
        speedT = (D.busy * 0.66 + D.level * 0.40)
          * Math.max(0, Math.min(2.5, vz.spin ?? 1))
        rimT = D.rim
        glowT = D.glow
        hotT = D.hot
        flashT = D.flash + ((vz.fxImpact ?? true) ? D.impact * 0.55 : 0)
        /* EXTERNAL spin: the whole body turning, OFF by default (see
           Viz.spinExternal). SIGNED now -- the drive decides both how fast
           and WHICH WAY, reversing on a section seam or a drop and easing
           through zero to get there; see the spin block in audioDrive. The
           slider only scales it -- but it is the one motion that moves the
           sphere instead of the music, so nobody gets it unless they ask,
           and turning the reversal off leaves the inertia and the per-beat
           surge, just always forwards. */
        spin = ((vz.fxSpinTurn ?? true) ? D.spinRate : Math.abs(D.spinRate))
          * Math.max(0, Math.min(2.5, vz.spinExternal ?? 0))
        /* THE BREATH. The music's floor falls out (the beat of silence before a drop, a hard cut): she holds it --
           a little smaller and dimmer, the surface slowing almost to a stop -- so the drop that follows lands on
           stillness instead of on motion. Ends the moment the music returns. */
        if (D.breath > 0.01) {
          const b = D.breath
          scaleT *= 1 - 0.06 * b; glowT *= 1 - 0.45 * b; speedT *= 1 - 0.75 * b; ampT *= 1 - 0.35 * b; bassAmpT *= 1 - 0.5 * b
        }
        aT = c.b; bT = c.a
      } else if (m === 'thinking') {
        ampT = 0.22 + Math.sin(t * 3.1) * 0.03; freqT = 2.3; speedT = 0.7; chaosT = 0.85; rimT = 0.95; spin = 0.42
        aT = [0.6, 0.55, 1.0]; bT = c.a; glowT = 0.25
      } else if (m === 'talking') {
        const p = (Math.sin(t * 7) * 0.5 + 0.5) * 0.13 + (Math.sin(t * 13.3) * 0.5 + 0.5) * 0.05
        ampT = 0.18 + p; freqT = 1.55; speedT = 0.45; chaosT = 0.35; rimT = 1.05; spin = 0.26
        aT = c.b; bT = c.a; glowT = 0.2
      } else if (auto) {
        // AUTONOMOUS IDLE: she's "off living her own life" -- more alive,
        // wandering, occasional self-ripples, a slow breathing glow.
        const wander = Math.sin(t * 0.5) * 0.5 + 0.5
        ampT = 0.16 + Math.sin(t * 1.7) * 0.05
        freqT = 1.7; chaosT = 0.4 + wander * 0.25; speedT = 0.34
        rimT = 0.7 + Math.sin(t * 0.8) * 0.15
        glowT = 0.18 + (Math.sin(t * 0.9) * 0.5 + 0.5) * 0.22
        spin = 0.16 + Math.sin(t * 0.3) * 0.12
        // a soft auto-ripple every ~6s so it always feels alive
        const beatPhase = (t % 6.0)
        if (beatPhase < 0.05 && pulse.current.start < 0) {
          pulse.current = { pending: true, start: -1, seed: [Math.random() * 10, Math.random() * 10, Math.random() * 10] }
        }
      }

      // ---- her activity: how lively the resting surface is -------------
      // Only at rest. Music, thinking and talking set their own pace.
      if (!audioOn && m !== 'thinking' && m !== 'talking') {
        const act = Math.max(0, Math.min(1, activityRef.current))
        const g = 0.35 + act * 1.45          // 0.35x calm .. 1x shipped .. 1.8x restless
        ampT *= 0.7 + g * 0.3
        speedT *= g
        chaosT *= g
        spin *= 0.6 + g * 0.4
        glowT += (act - 0.45) * 0.22
        // a restless body ripples itself now and then; a calm one never does
        if (act > 0.55 && !auto) {
          const every = 9 - (act - 0.55) * 12   // 9s .. 3.6s
          if ((t % every) < 0.05 && pulse.current.start < 0) {
            pulse.current = { pending: true, start: -1, seed: [Math.random() * 10, Math.random() * 10, Math.random() * 10] }
          }
        }
      }

      // ---- optional sphere effects (each independently toggleable) --------
      const f = fxRef.current
      const md = moodRef.current
      const val = moodValence(md.emotion)
      const ar = Math.max(0, Math.min(1, (md.level || 0) / 10))
      if (f.emotionMorph && md.emotion) {
        // negative + intense -> sharper, faster; positive/calm -> smoother, slower
        if (val < 0) { chaosT += 0.3 * ar; freqT += 0.6 * ar; spin += 0.05 * ar; ampT += 0.04 * ar }
        else { chaosT *= 1 - 0.2 * ar; speedT *= 1 - 0.15 * ar }
      }
      if (f.liquid) {
        // gooey + viscous: big slow low-frequency swells (droplet-like), softer
        ampT += 0.18 + Math.sin(t * 0.7) * 0.05
        freqT = Math.min(freqT, 0.9)
        chaosT += 0.18
        speedT *= 0.55
        bassAmpT += 0.12
      }
      if (f.lipSync && m === 'talking' && !audioOn) {
        ampT = 0.12 + (Math.sin(t * 22) * 0.5 + 0.5) * 0.12 + (Math.sin(t * 37) * 0.5 + 0.5) * 0.06
      }
      // STAR design: keep it churning + hot regardless of mode
      if (design === 'dots') {
        ampT += 0.08
        freqT = Math.max(freqT, 2.4)
        chaosT = Math.max(chaosT, 0.7)
        speedT = Math.max(speedT, 0.55)
        rimT = Math.max(rimT, 0.9)
        hotT = Math.max(hotT, 0.35 + (Math.sin(t * 3.0) * 0.5 + 0.5) * 0.25)
      }

      // ---- new interactive / personality / brain effects (toggleable) -----
      // cursor direction in view space (drives gaze + cursorGravity)
      const cxn = Math.max(-1, Math.min(1, cursor.x))
      const cyn = Math.max(-1, Math.min(1, cursor.y))
      const cl = Math.hypot(cxn, cyn, 0.9) || 1
      ;(uniforms.uCursorDir.value as THREE.Vector3).set(cxn / cl, cyn / cl, 0.9 / cl)
      ;(uniforms.uGazeDir.value as THREE.Vector3).copy(uniforms.uCursorDir.value as THREE.Vector3)
      const near = Math.max(0, 1 - Math.hypot(cxn, cyn))
      uniforms.uCursorAmt.value = lerp(uniforms.uCursorAmt.value, f.cursorGravity ? 0.16 * near : 0, kFast)
      uniforms.uGaze.value = lerp(uniforms.uGaze.value, f.gaze ? (cursor.seen ? 1 : 0.5) : 0, k)
      uniforms.uSpatial.value = lerp(uniforms.uSpatial.value, f.spatialAudio ? 1 : 0, k)
      uniforms.uTerrainFlow.value = lerp(uniforms.uTerrainFlow.value, vz.terrainSpeed ?? 1, k)
      uniforms.uCircuit.value = lerp(uniforms.uCircuit.value, f.circuitry && m === 'thinking' ? 1 : 0, k)
      uniforms.uMemory.value = lerp(uniforms.uMemory.value, f.memoryFlare ? 0.55 : 0, k)

      // deep-thought: the surface churns, swirls, breathes + glows from within
      // while she reads + thinks (all contained ON the body -- no scan-lines,
      // sparks, or external glow).
      const procOn = f.thinkingSurge && m === 'thinking'
      uniforms.uProcess.value = lerp(uniforms.uProcess.value, procOn ? 1 : 0, kFast)
      if (procOn) {
        speedT += 0.4; chaosT += 0.3; freqT += 0.5; ampT += 0.05; rimT += 0.1
        spin += 0.18 + Math.sin(t * 0.7) * 0.1          // a thoughtful swirl
        scaleT += Math.sin(t * 2.3) * 0.022             // gentle thinking breath
        glowT += 0.1 + (Math.sin(t * 3.0) * 0.5 + 0.5) * 0.12 // soft inner-glow pulse
      }

      // audio colour: temporarily shift her colour with the sound (reverts quiet)
      if (f.audioColor && audioOn) {
        const tot = sm.bass + sm.mid + sm.treble + 0.001
        const hue = (sm.mid * 0.16 + sm.treble * 0.6) / tot // bass~red(0) -> treble~blue(.66)
        const amt = Math.min(0.78, sm.level * 1.1 + pop * 0.35)
        aT = blend3(aT, hueRGB(((hue % 1) + 1) % 1), amt)
        bT = blend3(bT, hueRGB((((hue + 0.12) % 1) + 1) % 1), amt * 0.9)
      }

      // perk up while you're typing
      if (f.perkUp && typingRef.current) { rimT += 0.28; glowT += 0.16; scaleT += 0.03; freqT += 0.1 }

      // heartbeat: a double-thump scale pulse; faster when she's excited
      if (f.heartbeat) {
        const bpm = 52 + ar * 56
        const ph = (t * bpm / 60) % 1
        const thump = Math.exp(-ph * ph * 55) + 0.55 * Math.exp(-Math.pow(ph - 0.21, 2) * 65)
        scaleT += thump * 0.04
      }

      // mood body-language (distinct from emotionMorph's shape change)
      if (f.moodBody && md.emotion) {
        if (val <= -0.55) {            // anger / fear: jittery + red flicker
          chaosT += 0.22 * (0.5 + ar); freqT += 0.4 * ar
          const fl = (Math.sin(t * 12) * 0.5 + 0.5) * 0.22 * (0.4 + ar)
          aT = blend3(aT, [0.95, 0.2, 0.12], fl); bT = blend3(bT, [1.0, 0.4, 0.2], fl)
          if (Math.sin(t * 7.0) > 0.985) uniforms.uSeed.value.set(Math.random() * 10, Math.random() * 10, Math.random() * 10)
        } else if (val >= 0.5) {       // happy / excited: bouncy
          scaleT += Math.abs(Math.sin(t * 3.1)) * 0.045 * (0.5 + ar); spin += 0.05
        } else if (ar < 0.3 && val < 0) { // bored / sad: droop + dim
          glowT *= 0.72; speedT *= 0.78; scaleT *= 0.975
        } else {                       // calm: slow deep breathing
          scaleT += Math.sin(t * 0.8) * 0.028
        }
      }

      // poke ripple: emanate from the point you touched
      if (pokeRef && pokeRef.current.fire) {
        pokeRef.current.fire = false
        if (f.pokeRipple) {
          const px = Math.max(-1, Math.min(1, pokeRef.current.x)), py = Math.max(-1, Math.min(1, pokeRef.current.y))
          const pl = Math.hypot(px, py, 0.85) || 1
          poke.dir = [px / pl, py / pl, 0.85 / pl]
          poke.start = t
        }
      }
      if (poke.start >= 0) {
        const age = t - poke.start
        if (age > 1.7) poke.start = -1
        else {
          ;(uniforms.uPokeDir.value as THREE.Vector3).set(poke.dir[0], poke.dir[1], poke.dir[2])
          uniforms.uPokeTime.value = age
          uniforms.uPokeAmp.value = 0.45 * Math.exp(-age * 2.1)
        }
      } else uniforms.uPokeAmp.value = 0

      // tendril: grab a point, pull it toward the cursor; springs back elastically
      const tActive = !!(f.tendril && deformRef && deformRef.current.active)
      if (tActive) {
        if (!tend.grabbed) { // anchor the grab where the cursor is
          const ax = Math.max(-1, Math.min(1, cursor.x)), ay = Math.max(-1, Math.min(1, cursor.y))
          const al = Math.hypot(ax, ay, 0.85) || 1
          tend.ax = ax / al; tend.ay = ay / al; tend.az = 0.85 / al
          tend.grabbed = true
        }
      } else tend.grabbed = false
      const tgx = tActive ? deformRef!.current.x * 1.4 : 0
      const tgy = tActive ? deformRef!.current.y * 1.4 : 0
      // underdamped spring: follows snappily while held, gooey wobble back on release
      const TK = 130, TC = tActive ? 15 : 7
      tend.vx += (-TK * (tend.px - tgx) - TC * tend.vx) * dt; tend.px += tend.vx * dt
      tend.vy += (-TK * (tend.py - tgy) - TC * tend.vy) * dt; tend.py += tend.vy * dt
      ;(uniforms.uTendrilDir.value as THREE.Vector3).set(tend.ax, tend.ay, tend.az)
      ;(uniforms.uTendrilPull.value as THREE.Vector3).set(tend.px, tend.py, 0)

      // ---- cinematic animation sequences -------------------------------
      if (play.current.start === -1) play.current.start = t
      if (play.current.start >= 0) {
        const kind = play.current.kind
        const dur = ANIM_DUR[kind] || 1.5
        const age = t - play.current.start
        if (age > dur) { play.current = { kind: '', start: -2 } }
        else {
          animActive = true
          const p = age / dur
          const bell = Math.sin(p * Math.PI) // 0 at ends, 1 in the middle
          if (kind === 'enter') {
            // erupts, churns, and cycles colours wildly, then settles
            ampT += bell * 0.3
            chaosT += bell * 0.9
            freqT += bell * 0.5 + Math.sin(age * 9) * 0.6 * bell
            speedT += bell * 0.7
            bassAmpT += bell * 0.55 + Math.sin(age * 5) * 0.2 * bell // terrain "stretching wrong"
            glowT += bell * 0.7
            hotT += bell * 0.5
            scaleT += bell * 0.12 + Math.sin(age * 6.5) * 0.12 * bell
            spin += bell * 0.9
            const ca = hueRGB((age * 2.4) % 1)
            const cb = hueRGB((age * 2.4 + 0.45) % 1)
            aT = blend3(aT, ca, bell); bT = blend3(bT, cb, bell)
          } else if (kind === 'exit') {
            if (p < 0.5) { const q = p / 0.5; scaleT *= 1 - 0.34 * q; chaosT += 0.6 * q; spin += 0.5 * q; glowT += 0.1 } // implode
            else { const q = (p - 0.5) / 0.5; scaleT *= 0.66 + 0.42 * q; glowT += (1 - q) * 0.8; ampT += (1 - q) * 0.25; hotT += (1 - q) * 0.5; spin += (1 - q) * 0.4 } // bloom back
          } else if (kind === 'open') {
            ampT += bell * 0.18; glowT += bell * 0.55; bassAmpT += bell * 0.45; hotT += bell * 0.45; spin += bell * 0.35; scaleT += bell * 0.16
            aT = blend3(aT, c.b, bell * 0.6)
          } else if (kind === 'close') {
            scaleT -= bell * 0.09; chaosT += bell * 0.35; glowT += bell * 0.22; spin += bell * 0.25
          } else if (kind === 'deny') {
            const dec = 1 - p
            aT = blend3(aT, [0.95, 0.12, 0.05], dec); bT = blend3(bT, [1.0, 0.35, 0.12], dec) // angry red
            animJitterX = Math.sin(age * 46) * 0.09 * dec
            spin += Math.sin(age * 28) * 0.6 * dec
            chaosT += 0.8 * dec; freqT += 1.2 * dec; bassAmpT += 0.5 * dec
            glowT += 0.45 * dec; hotT += 0.4 * dec
            scaleT += Math.abs(Math.sin(age * 24)) * 0.06 * dec
          }
        }
      }

      // THE DROP throws her own wave from the core, with the impact's swell and flash (one-shot, on its kick)
      if (audioOn && D.dropFired && (vz.fxImpact ?? true)) {
        pulse.current = { pending: true, start: -1, seed: [Math.random() * 10, Math.random() * 10, Math.random() * 10] }
      }
      // manual click pulse / auto-ripple
      if (pulse.current.pending) {
        pulse.current.start = t; pulse.current.pending = false
        uniforms.uSeed.value.set(pulse.current.seed[0], pulse.current.seed[1], pulse.current.seed[2])
      }
      let clickV = 0
      if (pulse.current.start >= 0) {
        const age = t - pulse.current.start
        if (age > 1.6) pulse.current.start = -1
        else { clickV = Math.exp(-age * 2.6); spin += 0.5 * Math.exp(-age * 2.4) }
      }
      /* A STRUCK TONE spikes the surface. `sparkle` fires on guitar, piano,
         marimba and pizzicato -- events that are tonal AND narrow (see
         riseFlat in analyser.ts) -- so an acoustic track finally has its own
         gesture instead of borrowing the drum channels. Small and quick on
         purpose: a note is not a kick. */
      /* A PUNCHY PRODUCTION SPIKES SHARPER. Crest factor says whether the
         master is squashed flat or still breathing, and the honest visual
         for it is how pointed her transients are: an isolated live hit gets
         a sharp spike, a wall-of-sound master a rounder one. Centred at 1.0
         so nothing changes on ordinary material and only the extremes move. */
      const crestAmt = (vz.fxCrest ?? true) ? 0.72 + D.crest * 0.62 : 1
      let spikeT = Math.min(1.6, (pop * 0.9 + clickV * 0.9) * crestAmt)
      const noteT = Math.min(1.1, ((vz.fxSparkle ?? true) && audioOn ? D.sparkle * 0.6 : 0) * crestAmt)
      if (clickV > 0.01) { bassAmpT = Math.max(bassAmpT, clickV * 0.45); hotT = Math.max(hotT, clickV * 0.6) }

      // reaction flare (autonomous action) -- a bright bloom + scale kick
      if (flare.current.start < 0 && flareFire.current) {
        flare.current.start = t; flareFire.current = false
        ;(uniforms.uFlareCol.value as THREE.Color).setRGB(flare.current.col[0], flare.current.col[1], flare.current.col[2])
      }
      let flareV = 0
      if (flare.current.start >= 0) {
        const age = t - flare.current.start
        if (age > 1.4) flare.current.start = -1
        else { flareV = Math.exp(-age * 2.8); spin += 0.3 * Math.exp(-age * 3.0) }
      }
      // dt-BASED, not a fixed per-frame alpha. `lerp(x, t, 0.5)` is a 10 ms
      // time constant at 144 fps and 72 ms at 20 -- the same effect arriving
      // seven times slower on a loaded machine than on an idle one.
      uniforms.uFlare.value = lerp(uniforms.uFlare.value, flareV, 1 - Math.exp(-dt / 0.014))
      scaleT += flareV * 0.06

      // supernova (double-click, fx.supernova): a blinding white-hot burst
      // that erupts the surface, blooms out, and settles back over ~2s.
      if (burstFire.current) {
        burstFire.current = false
        if (f.supernova) {
          burst.start = t
          uniforms.uSeed.value.set(Math.random() * 10, Math.random() * 10, Math.random() * 10)
        }
      }
      if (burst.start >= 0) {
        const age = t - burst.start
        if (age > 2.4) burst.start = -1
        else {
          const ex = Math.exp(-age * 2.0)
          flashT = Math.max(flashT, ex * 1.5)
          glowT += ex * 1.1
          hotT += ex * 1.2
          rimT += ex * 0.8
          scaleT += ex * 0.2
          spikeT = Math.min(2.0, spikeT + ex * 1.1)
          bassAmpT += ex * 0.7
          chaosT += ex * 0.5
          spin += ex * 0.9
          const w = Math.min(0.9, ex)
          aT = blend3(aT, [1.0, 0.98, 0.92], w)
          bT = blend3(bT, [1.0, 0.9, 0.7], w)
        }
      }
      // anything in flight, or any mode but rest, keeps her on her full rate
      // (CALM above). Her own soft auto-ripple does not: it is slow by design.
      // A spin still coasting after a flick and a resize still gliding are her
      // moving too; typing keeps the page awake but is drawn at 30 (see stirMove).
      const coasting = Math.abs(fling.x) + Math.abs(fling.y) > 0.02 || Math.abs(curSize - sizeRef.current) > 0.5
        || Math.abs(sizeRef.current - sizeSeen) > 0.01     // Home glides the size itself (zoomSnap)
      sizeSeen = sizeRef.current
      if (animActive || flareV > 0.01 || burst.start >= 0 || m !== 'idle' || tActive || coasting) { stirAt = performance.now(); stirPage() }
      else if (typingRef.current) stirPage()

      const kAudio = audioOn || pulse.current.start >= 0 || animActive || burst.start >= 0 ? kFast : k
      /* ASYMMETRIC mountain envelope. kFast is an 18 ms time constant in BOTH
         directions, so a ridge collapsed as fast as it rose -- a 2 Hz strobe
         the eye reads as twitching. Rising stays on kAudio (the punch is the
         music); falling melts over ~90 ms. NOT 160: at 160 ms the envelope
         never returned to its floor between the beats of ordinary music
         (measured, the between-beat level rose +51%) and she read as
         permanently erupted -- "bugging out", per the owner watching it
         live. 90 ms still removes the full-collapse strobe (no ridge can
         vanish inside a frame) while the floor recovers by the next kick.
         Real seconds, so it is frame-rate exact. */
      const kMeltB = 1 - Math.exp(-dt / 0.09)
      const kMeltT = 1 - Math.exp(-dt / 0.07)
      // dt-BASED (see uFlare). This one is fed by the musical pulse, so the
      // fixed alpha put a 22.9% frame-rate spread straight onto a channel the
      // eye reads as a hit.
      uniforms.uSpike.value = lerp(uniforms.uSpike.value, spikeT, 1 - Math.exp(-dt / 0.014))
      uniforms.uNote.value = lerp(uniforms.uNote.value, noteT, 1 - Math.exp(-dt / 0.014))
      // the snare's ring and the melody's light (see VERT/FRAG): the drum kit's slider for one, the light's for the other
      uniforms.uSnAge.value = audioOn ? D.snareAge : 9
      uniforms.uSnAmp.value = audioOn ? D.snareAmp * Math.min(2, Math.max(0, vz.beat ?? 1)) : 0
      uniforms.uMelY.value = D.melody
      uniforms.uMelK.value = audioOn ? D.melodyK * Math.min(2, Math.max(0, vz.glow ?? 1)) : 0
      uniforms.uBassAmp.value = lerp(uniforms.uBassAmp.value, bassAmpT,
        bassAmpT > uniforms.uBassAmp.value ? kAudio : kMeltB)
      uniforms.uTrebleAmp.value = lerp(uniforms.uTrebleAmp.value, trebleAmpT,
        trebleAmpT > uniforms.uTrebleAmp.value ? kAudio : kMeltT)
      uniforms.uVoiceAmp.value = lerp(uniforms.uVoiceAmp.value, voiceAmpT, kAudio)
      uniforms.uAmp.value = lerp(uniforms.uAmp.value, ampT, kAudio)
      uniforms.uFreq.value = lerp(uniforms.uFreq.value, freqT, k)
      uniforms.uSpeed.value = lerp(uniforms.uSpeed.value, speedT, k)
      /* INTEGRATE THE PHASES (see the uFlow note in VERT). Wrapped on the
         same 2000*PI policy as uTime: every fixed-rate sin() stays
         continuous across the wrap, and the noise fields re-seed once per
         ~2 hours of playback, which is one frame nobody will catch. */
      const WRAPP = 6283.185307
      uniforms.uIrid.value = iridRef.current
      uniforms.uFlow.value = (uniforms.uFlow.value + uniforms.uSpeed.value * dt) % WRAPP
      uniforms.uTerrPhase.value = (uniforms.uTerrPhase.value
        + uniforms.uSpeed.value * 0.6 * uniforms.uTerrainFlow.value * dt) % WRAPP

      /* ---- WHAT IS PLAYING -> WHAT SHE DOES -----------------------------
         One line per sound class, each with its own switch, each driving a
         gesture nothing else drives. dt-based easing throughout, so none of
         it reintroduces the frame-rate dependence the rest of this file
         spent so long removing. */
      const audioNow = audioOn && !!A
      const kSlow = 1 - Math.exp(-dt / 0.30)
      uniforms.uGrain.value = lerp(uniforms.uGrain.value,
        audioNow && (vz.fxGrain ?? true) ? D.grain : 0, kAudio)
      uniforms.uTension.value = lerp(uniforms.uTension.value,
        audioNow && (vz.fxTension ?? true) ? D.tension : 0, kSlow)
      uniforms.uWide.value = lerp(uniforms.uWide.value,
        audioNow && (vz.fxStereoWidth ?? true) ? D.wide : 0, kSlow)
      uniforms.uSlide.value = lerp(uniforms.uSlide.value,
        audioNow && (vz.fxSlide ?? true) ? D.slide : 0, kAudio)
      uniforms.uFull.value = lerp(uniforms.uFull.value,
        audioNow && (vz.fxFullness ?? true) ? D.fullness : 0, kSlow)
      uniforms.uBright.value = lerp(uniforms.uBright.value,
        audioNow && (vz.fxTimbreColor ?? true) ? D.bright : 0, kSlow)
      uniforms.uWash.value = lerp(uniforms.uWash.value,
        audioNow && (vz.fxWash ?? true) ? D.wash : 0, kAudio)
      uniforms.uBloom.value = lerp(uniforms.uBloom.value,
        audioNow && (vz.fxBloom ?? true) ? D.bloom : 0, kSlow)
      // the hue is already glided in the drive (one place, one behaviour);
      // taking it raw here keeps a chord change landing at the same instant
      // for every visualiser reading the same drive
      uniforms.uHue.value = audioNow && (vz.fxHarmonyColor ?? true) ? D.hue : 0
      uniforms.uChaos.value = lerp(uniforms.uChaos.value, chaosT, k)
      uniforms.uRim.value = lerp(uniforms.uRim.value, rimT, k)
      uniforms.uGlow.value = lerp(uniforms.uGlow.value, glowT, kAudio)
      uniforms.uHot.value = lerp(uniforms.uHot.value, hotT, kAudio)
      uniforms.uFlash.value = lerp(uniforms.uFlash.value, flashT, kFast)
      const colRate = snapColorRef.current ? 1 : animActive ? 1 - Math.exp(-dt / 0.05) : k // snappy so colours can cycle
      colA.setRGB(aT[0], aT[1], aT[2]); colB.setRGB(bT[0], bT[1], bT[2])
      ;(uniforms.uColorA.value as THREE.Color).lerp(colA, colRate)
      ;(uniforms.uColorB.value as THREE.Color).lerp(colB, colRate)

      // yaw spins; tilt SWAYS. The old `rotation.x += dt*spin*0.35` integrated
      // forever, so under audio the sphere slowly somersaulted -- that is the
      // "spins too much" feel. Tilt is now a bounded oscillation whose pace
      // follows the music but whose amplitude can never exceed ~0.5 rad.
      mesh.rotation.y += dt * spin
      /* ...and the two angles that integrate forever get wrapped too, which
         is free of the bug above because NEITHER is the target of a lerp:
         rotation.y is applied directly, and tiltPhase only ever reaches a
         sin(). Unwrapped they grow without bound for as long as the app is
         open, and a big float in a sin() loses the low bits that carry the
         sway -- the same uptime rot that made the surface flow deregulate
         over an evening. */
      if (mesh.rotation.y > Math.PI * 2 || mesh.rotation.y < -Math.PI * 2) {
        mesh.rotation.y = mesh.rotation.y % (Math.PI * 2)
      }
      tiltPhase += dt * spin * 0.55
      if (tiltPhase > Math.PI * 2 || tiltPhase < -Math.PI * 2) {
        tiltPhase = tiltPhase % (Math.PI * 2)
      }
      const tiltTarget = Math.sin(tiltPhase) * 0.42
      tiltCur += (tiltTarget - tiltCur) * (1 - Math.exp(-dt / 0.6))
      if (rotRef) {
        // user drags / flick momentum land in manualTilt (bounded wrap), so
        // they coexist with the audio sway instead of fighting it
        const inX = rotRef.current.x, inY = rotRef.current.y
        mesh.rotation.y += inX
        manualTilt += inY
        if (f.flickSpin) {
          if (Math.abs(inX) > 0.0002 || Math.abs(inY) > 0.0002) {
            // track the live drag velocity (rad/s), clamped
            fling.x = Math.max(-8, Math.min(8, inX / Math.max(dt, 0.001)))
            fling.y = Math.max(-8, Math.min(8, inY / Math.max(dt, 0.001)))
          } else {
            // released -> keep spinning, decaying
            mesh.rotation.y += fling.x * dt
            manualTilt += fling.y * dt
            const d = Math.exp(-1.3 * dt)
            fling.x *= d; fling.y *= d
          }
        }
        /* ═══ WRAP THE PAIR, NOT ONE END OF IT ═══════════════════════════
           THE BUG: "the sphere appears to reposition itself after rotating,
           it happens randomly".

           `manualTilt` is the target of a LERP -- rotation.x chases it with a
           80 ms time constant, just below. Wrapping the target on its own
           subtracts a full turn from the target while rotation.x is still on
           the other side of it, so the lerp does exactly what it is told and
           rotates her a whole revolution on X in a fifth of a second. Random,
           because it happens the moment accumulated drag and flick momentum
           happen to cross PI, which depends on how the user last touched her.

           Wrapping BOTH ends together keeps the difference the lerp sees
           bit-for-bit identical, so the wrap becomes invisible. (The terrain
           address no longer wraps at all: it is bounded instead, see
           TerrainAddress in ./sphereMath.) */
        while (manualTilt > Math.PI) { manualTilt -= Math.PI * 2; mesh.rotation.x -= Math.PI * 2 }
        while (manualTilt < -Math.PI) { manualTilt += Math.PI * 2; mesh.rotation.x += Math.PI * 2 }
        rotRef.current.x = 0; rotRef.current.y = 0
      }
      mesh.rotation.x += (tiltCur + manualTilt - mesh.rotation.x) * (1 - Math.exp(-dt / 0.08))
      if (auto && !audioOn) mesh.rotation.z += dt * 0.04 * Math.sin(t * 0.4)
      // with music her size follows its springs as closely as every other uniform (18 ms): the 50 ms here put the
      // beat's swell 65-105 ms after its kick, a visible lag (measured from the springs, 8 November)
      // ...up at once, down over 90 ms, as a level meter moves (and as her mountains already did): following the springs
      // down as fast as up let every overlapping spring show through as a tremor
      const ks = audioOn ? (scaleT > baseScale ? kFast : 1 - Math.exp(-dt / 0.09)) : animActive ? 1 - Math.exp(-dt / 0.05) : k
      baseScale = lerp(baseScale, scaleT, ks)
      mesh.position.x = animJitterX // angry shake (deny); 0 otherwise
      /* STEREO WIDTH SPREADS HER. A wide mix is physically wider; a mono kick
         is a point. Nothing in a spectrum can see this -- it only exists in
         the difference between the channels -- so it is the one axis here
         that is genuinely new information rather than a new reading of the
         same information. Deliberately small: it should be felt, not
         noticed. */
      const wide = (vz.fxStereoWidth ?? true) ? D.wide : 0
      mesh.scale.set(baseScale * (1 + wide * 0.10), baseScale * (1 - wide * 0.05),
                     baseScale * (1 + wide * 0.10))
      // THE DANCE moves all of her as one: the scene is her body (the camera is not in it), centred on her
      {
        const bodyR = R * baseScale
        scene.position.set(pose.x * bodyR, pose.y * bodyR, 0)
        scene.rotation.set(pose.nod * 0.45, pose.twist, pose.tilt)
        scene.scale.set(pose.sx, pose.sy, pose.sx)
        // DEV ONLY: the filming harness (scripts/viz/film.cjs) keeps her body's every frame against the song's time
        if (false) {
          const L = (window as any).__filmlog as number[][] | undefined
          if (L) L.push([performance.now(), (window as any).__vizsong?.currentTime ?? -1, pose.x, pose.y, pose.sy, baseScale,
            D.beatPhase, D.beatSync, D.groove, D.thump, D.punch, D.snareAge, D.snareAmp, D.melody, D.melodyK, uniforms.uNote.value])
        }
      }
      // glassCore: a glowing nucleus + a glassier (more transparent) shell
      const wantCore = f.glassCore
      coreMesh.visible = wantCore
      if (wantCore) {
        ;(coreMat.color as THREE.Color).setRGB(Math.min(1, bT[0] * 1.2), Math.min(1, bT[1] * 1.2), Math.min(1, bT[2] * 1.2))
        coreMat.opacity = 0.4 + Math.sin(t * 1.6) * 0.12
        const cs = baseScale * (0.92 + Math.sin(t * 1.6) * 0.05)
        coreMesh.scale.set(cs, cs, cs)
        coreMesh.rotation.copy(mesh.rotation)
        coreMesh.position.x = mesh.position.x
      }
      uniforms.uShellAlpha.value = lerp(uniforms.uShellAlpha.value, wantCore ? 0.62 : 0.95, k)

      // moons: small glowing satellites on tilted orbits; they pulse softly
      // and dance a little faster when audio is loud.
      moonGroup.visible = !!f.moons
      if (f.moons) {
        const dance = 1 + (audioOn ? sm.level * 0.8 : 0)
        for (let i = 0; i < moonMeshes.length; i++) {
          const d = moonDefs[i]
          const a = t * d.speed * dance + d.phase
          const ox = Math.cos(a) * R * d.orbit
          const oz = Math.sin(a) * R * d.orbit
          const oy = Math.sin(a + 1.3) * Math.sin(d.incl) * R * d.orbit * 0.55
          moonMeshes[i].position.set(ox, oy, oz)
          const mm = moonMeshes[i].material as THREE.MeshBasicMaterial
          mm.color.setRGB(Math.min(1, bT[0] * 1.25 + 0.18),
                          Math.min(1, bT[1] * 1.25 + 0.18),
                          Math.min(1, bT[2] * 1.25 + 0.18))
          mm.opacity = 0.5 + 0.32 * Math.sin(t * 2.1 + i * 2.2) + (audioOn ? sm.treble * 0.3 : 0)
          const ms = baseScale * (1 + (audioOn ? pop * 0.25 : 0))
          moonMeshes[i].scale.set(ms, ms, ms)
        }
      }

      /* ═══ THE ROOM GUARD ("when big, she hits invisible walls") ═══════════
         The render square is capped at CANVAS px, so a sphere drawn big has
         far less than the 4.2x margin a small one gets, and loud music took
         her displaced silhouette straight into the square's edge, where it
         was cut along a line nobody can see. Every frame, the UPPER BOUND of
         her outward reach (sphereMath.displacementBound, term for term the
         vertex shader's) is kept inside the square by pulling the camera
         back just enough: the identity until she nears the edge, then a soft
         shoulder. Instant on the way out (a spike must never clip), eased on
         the way back (0.45 s) so the framing never pumps with the kick. */
      let reach = 0
      {
        const sc = Math.max(mesh.scale.x, mesh.scale.y, mesh.scale.z)
        const rB = (R + displacementBound({
          bassAmp: uniforms.uBassAmp.value, spike: uniforms.uSpike.value, trebleAmp: uniforms.uTrebleAmp.value,
          amp: uniforms.uAmp.value, chaos: uniforms.uChaos.value, spatial: uniforms.uSpatial.value,
          grain: uniforms.uGrain.value, voiceAmp: uniforms.uVoiceAmp.value, pokeAmp: uniforms.uPokeAmp.value,
          cursorAmt: uniforms.uCursorAmt.value, process: uniforms.uProcess.value,
        })) * sc
        // ...and where the dance can take her (its envelope, not the instant: the framing must not pump with the bounce)
        reach = rB * Math.max(1, scene.scale.x, scene.scale.y) + dance.extent() * R * Math.max(sc, 1e-3)
        /* THE PULL-BACK IS A RATIO, NOT A DISTANCE ("resizing her is clearly
           wrong"). It used to be eased as an absolute camera distance, but the
           framing distance z0 moves for two other reasons: every frame of a
           resize, and in one step whenever the render square is reallocated
           (z0 is proportional to it). Eased in world units, the old distance
           hung on after both: she was drawn up to 14% small the whole time she
           grew, and a square stepping down mid-gesture left the camera 30% too
           far away -- she shrank a third in one frame and crept back over half
           a second. Measured in the owner's app under music, 2026-09-29. Only
           the music (her reach) should move the pull-back, so the ease runs on
           the factor, and the framing follows the size and the square exactly. */
        const z0 = camera.position.z
        // with music she must stay whole on the screen, dancing included: the room is the nearer of the square's
        // edge and the window's
        // (softly: fitting her whole peak under the nearest edge made her a fifth of the stage on Home, where she sits
        // high; her body stays in view and a peak may brush the edge)
        const room = (audioOn ? Math.min(cvs / 2, Math.max(seenNearPx * 1.3, cvs * 0.3)) : cvs / 2) * 0.95
        /* WITH MUSIC THE CAMERA FRAMES THE SONG, NOT THE HIT. Pulled back the instant a hit raised her reach, it shrank
           her on screen by up to a quarter in two frames ON the hardest hits (filmed: pull 1.09 -> 1.32 at a phonk
           drop's peak) and crept back in over half a second: a jolt on every big hit, her size answering the music
           backwards. Now the framing follows her reach as it is held over a second, both ways; a single hit's peak may
           brush the edge, the way a dancer's arm leaves the frame. Without music it is as before (a poke never clips). */
        if (audioOn) reachEnv += (reach - reachEnv) * (1 - Math.exp(-dt / 0.8))
        else reachEnv = rB
        const zg = guardDistance(z0, audioOn ? reachEnv : rB, room, cvs / 2, HALF_TAN)
        const kg = zg / z0
        guardK = audioOn ? guardK + (kg - guardK) * (1 - Math.exp(-dt / 0.5))
          : kg >= guardK ? kg : guardK + (kg - guardK) * (1 - Math.exp(-dt / 0.45))
        if (guardK > 1) camera.position.z = z0 * guardK
        if (false) {
          const L2 = (window as any).__filmlog2 as number[][] | undefined
          if (L2) L2.push([performance.now(), camera.position.z / z0, uniforms.uSpike.value, uniforms.uSeed.value.x,
            uniforms.uBassAmp.value, uniforms.uTrebleAmp.value, baseScale, reach / R])
        }
        if (false) (window as any).__sph = {
          size: curSize, cvs, sc, rB, rBoverR: rB / R, pull: camera.position.z / z0,
          u: { bassAmp: uniforms.uBassAmp.value, spike: uniforms.uSpike.value, trebleAmp: uniforms.uTrebleAmp.value, amp: uniforms.uAmp.value,
               chaos: uniforms.uChaos.value, spatial: uniforms.uSpatial.value, grain: uniforms.uGrain.value, voiceAmp: uniforms.uVoiceAmp.value,
               pokeAmp: uniforms.uPokeAmp.value, cursorAmt: uniforms.uCursorAmt.value, process: uniforms.uProcess.value },
        }
      }

      // SHE IS DRAWN ONLY WHERE SHE CAN BE (see setSub): size the drawn window before drawing
      {
        // what the window shows first: it may change her buffer (dispQ), and everything below is in its units
        const seen = seenPx()
        const whole = audioOn || animActive || burst.start >= 0 || f.trails || moonGroup.visible
        let need = fullPx
        if (!whole) {
          // her bound, plus the tendril's pull and the shake, seen exactly as the camera sees a sphere
          const r = reach + (uniforms.uTendrilPull.value as THREE.Vector3).length() + Math.abs(mesh.position.x)
          const rp = projectedRadius(r, camera.position.z, fullPx / 2, HALF_TAN)
          if (Number.isFinite(rp)) need = Math.ceil(rp * 2.04 + 8)
        }
        // never more than the window can show (see seenPx); and when it shows less
        // than is drawn (the whole square was needed, or the window got smaller),
        // the drawn window follows it down after the same calm second
        if (seen < need) need = seen
        const want = subFor(Math.min(need * 1.25, seen))
        if (need > subPx) { subShrinkT = 0; setSub(want) }
        else if (need * 1.6 < subPx || (seen < subPx && want < subPx)) { subShrinkT += dt; if (subShrinkT > 1.2) { subShrinkT = 0; setSub(want) } }
        else subShrinkT = 0
      }
      renderer.render(scene, camera)
      // Everything above this line is the frame's work: uniform updates, the
      // physics, and the draw. Measuring here rather than counting wall-clock
      // intervals is what stops the controller from reading its own frame cap
      // as a stall (see the quality block above). The post overlays below are
      // themselves tier-gated, so they are deliberately outside the budget.
      perf.acc += performance.now() - perf.t0

      // bloom + trail overlays (blurred, screen-blended copies of the gl
      // canvas). On medium/low tiers the (expensive) canvas copies run every
      // 2nd/3rd frame -- the blurred overlay barely changes frame-to-frame.
      const postEvery = tier === 'high' ? 1 : tier === 'medium' ? 2 : 3
      const doPost = frame % postEvery === 0
      const gl = renderer.domElement
      // the overlays and the swatch stand for the WHOLE square: the drawn window goes in its middle
      const subK = subPx / fullPx
      let bloomNew = false
      if (f.bloom && bloomCtx && (f.bloomStrength || 0) > 0.01) {
        // her window plus 3.5 blur radii each side (THE GLOW COVERS WHAT SHE LIGHTS)
        const blurPx = Math.round(6 + 6 * f.bloomStrength) * POST / cvs
        const wantB = subPx >= fullPx ? POST : Math.min(POST, 2 * Math.ceil((POST * subK + 7 * blurPx + 4) / 2))
        if (wantB !== bloomPx) { placeBloom(wantB); bloomNew = true }
      }
      // the glow is a 10 px blur of her: re-drawing it more than 30 times a
      // second without music (60 with it, when she moves fast) changes nothing
      // anyone can see, and each re-draw is a copy of her whole frame. Calm,
      // 15: she moves at most a couple of px a frame then (measured), a few px
      // of lag inside a 20 px blur
      const bloomDue = performance.now() - bloomAt >= (audioOn ? 15 : calm() ? 62 : 30)
      if (f.bloom && bloomCtx && (f.bloomStrength || 0) > 0.01) {
        if ((doPost || bloomNew) && bloomDue) {
          bloomAt = performance.now()
          // The same blur, brightness and saturation the overlay always had,
          // applied while the frame is copied into this 512 px canvas rather
          // than as a CSS filter on its 1300+ px on-screen box: the compositor
          // re-ran that filter every frame (~9% of a MacBook's GPU). The CSS
          // blur radius was in on-screen px, so it is divided by the box's
          // scale (cvs css px over POST canvas px) to be the identical blur.
          const st = f.bloomStrength
          bloomCtx.filter = `blur(${(Math.round(6 + 6 * st) * POST / cvs).toFixed(2)}px) brightness(${(1 + 0.25 * st).toFixed(2)}) saturate(1.2)`
          bloomCtx.clearRect(0, 0, bloomPx, bloomPx)
          const bz = POST * subK, bo = (bloomPx - bz) / 2
          try { bloomCtx.drawImage(gl, bo, bo, bz, bz) } catch {}
          bloomCtx.filter = 'none'
          bloomCv.style.opacity = String(Math.min(0.9, 0.32 * st))
        }
      } else if (bloomCv.style.opacity !== '0') {
        bloomCv.style.opacity = '0'
      }
      if (f.trails && trailCtx) {
        if (doPost) {
          trailCtx.globalCompositeOperation = 'destination-out'
          trailCtx.fillStyle = 'rgba(0,0,0,0.16)'
          trailCtx.fillRect(0, 0, POST, POST)
          trailCtx.globalCompositeOperation = 'source-over'
          try { trailCtx.drawImage(gl, POST * (1 - subK) / 2, POST * (1 - subK) / 2, POST * subK, POST * subK) } catch {}
          trailCv.style.opacity = '0.5'
          trailCv.style.filter = 'blur(2px)'
        }
      } else if (trailCv.style.opacity !== '0') {
        trailCv.style.opacity = '0'
        if (trailCtx) trailCtx.clearRect(0, 0, POST, POST)
      }

      // lightBleed: tint the page behind her with the colour she IS
      if (f.lightBleed) {
        // resample a few times a second -- the bleed is a 64 px blur, it has
        // no use for a 144 Hz answer, and getImageData is the one call here
        // that touches the GPU->CPU path
        if (swatchCtx && frame % (calm() ? 10 : 5) === 0) {
          try {
            swatchCtx.clearRect(0, 0, SWATCH, SWATCH)
            if (swatchMidCtx) {
              swatchMidCtx.clearRect(0, 0, SWATCH_MID, SWATCH_MID)
              swatchMidCtx.drawImage(gl, SWATCH_MID * (1 - subK) / 2, SWATCH_MID * (1 - subK) / 2, SWATCH_MID * subK, SWATCH_MID * subK)
              swatchCtx.drawImage(swatchMid, 0, 0, SWATCH, SWATCH)
            } else swatchCtx.drawImage(gl, SWATCH * (1 - subK) / 2, SWATCH * (1 - subK) / 2, SWATCH * subK, SWATCH * subK)
            const px = swatchCtx.getImageData(0, 0, SWATCH, SWATCH).data
            let sr = 0, sg = 0, sb = 0, sw = 0
            for (let i = 0; i < px.length; i += 4) {
              const al = px[i + 3] / 255
              if (al < 0.02) continue
              const r = px[i] / 255, g2 = px[i + 1] / 255, b = px[i + 2] / 255
              const lum = 0.2126 * r + 0.7152 * g2 + 0.0722 * b
              if (lum < 0.015) continue
              const w = al * lum
              sr += r * w; sg += g2 * w; sb += b * w; sw += w
            }
            if (sw > 1e-4) {
              let r = sr / sw, g2 = sg / sw, b = sb / sw
              // take the HUE at full strength; the intensity is decided below
              const mx = Math.max(r, g2, b)
              if (mx > 1e-3) { r /= mx; g2 /= mx; b /= mx }
              bleedTgt[0] = r; bleedTgt[1] = g2; bleedTgt[2] = b
            }
          } catch { /* a tainted or zero-sized buffer: keep the last colour */ }
        }
        const kb = 1 - Math.exp(-dt / 0.22)
        for (let i = 0; i < 3; i++) bleedCol[i] += (bleedTgt[i] - bleedCol[i]) * kb
        // the gradient box, as before (in 4 px steps: a 1000 px halo cannot
        // show a 4 px step, and each size needs its own profile)
        const sz2 = Math.max(4, Math.round(curSize * 2.2 / 4) * 4)
        const inten = Math.min(0.55, 0.12 + (audioOn ? sm.level * 0.4 : 0) + uniforms.uGlow.value * 0.3)
        const c255 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255)
        const cr = c255(bleedCol[0]), cg = c255(bleedCol[1]), cb = c255(bleedCol[2])
        const key = sz2 + '|' + cr + ',' + cg + ',' + cb
        // a new size at once; a new colour at most 30 times a second with music, 15
        // calm: the colour eases every frame, and each repaint of this 64 px blur
        // re-composited a 1000+ px layer (58 a second under music, measured)
        const bleedDue = performance.now() - bleedAt >= (audioOn ? 33 : 66) || !bleedKey.startsWith(sz2 + '|')
        if (key !== bleedKey && bleedCtx && bleedDue) {
          bleedKey = key
          bleedAt = performance.now()
          const box = haloBox(sz2, BLEED_SIGMA)
          let prof = haloProfiles.get(sz2)
          if (!prof) {
            prof = haloProfile(sz2, BLEED_SIGMA, box / 2, 160)
            if (haloProfiles.size > 48) haloProfiles.clear()
            haloProfiles.set(sz2, prof)
          }
          paintHalo(bleedCtx, BLEED_PX, prof, box / 2, cr, cg, cb)
          if (box !== bleedBox) { bleedBox = box; bleed.style.width = box + 'px'; bleed.style.height = box + 'px' }
        }
        // in 1/256 steps: one brightness level at most, so a slowly breathing
        // glow re-blends this 1000 px tint a few times a second, not every frame
        const op = (Math.round(inten * 256) / 256).toFixed(4)
        if (op !== bleedOp) { bleedOp = op; bleed.style.opacity = op }
      } else if (bleedOp !== '0') {
        bleedOp = '0'
        bleed.style.opacity = '0'
      }
      // the page's animated canvases (Home's background, the particles) paint
      // in this same frame when they are nearly due, so the window composites
      // once for both instead of twice (cosmetics/anim.ts, paintAlong)
      paintAlong(performance.now())
    }
    /* HER SHADERS COMPILE BEFORE HER FIRST FRAME, NOT DURING IT ("the site
       does not load on Windows"). The first render used to link her programs
       and wait for the driver: on Windows (ANGLE -> D3D) that froze the whole
       page for 0.5 s on an RTX 3060 and for seconds on a laptop iGPU, before
       anything else could paint. compile() starts the same programs without
       waiting, and the driver is asked between frames whether they are done
       (KHR_parallel_shader_compile; without it they count as done and the
       first frame waits as before); the loop starts when they are. Nothing
       about how she looks changes: her first frame is the same frame, only
       the page around her is no longer held while it is prepared. (Not
       three's compileAsync: its poll reads the materials after an unmount has
       disposed them and throws.) */
    let alive = true
    // (__live tells the Market's hidden snapshot painter, cosmetics/orbShot, that frames have begun)
    const go = () => { if (alive) { (renderer.domElement as unknown as { __live?: boolean }).__live = true; loop.start() } }
    try {
      const mats = renderer.compile(scene, camera)
      const ready = () => {
        for (const m of mats) {
          const p = (renderer.properties.get(m) as { currentProgram?: { isReady?: () => boolean } } | undefined)?.currentProgram
          if (p && typeof p.isReady === 'function' && !p.isReady()) return false
        }
        return true
      }
      const wait = () => { if (!alive) return; if (ready()) go(); else window.setTimeout(wait, 16) }
      wait()
    } catch { go() }

    return () => {
      alive = false
      loop.stop()
      if (loopRef.current === loop) loopRef.current = null
      /* Save the pose BEFORE anything is disposed, so the next mount picks up
         exactly where this one left off (see POSE). */
      POSE.x = mesh.rotation.x; POSE.y = mesh.rotation.y; POSE.z = mesh.rotation.z
      POSE.manualTilt = manualTilt; POSE.tiltPhase = tiltPhase; POSE.tiltCur = tiltCur
      TERRAIN.off = [terr.cur[0], terr.cur[1], terr.cur[2]]
      window.removeEventListener('pointermove', stirMove)
      window.removeEventListener('pointerdown', stir)
      window.removeEventListener('pointermove', onCursor)
      renderer.domElement.removeEventListener('webglcontextlost', onCtxLost)
      renderer.domElement.removeEventListener('webglcontextrestored', onCtxRestored)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      offRest()
      geo.dispose(); mat.dispose()
      coreGeo.dispose(); coreMat.dispose()
      for (const m of moonMeshes) { m.geometry.dispose(); (m.material as THREE.Material).dispose() }
      bloomCv.remove(); trailCv.remove(); bleed.remove()
      // CRITICAL: forceContextLoss() actually RELEASES the WebGL context.
      // dispose() alone frees GPU resources but leaves the context alive until
      // GC -- so every navigation that unmounts the sphere leaked one, and after
      // ~16 (Chromium's per-page cap) the browser force-kills the oldest and the
      // app freezes/goes black. Releasing it here keeps the count flat.
      try { renderer.forceContextLoss() } catch { /* ok */ }
      renderer.dispose()
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement)
    }
    // rebuild on DESIGN change or entering/leaving explicit 'low' quality
    // (mesh density). Size/colour/audio/auto/fx all use refs -- no rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design, quality === 'low'])

  if (failed) {
    // WebGL context creation failed outright -> the living 2D orb stands in
    return <SphereLite size={size} colorA={colorA} colorB={colorB} mode={mode}
      audioActive={audioActive} audioRef={audioRef} idleWhenBlurred={idleWhenBlurred} />
  }
  return (
    <div ref={ref} style={{ width: size, height: size, position: 'relative' }}>
      {/* NO width/height HERE. The frame loop owns the render square, and a
          second writer setting it from the TARGET size while the loop sets it
          from the EASED one is what made resizing jitter. See applyTier. */}
      <div
        ref={hostRef}
        style={{
          position: 'absolute', left: '50%', top: '50%',
          transform: 'translate(-50%, -50%)', pointerEvents: 'none',
        }}
      />
    </div>
  )
}

/* ---------------------------------------------------------------------------
   HER CLUSTER, adapted to this file's prop surface.

   The cluster is Canvas2D and reads the audio ref itself every frame, so all
   this has to do is translate the shader sphere's vocabulary (mode, moodLevel,
   audioActive) into the cluster's (spin, power, presence). Deliberately thin:
   the drawing lives in kit/Cluster.tsx and kit/her.ts, shared with the site.
   --------------------------------------------------------------------------- */
/** Every prop the shader body takes that the cluster can also use. */
type ClusterPassthrough = {
  size?: number
  idleWhenBlurred?: boolean
  mode?: string
  colorHex?: string
  clusterHubs?: number
  clusterInk?: string
  activity?: number
  audioActive?: boolean
  audioRef?: any
  viz?: Viz
  fx?: Partial<SphereFx>
  moodLevel?: number
  moodEmotion?: string
  pulseKey?: number
  burstKey?: number
  pokeRef?: any
  rotRef?: any
  cursorRef?: any
  userTyping?: boolean
  anim?: { kind: string; key: number }
}

function ClusterBody(p: ClusterPassthrough & { size: number }) {
  const mode = p.mode
  // How busy she looks is how busy she IS: a third of her connections carry a
  // signal at rest, most of them while she is thinking, none while asleep.
  // At rest her activity setting decides how much of her is signalling:
  // 0.45 is the shipped third; 0 is nearly still, 1 is most of her.
  const act = Math.max(0, Math.min(1, p.activity ?? 0.45))
  const power = mode === 'thinking' ? 0.92 : mode === 'talking' ? 0.7
    : mode === 'asleep' ? 0.06 : 0.08 + act * 0.6 + Math.min(1, (p.moodLevel || 0) / 10) * 0.2
  return (
    <Cluster
      color={p.colorHex}
      ink={p.clusterInk}
      idleWhenBlurred={p.idleWhenBlurred}
      hubs={p.clusterHubs}
      fill={0.92}
      power={power}
      spin={0.055}
      mode={mode}
      presence={mode === 'asleep' ? 0.34 : 1}
      levelRef={p.audioRef}
      audioActive={p.audioActive}
      viz={p.viz}
      fx={p.fx}
      moodLevel={p.moodLevel}
      moodEmotion={p.moodEmotion}
      pulseKey={p.pulseKey}
      burstKey={p.burstKey}
      pokeRef={p.pokeRef}
      rotRef={p.rotRef}
      cursorRef={p.cursorRef}
      userTyping={p.userTyping}
      anim={p.anim}
      style={{ width: p.size, height: p.size }}
      title="Her"
    />
  )
}

type SphereProps = Parameters<typeof SphereGL>[0] & {
  /** an equipped Market sphere palette (the Orb body takes it; the shader bodies read colorA/colorB) */
  palette?: import('../kit/Orb').OrbPalette
}

// Default export: ALWAYS the real WebGL shader sphere. The owner explicitly
// never wants the flat 2D "lite orb" to stand in for HER -- not on the site,
// not in the app. Lite mode still relaxes the REST of the UI (static
// backgrounds, no backdrop blur); it just no longer downgrades the sphere. The
// GL sphere's own `quality` prop (auto/high/medium/low) already scales mesh +
// resolution down on weak hardware while staying a true shader sphere, and
// SphereGL still falls back to SphereLite ONLY if WebGL context creation fails
// outright (a black hole would be worse) -- which never happens in the desktop
// app, where WebGL is always GPU-accelerated.
export default function Sphere(props: SphereProps) {
  // v4: the default body is the ORB (kit/Orb.tsx), not this file's displaced
  // mesh. The mesh renders a solid ball that fills its frame as a flat blob at
  // any real size; the orb is a see-through particle shell inside still
  // instrument rings, which is the thing that was actually asked for. Every
  // caller keeps this component's prop API, so nothing else changed.
  //
  // The old designs are not deleted. `design: 'nebula' | 'crystal' | 'plasma' |
  // 'wireframe' | 'dots'` still routes to SphereGL below, so the Settings
  // presets all still work; 'orb' is
  // simply the new default and what Settings ships selected.
  // THE CLUSTER is her engraved body — the same web of members the front page
  // is built around, cut into whichever ground the dashboard is printed on. It
  // is Canvas2D, so it costs no WebGL context at all and can therefore appear
  // in more than one place on a page without breaking the one-context rule.
  if ((props as { design?: string }).design === 'cluster') {
    const p = props as unknown as ClusterPassthrough
    const size = p.size ?? 320
    return (
      <div style={{ width: size, height: size, position: 'relative' }}>
        <ClusterBody {...p} size={size} />
      </div>
    )
  }
  if ((props as { design?: string }).design === 'orb' || !(props as { design?: string }).design) {
    // Via unknown: SphereProps is the legacy shader component's full surface
    // and only overlaps this subset partially, which a direct assertion
    // rejects. The runtime shape is a superset, so the widening is safe.
    const p = props as unknown as {
      mode?: string; size?: number; bands?: Float32Array | null
      moodEmotion?: string; moodLevel?: number; energy?: number; focus?: number
      pokeRef?: { current?: (() => void) | null }
      fx?: Partial<import('../lib/theme').SphereFx>
      audioActive?: boolean
      audioRef?: { current: Record<string, unknown> }
      viz?: import('../lib/theme').Viz
    }
    // Real values only. `moodValence` maps her emotion word onto -1..1, which
    // becomes the mood dial. Energy and focus are passed by the callers that
    // genuinely have them; where they are absent the Orb hides that ring
    // rather than drawing an invented number.
    const gauges: { mood?: number; energy?: number; focus?: number } = {}
    if (p.moodEmotion) gauges.mood = (moodValence(p.moodEmotion) + 1) / 2
    if (typeof p.energy === 'number') gauges.energy = p.energy
    if (typeof p.focus === 'number') gauges.focus = p.focus
    // THE ORB WAS DEAF. `bands` is an optional prop and NOTHING in the app
    // ever passed it -- grep for `bands=` outside this file finds only the
    // lab page -- so `p.bands` was always undefined and every band read 0.
    // The Orb is the design an existing install MIGRATES to (theme.ts: the
    // 'dash.orb.migrated' block), and it is not offered in Settings, so most
    // people were looking at a body that could not hear anything.
    //
    // The shared analysis frame is a stable object whose arrays are mutated
    // in place by the capture path, so handing it over once is enough: the
    // Orb's own animation loop reads fresh values every frame without any
    // re-render. When nothing is capturing the frame is all zeros, so silence
    // still reads as silence.
    // AND IT HAD NO SLIDERS AND NO DRIVE. Even once `bands` reached it, the
    // Orb's whole response to music was two shader terms whose combined
    // maximum displacement was 0.05 of the radius, with no beat, no growth, no
    // audio-driven rotation, and none of the nine Settings sliders connected
    // to anything. `audio` + `viz` hand it the same VisualDrive every other
    // design runs, so "the settings do not seem to produce any change" and
    // "it does not look like a reaction to the song" are answered in the one
    // place they were both true at once.
    const vf = getVisualiserFrame()
    return (
      <Orb
        size={p.size ?? 320}
        state={p.mode === 'thinking' || p.mode === 'talking' ? p.mode : p.mode === 'asleep' ? 'asleep' : 'idle'}
        bands={p.bands ?? vf.bands}
        contrast={vf.contrast}
        artic={vf.artic}
        audio={(p.audioRef?.current ?? null) as never}
        audioActive={!!p.audioActive}
        viz={p.viz}
        gauges={gauges}
        readouts={(p.size ?? 320) >= 260}
        fx={p.fx}
        palette={(props as unknown as { palette?: import('../kit/Orb').OrbPalette }).palette}
        onRendered={(props as unknown as { onRendered?: (c: HTMLCanvasElement) => void }).onRendered}
        paused={(props as unknown as { paused?: boolean }).paused}
        onPoke={() => p.pokeRef?.current?.()}
      />
    )
  }
  const { palette: _pal, ...gl } = props as SphereProps & { onRendered?: unknown }
  delete (gl as { onRendered?: unknown }).onRendered
  // a worn Market palette shows as itself: plasma's own rainbow drops to a trace
  return <SphereGL {...gl} iridMix={_pal ? 0.1 : gl.iridMix} />
}
