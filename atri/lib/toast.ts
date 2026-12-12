// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
// Tiny global toast store (no provider needed): import `toast` anywhere and
// call toast.success/error/info/dm. <Toaster/> (rendered once in App)
// subscribes.
//
// Every method keeps its original positional signature and gains one
// optional options argument, so all existing call sites compile unchanged:
//   toast.success('Saved.')
//   toast.success('Deleted.', { action: { label: 'Undo', onClick: restore } })
//   toast.error('Failed.', { duration: 8000 })
// A toast with an action defaults to a longer life than a plain one, because
// the user needs time to reach the button before it self-dismisses.
import { sentence } from './format'

export type ToastKind = 'success' | 'error' | 'info' | 'dm'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastOpts {
  action?: ToastAction
  /** Milliseconds before auto-dismiss. Defaults per kind. */
  duration?: number
}

export interface ToastItem {
  id: number
  kind: ToastKind
  msg: string
  dm?: { id: string; name: string; text: string; pfp?: boolean }
  action?: ToastAction
}

type Listener = (items: ToastItem[]) => void
let items: ToastItem[] = []
let seq = 0
const listeners = new Set<Listener>()

function emit() {
  for (const l of listeners) l(items)
}

export function subscribeToasts(l: Listener): () => void {
  listeners.add(l)
  l(items)
  return () => { listeners.delete(l) }
}

export function dismissToast(id: number) {
  items = items.filter(i => i.id !== id)
  emit()
}

function push(kind: ToastKind, msg: string, ms: number, dm?: ToastItem['dm'], action?: ToastAction) {
  const id = ++seq
  items = [...items, { id, kind, msg, dm, action }]
  emit()
  setTimeout(() => dismissToast(id), ms)
  return id
}

function life(base: number, opts?: ToastOpts): number {
  return opts?.duration ?? (opts?.action ? Math.max(base, 6000) : base)
}

export const toast = {
  success: (m: string, opts?: ToastOpts) => push('success', m, life(3200, opts), undefined, opts?.action),
  // the server's own words often come straight through ("wrong email or password"): shown as a sentence
  error: (m: string, opts?: ToastOpts) => push('error', sentence(m), life(5000, opts), undefined, opts?.action),
  info: (m: string, opts?: ToastOpts) => push('info', m, life(3200, opts), undefined, opts?.action),
  // an incoming-message notification (avatar + name + preview), not "name: hi"
  dm: (name: string, text: string, uid: string, opts?: ToastOpts & { pfp?: boolean }) =>
    push('dm', '', life(5000, opts), { id: uid, name, text, pfp: !!opts?.pfp }, opts?.action),
}
