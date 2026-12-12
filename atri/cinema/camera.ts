// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE CAMERA. One perspective camera that every layer of a film looks
 * through: the sky (its horizon and sun move with the camera's angles), the
 * birds (projected point by point), the light at her core, and HER, whose DOM
 * box is moved and scaled to where and how big the camera says she is. Her
 * sphere is never redrawn by the film; it is filmed.
 *
 * World units: her radius is 1 and she stands at the origin. x right, y up,
 * z towards the camera at yaw 0. Screen: CSS px, y down.
 *
 * THE LENS SHIFT. A film composes her in the middle of the frame; Home has
 * her wherever the layout put her (the middle of the column the composer
 * leaves, off-centre past the side rail). The principal point (where the
 * optical axis meets the screen) is part of the camera, so the last shot can
 * slide it from the frame's centre to her own place on Home while the
 * camera holds her: the handover to the app is a camera move, not a jump.
 */

export type V3 = [number, number, number]

export interface Shot {
  /** what the camera looks at (world) */
  target: V3
  /** distance from the target, yaw (radians, about y), pitch (radians, up is +) */
  dist: number
  yaw: number
  pitch: number
  /** roll (radians) */
  roll: number
  /** vertical field of view, degrees */
  fov: number
  /** principal point, CSS px */
  pp: [number, number]
}

export interface Projected { x: number; y: number; z: number; k: number }

export class Camera {
  W = 1; H = 1
  pos: V3 = [0, 0, 10]
  /** right, up, forward */
  r: V3 = [1, 0, 0]; u: V3 = [0, 1, 0]; f: V3 = [0, 0, -1]
  F = 1
  pp: [number, number] = [0, 0]
  shot: Shot = { target: [0, 0, 0], dist: 10, yaw: 0, pitch: 0, roll: 0, fov: 40, pp: [0, 0] }

  size(W: number, H: number) { this.W = Math.max(1, W); this.H = Math.max(1, H) }

  set(s: Shot) {
    this.shot = s
    const cp = Math.cos(s.pitch), sp = Math.sin(s.pitch)
    const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw)
    const t = s.target
    this.pos = [t[0] + s.dist * sy * cp, t[1] + s.dist * sp, t[2] + s.dist * cy * cp]
    // forward
    let fx = t[0] - this.pos[0], fy = t[1] - this.pos[1], fz = t[2] - this.pos[2]
    const fl = Math.hypot(fx, fy, fz) || 1
    fx /= fl; fy /= fl; fz /= fl
    // right = forward x world up
    let rx = -fz, ry = 0, rz = fx
    const rl = Math.hypot(rx, ry, rz) || 1
    rx /= rl; ry /= rl; rz /= rl
    // up = right x forward
    let ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx
    // roll about forward
    if (s.roll) {
      const c = Math.cos(s.roll), si = Math.sin(s.roll)
      const nrx = rx * c + ux * si, nry = ry * c + uy * si, nrz = rz * c + uz * si
      const nux = ux * c - rx * si, nuy = uy * c - ry * si, nuz = uz * c - rz * si
      rx = nrx; ry = nry; rz = nrz; ux = nux; uy = nuy; uz = nuz
    }
    this.r = [rx, ry, rz]; this.u = [ux, uy, uz]; this.f = [fx, fy, fz]
    this.F = (this.H / 2) / Math.tan((s.fov * Math.PI) / 360)
    this.pp = s.pp
  }

  /** a world point on the screen; null behind the camera (or nearer than `near`) */
  project(x: number, y: number, z: number, near = 0.05): Projected | null {
    const vx = x - this.pos[0], vy = y - this.pos[1], vz = z - this.pos[2]
    const zv = vx * this.f[0] + vy * this.f[1] + vz * this.f[2]
    if (zv < near) return null
    const xv = vx * this.r[0] + vy * this.r[1] + vz * this.r[2]
    const yv = vx * this.u[0] + vy * this.u[1] + vz * this.u[2]
    const k = this.F / zv
    return { x: this.pp[0] + xv * k, y: this.pp[1] - yv * k, z: zv, k }
  }

  /** depth only (cheap: for sorting and the layer split) */
  depth(x: number, y: number, z: number): number {
    return (x - this.pos[0]) * this.f[0] + (y - this.pos[1]) * this.f[1] + (z - this.pos[2]) * this.f[2]
  }

  /** where the horizon crosses the screen's vertical through the principal point (CSS px), and the camera's
   *  heading and elevation (the sky shader needs these to put the sun and the horizon in the right place) */
  sky(): { horizonY: number; heading: number; elev: number; F: number } {
    const elev = Math.asin(Math.max(-1, Math.min(1, this.f[1])))
    // a direction on the horizon straight ahead projects to y = pp.y + F * tan(elev)
    const horizonY = this.pp[1] + this.F * Math.tan(elev)
    const heading = Math.atan2(this.f[0], -this.f[2])
    return { horizonY, heading, elev, F: this.F }
  }
}
