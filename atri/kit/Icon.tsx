// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * The icon set. Drawn here, not imported.
 *
 * The old build mixed three icon libraries (react-icons/tb, /ri, /hi) at
 * different stroke weights and optical sizes, sat raw text glyphs next to them
 * (a star rating made of the characters for filled and hollow stars, a
 * conviction meter made of repeated bullet characters), and put emoji inside
 * button labels. Three families and an emoji font in one row is the single
 * clearest tell that nobody drew anything.
 *
 * So these are drawn on one 24x24 grid, one 1.6 stroke, round caps and joins,
 * geometry chosen to read at 16px. They inherit currentColor and take the
 * stroke width down slightly at large sizes so weight stays optically even.
 *
 * Adding one: keep it inside a 20x20 safe area of the 24 grid, build it from
 * the same primitives (circles on integer or half-integer centres, lines on
 * the 2px lattice), and never mix a filled shape into an outline icon unless
 * the fill IS the meaning, as in the record dot.
 */
import type { ReactElement, SVGProps } from 'react'

export type IconName =
  | 'home' | 'mind' | 'vitals' | 'people' | 'world' | 'memory' | 'browse'
  | 'ops' | 'console' | 'files' | 'terminal' | 'plugins' | 'logs'
  | 'site' | 'config' | 'persona' | 'consciousness' | 'shield'
  | 'settings' | 'buddy' | 'profile' | 'download'
  | 'search' | 'close' | 'check' | 'chevron' | 'plus' | 'minus'
  | 'send' | 'attach' | 'bell' | 'clock' | 'refresh' | 'menu'
  | 'sun' | 'moon' | 'contrast' | 'play' | 'pause' | 'stop' | 'wave' | 'dot'
  | 'volume' | 'bookmark'
  | 'alert' | 'info' | 'spark' | 'link' | 'trash' | 'edit' | 'more'
  | 'block' | 'nudge' | 'bug' | 'music' | 'gamepad' | 'move' | 'target'
  | 'eye' | 'expand' | 'logout' | 'key' | 'sidebar' | 'code' | 'lock' | 'enter'
  | 'palette' | 'upload' | 'card' | 'heart' | 'heart-off' | 'mail'
  | 'chat' | 'reply' | 'forward' | 'smile' | 'pin' | 'bell-off' | 'crown'
  | 'copy' | 'camera' | 'video' | 'phone' | 'mic' | 'file' | 'image'
  | 'user-plus' | 'user-minus'
  | 'folder-open' | 'file-plus' | 'folder-plus' | 'folder-up' | 'collapse'
  | 'archive' | 'shield-off' | 'mail-check'
  | 'save' | 'eye-off' | 'ghost'
  | 'pin-off' | 'display' | 'arrow-up' | 'arrow-down' | 'cursor'
  | 'gift' | 'bag' | 'star' | 'trend' | 'filter' | 'trophy' | 'undo' | 'sword' | 'users' | 'globe'
  | 'planner' | 'study' | 'study-off' | 'book' | 'research' | 'week' | 'workshop' | 'orbit'
  | 'beaker' | 'route'

type Props = Omit<SVGProps<SVGSVGElement>, 'name'> & {
  name: IconName
  size?: number
  title?: string
}

