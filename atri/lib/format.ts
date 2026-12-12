// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/** A raw phrase from the server ("wrong email or password", "too many failed attempts -- locked for a few minutes")
 *  as a sentence: capital first, the double dash a colon, a full stop at the end. Only what starts lower-case is
 *  touched; the app's own messages are already written as sentences (and one that ends with a user ID to copy by
 *  hand must not gain a full stop). Nor one whose first word is a name that must keep its letters: a file
 *  (config.yml), a setting's key (posts_per_day), an address, a tag (name#1234). */
export function sentence(s: string): string {
  const t = s.trim()
  if (!/^[a-z]/.test(t) || /[._/@#:]/.test(t.split(/\s/)[0])) return t
  const u = t.replace(/\s+--\s+/g, ': ')
  return u.charAt(0).toUpperCase() + u.slice(1) + (/[.!?…)"']$/.test(u) ? '' : '.')
}

/** What went wrong, in words a person can read, for anything a catch puts on screen (a toast, a line under a field,
 *  a banner). Never the "Error:" or "TypeError:" that String(e) puts in front, never the browser's "Failed to fetch",
 *  never a bare "502 Bad Gateway"; a server's lower-case phrase becomes a sentence. `fallback` is for a failure that
 *  came with no words. Code that compares a message (=== 'insufficient') reads e.message itself, not this. */
export function errText(e: unknown, fallback = 'Something went wrong.'): string {
  let m = ''
  if (e instanceof Error) m = e.message
  else if (typeof e === 'string') m = e
  else if (e && typeof e === 'object') {
    const o = e as Record<string, unknown>
    const v = o.message ?? o.error ?? o.detail
    if (typeof v === 'string') m = v
  }
  m = m.trim().replace(/^(?:[A-Z]\w*)?Error:\s*/, '')
  if (!m || m === '[object Object]' || m === 'undefined' || m === 'null') return sentence(fallback)
  if (/^(?:failed to fetch|load failed|fetch failed|networkerror\b|network ?error|the network connection was lost|the internet connection appears to be offline)/i.test(m))
    return 'Could not reach the server. Check your connection.'
  const st = /^(\d{3})(?:\s|$)/.exec(m)
  if (st) {
    const n = +st[1]
    if (n === 401) return 'You are signed out. Sign in again.'
    if (n === 403) return 'This account cannot do that.'
    if (n === 404) return 'That could not be found.'
    if (n === 413) return 'That is too big to send.'
    if (n === 429) return 'Too many tries. Wait a moment.'
    if (n >= 500) return 'Something went wrong on the server.'
    return sentence(fallback)
  }
  return sentence(m)
}

// Only allow http(s) (or same-origin /…) URLs into an href/src. React does NOT
// block a `javascript:`/`data:` scheme, so any URL that is even loosely
// attacker-influenced (e.g. a page she browsed to) must pass through here
// before becoming a clickable link. Returns undefined for anything unsafe, so
// the caller can render plain text instead of a live link.
export function safeHttpUrl(u?: string | null): string | undefined {
  if (!u) return undefined
  const s = String(u).trim()
  if (s.startsWith('/')) return s            // same-origin relative path
  if (/^https?:\/\//i.test(s)) return s      // explicit http(s)
  return undefined                            // javascript:, data:, etc. -> blocked
}

export function fmtTime(ts?: number | string | null): string {
  if (ts == null) return ''
  const d = typeof ts === 'number' ? new Date(ts * 1000) : new Date(ts)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleTimeString([], { timeStyle: 'medium' })
}

export function levelColor(level: string): string {
  switch ((level || '').toUpperCase()) {
    case 'ERROR':
    case 'CRITICAL':
      return 'text-rose'
    case 'WARNING':
    case 'WARN':
      return 'text-accent'
    case 'DEBUG':
      return 'text-text-muted/50'
    default:
      return 'text-text-muted'
  }
}

export function typeColor(type: string): string {
  switch ((type || '').toLowerCase()) {
    case 'response':
      return 'text-mint'
    case 'thinking':
      return 'text-violet'
    case 'transcription':
      return 'text-accent'
    case 'tool_call':
      return 'text-violet'
    case 'tool_response':
      return 'text-mint/70'
    case 'error':
      return 'text-rose'
    case 'warn':
    case 'warning':
      return 'text-accent'
    default:
      return 'text-text-muted'
  }
}

// console log types that are telemetry, not conversation -- hidden from the
// console view (the main webui hides these too).
export const CONSOLE_SKIP = new Set(['music_update', 'turn_complete', 'user_turn_complete'])
