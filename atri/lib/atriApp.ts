// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/*
 * HACKATHON STAND-IN for Atri's lib/atriApp.ts (the desktop app's bridge).
 * The visualiser asks it one thing: is this page running inside Atri's desktop
 * app? Same answer as Atri's own isApp() (the app puts window.__ATRI_APP__ on
 * the page); in a browser it is always no. (sync-from-atri.mjs: adapted file.)
 */
export function isApp(): boolean {
  try { return !!(window as unknown as { __ATRI_APP__?: unknown }).__ATRI_APP__ } catch { return false }
}