/* Every path is authored against a 24x24 box. */
const P: Record<IconName, ReactElement> = {
  // --- her, and the places she lives ---------------------------------------
  home: <><path d="M4 11.2 12 4.6l8 6.6" /><path d="M6.4 9.8V19h11.2V9.8" /><path d="M10 19v-4.4h4V19" /></>,
  // a mind: a head profile with an orbit inside, not a lightbulb
  mind: <><path d="M15.5 20v-2.4a5.6 5.6 0 0 0 3.4-8.9A7 7 0 0 0 5.4 10c0 1.6.9 2.6 1.6 3.3.4.4.4 1 0 1.4l-.6.6a.7.7 0 0 0 .5 1.2H9v2.5" /><circle cx="12.4" cy="10.6" r="2.4" /></>,
  vitals: <><path d="M3.5 12.5h3.2l1.8-4.6 3 9.2 2.2-6 1.4 3h5.4" /></>,
  people: <><circle cx="9" cy="9.2" r="3.1" /><path d="M3.6 19.4a5.6 5.6 0 0 1 10.8 0" /><path d="M16.2 7.2a3 3 0 0 1 .3 5.8" /><path d="M17.4 14.6a5.5 5.5 0 0 1 3 4.8" /></>,
  world: <><circle cx="12" cy="12" r="8.2" /><path d="M3.9 12h16.2" /><path d="M12 3.8c2.2 2.3 3.3 5.1 3.3 8.2S14.2 18 12 20.2C9.8 18 8.7 15.2 8.7 12S9.8 6.1 12 3.8Z" /></>,
  memory: <><rect x="4.2" y="6.4" width="15.6" height="11.2" rx="2" /><path d="M8.1 6.4V4.4M12 6.4V4.4M15.9 6.4V4.4M8.1 19.6v-2M12 19.6v-2M15.9 19.6v-2" /><path d="M8.6 11h6.8M8.6 14h4.2" /></>,
  browse: <><circle cx="12" cy="12" r="8.2" /><path d="M4.4 9.4h15.2M4.4 14.6h15.2" /><path d="M12 3.8c-4.4 4.6-4.4 11.8 0 16.4 4.4-4.6 4.4-11.8 0-16.4Z" /></>,

  // --- the machine ---------------------------------------------------------
  ops: <><rect x="3.6" y="4.6" width="16.8" height="6" rx="1.6" /><rect x="3.6" y="13.4" width="16.8" height="6" rx="1.6" /><path d="M7 7.6h.01M7 16.4h.01" /><path d="M11 7.6h6M11 16.4h6" /></>,
  console: <><rect x="3.4" y="4.8" width="17.2" height="14.4" rx="2" /><path d="M7.2 10l2.6 2.4-2.6 2.4" /><path d="M12.6 15.2h4.4" /></>,
  files: <><path d="M4.4 6.6a1.6 1.6 0 0 1 1.6-1.6h3.3l1.9 2.4h6.8a1.6 1.6 0 0 1 1.6 1.6v8.4a1.6 1.6 0 0 1-1.6 1.6H6a1.6 1.6 0 0 1-1.6-1.6Z" /></>,
  terminal: <><rect x="3.4" y="4.8" width="17.2" height="14.4" rx="2" /><path d="M3.4 8.6h17.2" /><path d="M7 12.4l2.2 2-2.2 2" /><path d="M12 16.4h5" /></>,
  plugins: <><path d="M9 3.8v4.4M15 3.8v4.4" /><rect x="5.6" y="8.2" width="12.8" height="6.2" rx="2" /><path d="M12 14.4v3.2a2.6 2.6 0 0 0 2.6 2.6" /></>,
  logs: <><path d="M5 5.2h14M5 9.4h14M5 13.6h9M5 17.8h6" /></>,

  // --- control -------------------------------------------------------------
  site: <><rect x="3.4" y="5" width="17.2" height="14" rx="2" /><path d="M3.4 9.2h17.2" /><circle cx="6.6" cy="7.1" r=".7" fill="currentColor" stroke="none" /><circle cx="9" cy="7.1" r=".7" fill="currentColor" stroke="none" /></>,
  config: <><path d="M5 7.4h14M5 12h14M5 16.6h14" /><circle cx="9.4" cy="7.4" r="2" fill="var(--icon-bg,transparent)" /><circle cx="14.6" cy="16.6" r="2" fill="var(--icon-bg,transparent)" /></>,
  persona: <><circle cx="12" cy="8.6" r="3.4" /><path d="M5.6 19.6a6.4 6.4 0 0 1 12.8 0" /></>,
  consciousness: <><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="7.6" /><path d="M12 4.4v2M12 17.6v2M4.4 12h2M17.6 12h2" /></>,
  shield: <><path d="M12 3.8 5.4 6.4v5c0 4 2.8 7.4 6.6 8.8 3.8-1.4 6.6-4.8 6.6-8.8v-5Z" /><path d="m9.4 12 1.9 1.9 3.5-3.7" /></>,

  // --- you -----------------------------------------------------------------
  settings: <><circle cx="12" cy="12" r="2.8" /><path d="M19.2 14.4a1.5 1.5 0 0 0 .3 1.7l.1.1a1.8 1.8 0 1 1-2.6 2.6l-.1-.1a1.5 1.5 0 0 0-2.6 1.1v.3a1.8 1.8 0 1 1-3.6 0v-.2a1.5 1.5 0 0 0-2.7-1.1l-.1.1a1.8 1.8 0 1 1-2.6-2.6l.1-.1a1.5 1.5 0 0 0-1.1-2.6h-.3a1.8 1.8 0 1 1 0-3.6h.2a1.5 1.5 0 0 0 1.1-2.7l-.1-.1A1.8 1.8 0 1 1 7.7 4.5l.1.1a1.5 1.5 0 0 0 1.7.3h.1a1.5 1.5 0 0 0 .9-1.4v-.3a1.8 1.8 0 1 1 3.6 0v.2a1.5 1.5 0 0 0 2.6 1.1l.1-.1a1.8 1.8 0 1 1 2.6 2.6l-.1.1a1.5 1.5 0 0 0-.3 1.7v.1a1.5 1.5 0 0 0 1.4.9h.3a1.8 1.8 0 1 1 0 3.6h-.2a1.5 1.5 0 0 0-1.4.9Z" /></>,
  buddy: <><rect x="3.6" y="5.2" width="16.8" height="11.6" rx="2" /><path d="M8.4 20.2h7.2" /><path d="M12 16.8v3.4" /><circle cx="9.6" cy="10.4" r="1" fill="currentColor" stroke="none" /><circle cx="14.4" cy="10.4" r="1" fill="currentColor" stroke="none" /></>,
  profile: <><circle cx="12" cy="8.4" r="3.6" /><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" /></>,
  download: <><path d="M12 3.8v10.6" /><path d="m7.8 10.6 4.2 4 4.2-4" /><path d="M4.6 18.4v.6a1.4 1.4 0 0 0 1.4 1.4h12a1.4 1.4 0 0 0 1.4-1.4v-.6" /></>,

  // --- verbs ---------------------------------------------------------------
  search: <><circle cx="10.8" cy="10.8" r="6" /><path d="m15.4 15.4 4.2 4.2" /></>,
  close: <><path d="M6.2 6.2 17.8 17.8M17.8 6.2 6.2 17.8" /></>,
  check: <><path d="m5.4 12.6 4.2 4.2 9-9.6" /></>,
  chevron: <><path d="m9.2 5.6 6.4 6.4-6.4 6.4" /></>,
  plus: <><path d="M12 5.4v13.2M5.4 12h13.2" /></>,
  minus: <><path d="M5.4 12h13.2" /></>,
  send: <><path d="M20 4 3.8 10.6l6.6 2.6 2.6 6.6L20 4Z" /><path d="M10.4 13.2 20 4" /></>,
  attach: <><path d="M18.4 11.6 12 18a4 4 0 0 1-5.6-5.6l7-7a2.7 2.7 0 0 1 3.8 3.8l-7 7a1.3 1.3 0 0 1-1.9-1.9l6.2-6.2" /></>,
  bell: <><path d="M17.4 15.4V10a5.4 5.4 0 1 0-10.8 0v5.4L5 17.6h14Z" /><path d="M10.2 20.2a2 2 0 0 0 3.6 0" /></>,
  clock: <><circle cx="12" cy="12" r="8.2" /><path d="M12 7.4V12l3 1.8" /></>,
  refresh: <><path d="M19.2 12a7.2 7.2 0 1 1-2.3-5.3" /><path d="M19.4 4.6v4.2h-4.2" /></>,
  menu: <><path d="M4.6 7.4h14.8M4.6 12h14.8M4.6 16.6h14.8" /></>,

  // --- theme + media -------------------------------------------------------
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.5 1.5M16.9 16.9l1.5 1.5M18.4 5.6l-1.5 1.5M7.1 16.9l-1.5 1.5" /></>,
  moon: <><path d="M20 13.6A8.4 8.4 0 0 1 10.4 4a8.4 8.4 0 1 0 9.6 9.6Z" /></>,
  contrast: <><circle cx="12" cy="12" r="8.2" /><path d="M12 3.8a8.2 8.2 0 0 1 0 16.4Z" fill="currentColor" stroke="none" /></>,
  play: <><path d="M8.4 5.6 18 12l-9.6 6.4Z" /></>,
  pause: <><path d="M9.2 5.8v12.4M14.8 5.8v12.4" /></>,
  // transport stop: a square, radiused to the same 2px the buttons use
  stop: <><rect x="6.6" y="6.6" width="10.8" height="10.8" rx="2" /></>,
  // speaker cone plus two arcs; the arcs ARE the loudness, so both stay
  volume: <><path d="M12.4 5 7.6 9.2H4.4a1 1 0 0 0-1 1v3.6a1 1 0 0 0 1 1h3.2l4.8 4.2Z" /><path d="M15.6 9.6a3.4 3.4 0 0 1 0 4.8" /><path d="M18.2 7a7 7 0 0 1 0 10" /></>,
  bookmark: <><path d="M6.6 4.6h10.8v15l-5.4-3.8-5.4 3.8Z" /></>,
  // a page of ticked lines: tasks, reminders, habits
  planner: <><rect x="5" y="4.2" width="14" height="16" rx="2" /><path d="m8 9.2 1.3 1.3L11.8 8M8 14.6l1.3 1.3 2.5-2.5" /><path d="M13.8 9.4H16M13.8 14.8H16" /></>,
  wave: <><path d="M3.4 12h2.2M7.8 8.4v7.2M12 5.2v13.6M16.2 8.4v7.2M20.6 12h-2.2" /></>,
  dot: <><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" /></>,

  // --- state ---------------------------------------------------------------
  alert: <><path d="M12 4.6 2.8 19.4h18.4Z" /><path d="M12 10v3.6M12 16.6h.01" /></>,
  info: <><circle cx="12" cy="12" r="8.2" /><path d="M12 11.2v5M12 8h.01" /></>,
  spark: <><path d="M12 3.6l1.9 5.1 5.1 1.9-5.1 1.9L12 17.6l-1.9-5.1L5 10.6l5.1-1.9Z" /><path d="M18.4 15.6l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z" /></>,
  link: <><path d="M10.2 13.8a3.6 3.6 0 0 0 5.4.4l2.4-2.4a3.6 3.6 0 0 0-5.1-5.1l-1.4 1.3" /><path d="M13.8 10.2a3.6 3.6 0 0 0-5.4-.4L6 12.2a3.6 3.6 0 0 0 5.1 5.1l1.3-1.3" /></>,
  trash: <><path d="M4.8 6.8h14.4" /><path d="M9.2 6.8V5.2a1.2 1.2 0 0 1 1.2-1.2h3.2a1.2 1.2 0 0 1 1.2 1.2v1.6" /><path d="M6.6 6.8 7.4 19a1.4 1.4 0 0 0 1.4 1.2h6.4a1.4 1.4 0 0 0 1.4-1.2l.8-12.2" /><path d="M10.4 10.4v6M13.6 10.4v6" /></>,
  edit: <><path d="M15.6 4.6a2 2 0 0 1 2.8 2.8L8.6 17.2l-3.8 1 1-3.8Z" /><path d="M13.8 6.4l3.8 3.8" /></>,
  more: <><circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none" /></>,

  // --- added for the shell (rail, top bar, palette, orbit ring) ------------
  block: <><circle cx="12" cy="12" r="8.2" /><path d="m6.2 6.2 11.6 11.6" /></>,
  // a nudge is a tap, not a hand: one contact point and two ripples
  nudge: <><circle cx="9.4" cy="12" r="3.2" /><path d="M14.4 8.2a5.4 5.4 0 0 1 0 7.6" /><path d="M17.4 5.2a9.6 9.6 0 0 1 0 13.6" /></>,
  bug: <><rect x="8.2" y="7.8" width="7.6" height="10.4" rx="3.8" /><path d="M8.2 11.4H4.8M15.8 11.4h3.4M8.2 15h-3M15.8 15h3" /><path d="M9.6 5.6 11 7.8M14.4 5.6 13 7.8" /></>,
  music: <><circle cx="7.2" cy="16.8" r="2.4" /><circle cx="17.2" cy="14.8" r="2.4" /><path d="M9.6 16.8V7.2l10-2v9.6" /><path d="m9.6 10.4 10-2" /></>,
  gamepad: <><path d="M8.8 8.4h6.4a5.2 5.2 0 0 1 5.1 6.2l-.5 2.4a2.3 2.3 0 0 1-4 1.1L14.2 16H9.8l-1.6 2.1a2.3 2.3 0 0 1-4-1.1l-.5-2.4a5.2 5.2 0 0 1 5.1-6.2Z" /><path d="M7.6 11.4v2.4M6.4 12.6h2.4" /><circle cx="15.6" cy="12" r=".9" fill="currentColor" stroke="none" /><circle cx="17.6" cy="13.8" r=".9" fill="currentColor" stroke="none" /></>,
  move: <><path d="M12 3.8v16.4M3.8 12h16.4" /><path d="m9.2 6.6 2.8-2.8 2.8 2.8M9.2 17.4l2.8 2.8 2.8-2.8M6.6 9.2 3.8 12l2.8 2.8M17.4 9.2 20.2 12l-2.8 2.8" /></>,
  target: <><circle cx="12" cy="12" r="6.6" /><circle cx="12" cy="12" r="2" /><path d="M12 2.6V6M12 18v3.4M2.6 12H6M18 12h3.4" /></>,
  eye: <><path d="M2.8 12S6.4 5.8 12 5.8 21.2 12 21.2 12 17.6 18.2 12 18.2 2.8 12 2.8 12Z" /><circle cx="12" cy="12" r="2.8" /></>,
  expand: <><path d="M9.4 4.4H4.4v5M14.6 4.4h5v5M19.6 14.6v5h-5M4.4 14.6v5h5" /></>,
  logout: <><path d="M9.4 20.2H6a1.8 1.8 0 0 1-1.8-1.8V5.6A1.8 1.8 0 0 1 6 3.8h3.4" /><path d="m15 15.6 4.2-3.6-4.2-3.6" /><path d="M19.2 12H9.4" /></>,
  key: <><circle cx="8.2" cy="15.8" r="3.6" /><path d="m10.8 13.2 8.4-8.4" /><path d="m16.4 7.6 2 2M14 10l2 2" /></>,
  sidebar: <><rect x="3.4" y="4.8" width="17.2" height="14.4" rx="2" /><path d="M14.6 4.8v14.4" /></>,
  code: <><path d="M9.4 4.6c-2 0-2.6 1-2.6 2.6v2.2c0 1.4-.7 2.2-2 2.6 1.3.4 2 1.2 2 2.6v2.2c0 1.6.6 2.6 2.6 2.6" /><path d="M14.6 4.6c2 0 2.6 1 2.6 2.6v2.2c0 1.4.7 2.2 2 2.6-1.3.4-2 1.2-2 2.6v2.2c0 1.6-.6 2.6-2.6 2.6" /></>,
  lock: <><rect x="4.8" y="10.4" width="14.4" height="9.2" rx="2" /><path d="M8.4 10.4V7.8a3.6 3.6 0 0 1 7.2 0v2.6" /></>,
  enter: <><path d="M19.4 5.2v5.6a3 3 0 0 1-3 3H5.2" /><path d="m9.4 9.8-4.2 4 4.2 4" /></>,

  // --- added for People (conversations, calls, attachments) ----------------
  chat: <><path d="M20.4 11.6c0 4.2-3.8 7.6-8.4 7.6a9.7 9.7 0 0 1-2.6-.4l-4.8 1.6 1.5-3.9a7.2 7.2 0 0 1-2.5-5.3C3.6 7.4 7.4 4 12 4s8.4 3.4 8.4 7.6Z" /></>,
  reply: <><path d="m9.6 6.4-5.2 4.8 5.2 4.8" /><path d="M4.4 11.2h8.4a6.4 6.4 0 0 1 6.4 6.4v1" /></>,
  forward: <><path d="m14.4 6.4 5.2 4.8-5.2 4.8" /><path d="M19.6 11.2h-8.4a6.4 6.4 0 0 0-6.4 6.4v1" /></>,
  smile: <><circle cx="12" cy="12" r="8.2" /><path d="M8.4 14.2a4.4 4.4 0 0 0 7.2 0" /><path d="M9.4 9.6h.01M14.6 9.6h.01" /></>,
  // a pushpin: head bar, tapered body, needle
  pin: <><path d="M8.8 4.4h6.4" /><path d="M10 4.4l-.6 5.2-2.6 2.4v1.4h10.4v-1.4l-2.6-2.4-.6-5.2" /><path d="M12 13.4v6.2" /></>,
  'bell-off': <><path d="M17.4 15.4V10a5.4 5.4 0 0 0-7.7-4.9" /><path d="M6.7 8.6A5.4 5.4 0 0 0 6.6 10v5.4L5 17.6h11.4" /><path d="M10.2 20.2a2 2 0 0 0 3.6 0" /><path d="m4.4 4.4 15.2 15.2" /></>,
  crown: <><path d="M4.6 18.4h14.8" /><path d="m4.6 15.4-1-8.2 5.1 3.6L12 5.2l3.3 5.6 5.1-3.6-1 8.2Z" /></>,
  copy: <><rect x="8.6" y="8.6" width="10.8" height="10.8" rx="2" /><path d="M15.4 8.6V6.6a2 2 0 0 0-2-2H6.6a2 2 0 0 0-2 2v6.8a2 2 0 0 0 2 2h2" /></>,
  camera: <><path d="M4.8 8.4h2.8l1.4-2.2h6l1.4 2.2h2.8a1.6 1.6 0 0 1 1.6 1.6v7.4a1.6 1.6 0 0 1-1.6 1.6H4.8a1.6 1.6 0 0 1-1.6-1.6V10a1.6 1.6 0 0 1 1.6-1.6Z" /><circle cx="12" cy="13.4" r="3.2" /></>,
  video: <><rect x="3.4" y="6.6" width="12.4" height="10.8" rx="2" /><path d="m16.2 13 4.4 2.8V8.2L16.2 11Z" /></>,
  phone: <><path d="M20.4 16.5v2.4a1.7 1.7 0 0 1-1.9 1.7 16.6 16.6 0 0 1-7.2-2.6 16.3 16.3 0 0 1-5-5 16.6 16.6 0 0 1-2.6-7.3 1.7 1.7 0 0 1 1.7-1.9h2.4a1.7 1.7 0 0 1 1.7 1.5c.1.8.3 1.6.6 2.4a1.7 1.7 0 0 1-.4 1.8l-1 1a13.4 13.4 0 0 0 5 5l1-1a1.7 1.7 0 0 1 1.8-.4c.8.3 1.6.5 2.4.6a1.7 1.7 0 0 1 1.5 1.8Z" /></>,
  mic: <><rect x="9.2" y="3.6" width="5.6" height="10.4" rx="2.8" /><path d="M6 11.6a6 6 0 0 0 12 0" /><path d="M12 17.6v2.8" /></>,
  file: <><path d="M13.6 4.2H7.6a1.8 1.8 0 0 0-1.8 1.8v12a1.8 1.8 0 0 0 1.8 1.8h8.8a1.8 1.8 0 0 0 1.8-1.8V8.6Z" /><path d="M13.6 4.2v4.4h4.6" /></>,
  image: <><rect x="3.6" y="5" width="16.8" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m4.4 16.8 4.4-4.2 3.4 3 3-2.6 4.4 4" /></>,
  'user-plus': <><circle cx="9.4" cy="8.6" r="3.4" /><path d="M3.6 19.6a5.8 5.8 0 0 1 11.6 0" /><path d="M18.4 8.4v5.2M15.8 11h5.2" /></>,
  'user-minus': <><circle cx="9.4" cy="8.6" r="3.4" /><path d="M3.6 19.6a5.8 5.8 0 0 1 11.6 0" /><path d="M15.8 11h5.2" /></>,

  // --- added for Settings and the account pane -----------------------------
  // a painter's palette: the thumb notch is the cut in the lower right, and the
  // four wells are the only filled shapes, because the wells ARE the meaning
  palette: <><path d="M12 3.8a8.2 8.2 0 0 0 0 16.4c1.1 0 2-.8 2-1.8 0-.5-.2-.9-.5-1.2a1.7 1.7 0 0 1 1.3-2.8h1.5a4.5 4.5 0 0 0 4-6.7A8.2 8.2 0 0 0 12 3.8Z" /><circle cx="7.9" cy="10.6" r="1" fill="currentColor" stroke="none" /><circle cx="11.9" cy="8.1" r="1" fill="currentColor" stroke="none" /><circle cx="15.8" cy="10.6" r="1" fill="currentColor" stroke="none" /><circle cx="7.4" cy="14.8" r="1" fill="currentColor" stroke="none" /></>,
  // the mirror of download: same tray, same chevron, the arrow reversed
  upload: <><path d="M12 15.4V4.8" /><path d="m7.8 9 4.2-4.2 4.2 4.2" /><path d="M4.6 18.4v.6a1.4 1.4 0 0 0 1.4 1.4h12a1.4 1.4 0 0 0 1.4-1.4v-.6" /></>,
  card: <><rect x="3.4" y="5.4" width="17.2" height="13.2" rx="2" /><path d="M3.4 9.8h17.2" /><path d="M6.8 14.6h3.6" /></>,
  heart: <><path d="M12 19.8 4.9 12.9a4.4 4.4 0 1 1 7.1-5.1 4.4 4.4 0 1 1 7.1 5.1Z" /></>,
  'heart-off': <><path d="M12 19.8 4.9 12.9a4.4 4.4 0 1 1 7.1-5.1 4.4 4.4 0 1 1 7.1 5.1Z" /><path d="m4 4 16 16" /></>,
  mail: <><rect x="3.4" y="5.4" width="17.2" height="13.2" rx="2" /><path d="m3.9 7.7 8.1 5.5 8.1-5.5" /></>,

  // --- added for Config, Blocked sites, Changelog and the buddy tab --------
  // a floppy: the corner is cut where the write-protect notch is, the shutter
  // sits top and the label bottom, both on the 2px lattice
  save: <><path d="M6 4.4h9l4.6 4.6V18a1.6 1.6 0 0 1-1.6 1.6H6A1.6 1.6 0 0 1 4.4 18V6A1.6 1.6 0 0 1 6 4.4Z" /><path d="M8.4 4.4v4.2h6.2V4.4" /><path d="M7.6 19.6v-5.2h8.8v5.2" /></>,
  // the mirror of eye, slashed the same way bell-off is: the lid opens from
  // the other side so the two icons are never mistaken at 14px
  'eye-off': <><path d="M9.6 5.9A9 9 0 0 1 12 5.6c5.6 0 9.2 6.2 9.2 6.2a17.6 17.6 0 0 1-3 3.9" /><path d="M6.6 7.3A17.4 17.4 0 0 0 2.8 11.8s3.6 6.2 9.2 6.2a9 9 0 0 0 3.6-.8" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /><path d="m4.4 4.4 15.2 15.2" /></>,
  // a sprite pet: dome, scalloped hem, and the two eyes are filled because
  // the eyes ARE the meaning (same exception the buddy icon takes)
  ghost: <><path d="M5.4 19.8v-9.6a6.6 6.6 0 0 1 13.2 0v9.6l-2.2-1.8-2.2 1.8-2.2-1.8-2.2 1.8Z" /><circle cx="9.8" cy="10.6" r="1" fill="currentColor" stroke="none" /><circle cx="14.2" cy="10.6" r="1" fill="currentColor" stroke="none" /></>,

  // --- added for Files, Terminal and the site admin ------------------------
  // the open folder is the SAME back plate as `files`, with the front wall
  // tipped forward, so a tree row swapping between the two never jumps
  'folder-open': <><path d="M4.4 18.4V6.6a1.6 1.6 0 0 1 1.6-1.6h3.3l1.9 2.4h6.8a1.6 1.6 0 0 1 1.6 1.6v1.6" /><path d="M4.4 18.4 6.9 11h14.2l-2.4 7.4a1.6 1.6 0 0 1-1.6 1.2H6a1.6 1.6 0 0 1-1.6-1.6Z" /></>,
  'file-plus': <><path d="M13.6 4.2H7.6a1.8 1.8 0 0 0-1.8 1.8v12a1.8 1.8 0 0 0 1.8 1.8h8.8a1.8 1.8 0 0 0 1.8-1.8V8.6Z" /><path d="M13.6 4.2v4.4h4.6" /><path d="M12 12v4.4M9.8 14.2h4.4" /></>,
  'folder-plus': <><path d="M4.4 6.6a1.6 1.6 0 0 1 1.6-1.6h3.3l1.9 2.4h6.8a1.6 1.6 0 0 1 1.6 1.6v8.4a1.6 1.6 0 0 1-1.6 1.6H6a1.6 1.6 0 0 1-1.6-1.6Z" /><path d="M12 10.8v5.2M9.4 13.4h5.2" /></>,
  // upload INTO a folder: the same plate as folder-plus with the arrow of
  // `upload`, so the pair reads as one family in the toolbar
  'folder-up': <><path d="M4.4 6.6a1.6 1.6 0 0 1 1.6-1.6h3.3l1.9 2.4h6.8a1.6 1.6 0 0 1 1.6 1.6v8.4a1.6 1.6 0 0 1-1.6 1.6H6a1.6 1.6 0 0 1-1.6-1.6Z" /><path d="M12 16.6v-5.8" /><path d="m9.6 13.2 2.4-2.4 2.4 2.4" /></>,
  // collapse: two chevrons folding onto the rule between them
  collapse: <><path d="M4.8 12h14.4" /><path d="m8.4 6.2 3.6 3.6 3.6-3.6" /><path d="m8.4 17.8 3.6-3.6 3.6 3.6" /></>,
  archive: <><rect x="3.6" y="4.8" width="16.8" height="4.4" rx="1.2" /><path d="M5.4 9.2v8.4a1.8 1.8 0 0 0 1.8 1.8h9.6a1.8 1.8 0 0 0 1.8-1.8V9.2" /><path d="M10.2 12.8h3.6" /></>,
  // the mirror of shield, slashed on the same diagonal as eye-off
  'shield-off': <><path d="M12 3.8 5.4 6.4v5c0 4 2.8 7.4 6.6 8.8 3.8-1.4 6.6-4.8 6.6-8.8v-5Z" /><path d="m5.2 5.2 13.6 13.6" /></>,
  'mail-check': <><path d="M20.6 11.6V7.4a2 2 0 0 0-2-2H5.4a2 2 0 0 0-2 2v9.2a2 2 0 0 0 2 2h7" /><path d="m3.9 7.7 8.1 5.5 8.1-5.5" /><path d="m15.2 17.4 1.9 1.9 3.5-3.7" /></>,

  // --- added for the desktop buddy overlay ---------------------------------
  // the same pushpin as `pin`, slashed on the diagonal the off-family shares
  // with bell-off, eye-off and shield-off, so the pair reads as one switch
  'pin-off': <><path d="M8.8 4.4h6.4" /><path d="M10 4.4l-.6 5.2-2.6 2.4v1.4h10.4v-1.4l-2.6-2.4-.6-5.2" /><path d="M12 13.4v6.2" /><path d="m4.4 4.4 15.2 15.2" /></>,
  // a monitor: `buddy` is this same plate with her eyes in it, so a screen and
  // the thing living on it stay visibly related
  display: <><rect x="3.6" y="5.2" width="16.8" height="11.6" rx="2" /><path d="M8.4 20.2h7.2" /><path d="M12 16.8v3.4" /></>,
  'arrow-up': <><path d="M12 19.6V4.8" /><path d="m6.8 10 5.2-5.2 5.2 5.2" /></>,
  'arrow-down': <><path d="M12 4.4v14.8" /><path d="m6.8 14 5.2 5.2 5.2-5.2" /></>,
  // the pointer itself, outlined like everything else: tip, left edge, tail
  cursor: <><path d="M6 3.9v13.4l3.5-3.3 2.2 4.9 2.5-1.1-2.1-4.8h4.6Z" /></>,
  // --- the Market, the arcade and the world ------------------------------
  // a box with the bow on top: the lid is its own band so it reads at 14px
  gift: <><rect x="4.2" y="9.4" width="15.6" height="10.4" rx="1.4" /><path d="M3.4 7.2h17.2v2.2H3.4Z" /><path d="M12 7.2v12.6" /><path d="M12 7.2c-1.2-2.8-4.8-3.4-4.8-1.2 0 1.2 2.4 1.2 4.8 1.2Zm0 0c1.2-2.8 4.8-3.4 4.8-1.2 0 1.2-2.4 1.2-4.8 1.2Z" /></>,
  bag: <><path d="M5.4 8.4h13.2l-1 11.2H6.4Z" /><path d="M9 10.6V7.4a3 3 0 0 1 6 0v3.2" /></>,
  star: <><path d="m12 4.2 2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.6l-4.8 2.5.9-5.4-3.9-3.8 5.4-.8Z" /></>,
  trend: <><path d="m3.8 16.8 5.6-5.6 3.6 3.6 7-7" /><path d="M15.2 7.8h4.8v4.8" /></>,
  filter: <><path d="M4.2 6.2h15.6" /><path d="M7.4 12h9.2" /><path d="M10.4 17.8h3.2" /></>,
  trophy: <><path d="M8 4.6h8v5.2a4 4 0 0 1-8 0Z" /><path d="M8 6.4H5.2a2.6 2.6 0 0 0 2.8 3.6M16 6.4h2.8a2.6 2.6 0 0 1-2.8 3.6" /><path d="M12 13.8v3.4" /><path d="M8.6 19.6h6.8" /></>,
  undo: <><path d="M8.6 5.8 4.8 9.6l3.8 3.8" /><path d="M4.8 9.6h9.4a5 5 0 0 1 0 10h-3" /></>,
  sword: <><path d="M19.6 4.4 10 14l-2.2-.4-.4-2.2 9.6-9.6h2.6Z" /><path d="m6.4 13.4 4.2 4.2" /><path d="m5 18.9 2.6-2.6" /></>,
  users: <><circle cx="9" cy="8.6" r="3.2" /><path d="M3.4 19.4a5.6 5.6 0 0 1 11.2 0" /><path d="M15.4 5.6a3.2 3.2 0 0 1 0 6" /><path d="M17.6 14.2a5.6 5.6 0 0 1 3 5.2" /></>,
  // the University room: a mortarboard, the board seen at an angle over the cap, with its tassel
  study: <><path d="M2.8 9.4 12 5.2l9.2 4.2-9.2 4.2Z" /><path d="M6.6 11.2v4.4c0 1.4 2.4 2.8 5.4 2.8s5.4-1.4 5.4-2.8v-4.4" /><path d="M20.2 9.8v5.4" /></>,
  // the same mortarboard struck through: "this account has no UTM role" (Admin, members), read as a pair with
  // heart / heart-off and shield / shield-off
  'study-off': <><path d="M2.8 9.4 12 5.2l9.2 4.2-9.2 4.2Z" /><path d="M6.6 11.2v4.4c0 1.4 2.4 2.8 5.4 2.8s5.4-1.4 5.4-2.8v-4.4" /><path d="m4 4 16 16" /></>,
  // UTM (the Romanian Informatica year): an open book, so it never reads as a second University tab
  book: <><path d="M12 7.2C10.2 5.9 7.6 5.4 4.2 5.6v12c3.4-.2 6 .3 7.8 1.6 1.8-1.3 4.4-1.8 7.8-1.6v-12c-3.4-.2-6 .3-7.8 1.6Z" /><path d="M12 7.2v12" /></>,
  globe: <><circle cx="12" cy="12" r="8.2" /><path d="M3.8 12h16.4" /><path d="M12 3.8c2.4 2.4 3.4 5.2 3.4 8.2s-1 5.8-3.4 8.2c-2.4-2.4-3.4-5.2-3.4-8.2s1-5.8 3.4-8.2Z" /></>,
  // a job she does for you: a page she writes, and the glass she reads with
  research: <><path d="M15.4 9.4V6a1.6 1.6 0 0 0-1.6-1.6H6.8A1.6 1.6 0 0 0 5.2 6v12a1.6 1.6 0 0 0 1.6 1.6h4.4" /><path d="M8.4 8.6h4.4M8.4 11.8h2.6" /><circle cx="15.6" cy="15.2" r="3.2" /><path d="m18 17.6 2.2 2.2" /></>,
  // the week she plans: a calendar page with time blocks on it
  week: <><rect x="4.2" y="5.6" width="15.6" height="14" rx="2" /><path d="M4.2 9.8h15.6" /><path d="M8.6 3.8v3.4M15.4 3.8v3.4" /><path d="M7.6 13.2h3.2M13.2 13.2h3.2M7.6 16.4h3.2" /></>,
  // the Workshop: a window with code in it
  workshop: <><rect x="3.4" y="5" width="17.2" height="14" rx="2" /><path d="M8.8 10.2 6.6 12.4l2.2 2.2" /><path d="m15.2 10.2 2.2 2.2-2.2 2.2" /><path d="m13.1 9.4-2.2 6" /></>,
  // tests: the lab flask every editor marks its tests with
  beaker: <><path d="M9.2 4.2h5.6" /><path d="M10.2 4.2v5.3l-4.9 8.3a1.6 1.6 0 0 0 1.4 2.4h10.6a1.6 1.6 0 0 0 1.4-2.4l-4.9-8.3V4.2" /><path d="M7.6 14.8h8.8" /></>,
  // a road with two stops: the parts a project is built in
  route: <><circle cx="6.2" cy="17.8" r="2" /><circle cx="17.8" cy="6.2" r="2" /><path d="M8.2 17.8h7.3a3.3 3.3 0 0 0 0-6.6h-7a3.3 3.3 0 0 1 0-6.6h7.3" /></>,
  orbit: <><circle cx="12" cy="12" r="3.4" /><path d="M19.05 6.75 A9 4.2 -30 0 1 4.95 17.25" /><circle cx="15.65" cy="6.29" r="1.6" fill="currentColor" stroke="none" /><circle cx="3.93" cy="15.32" r="1.1" fill="currentColor" stroke="none" /></>,
}

/** Every glyph in the set, so a caller holding a plain string (the atlas's
 *  icon field, a server-sent name) can check whether it names one. */
export const ICON_NAMES = Object.keys(P) as readonly IconName[]

export function Icon({ name, size = 18, title, ...rest }: Props) {
  // Optical compensation: a 1.6 stroke that reads correct at 18px looks heavy
  // at 30 and thin at 14, so it scales gently rather than staying fixed.
  const sw = size >= 28 ? 1.4 : size <= 14 ? 1.8 : 1.6
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={sw} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined} focusable="false" {...rest}
    >
      {title ? <title>{title}</title> : null}
      {P[name]}
    </svg>
  )
}

export default Icon
