'use client'

import { useEffect } from 'react'

import { emitAnalyticsBeacon } from '../analytics/beacon'
import {
  DEFAULT_INTERACTION_DURATION,
  DEFAULT_INTERACTION_RECIPE,
  isKnownRecipe,
  parseCompiledInteractions,
  type CompiledInteraction,
} from './interaction-engine'

/**
 * The public runtime for revision-R1 interaction declarations
 * (SITE-02 PX-06) — the execution half of the engine whose compiler
 * is `interaction-engine.ts`. It is deliberately NOT a fork of the
 * PX-05 component islands: those execute component-scoped motion
 * props; this runtime executes the layout-wide, data-only
 * trigger/action vocabulary any block may declare.
 *
 * Safety rails (draft §3.3), by construction:
 * - No arbitrary code: declarations are data over closed vocabularies
 *   (validated server-side by `validateLayout`); the runtime only
 *   toggles classes, attributes, one CSS variable, focus, and scroll
 *   position. It never dispatches synthetic events, so declarations
 *   cannot chain or loop: load/viewport-enter declarations fire at
 *   most once, and `animate` has a per-target re-entry guard.
 * - Content is visible without JS: the server render carries no
 *   hidden state; every effect below is applied by this runtime only.
 * - Reduced motion: with `prefers-reduced-motion: reduce`, `animate`
 *   is a no-op (the content is already in its final, visible state),
 *   anchor scrolling is instant, and starter.css independently kills
 *   the recipe animations under the same media query.
 * - No layout thrash: writes are classes/attributes/a CSS variable;
 *   the single scroll listener is passive and rAF-throttled, and it
 *   reads only scroll metrics.
 * - A declaration whose target is absent at runtime (for example a
 *   target removed by viewport filtering) is skipped silently.
 * - Frequency caps (PX-09): an overlay target may declare a session
 *   or once-ever cap on AUTOMATIC opens; visitor-initiated opens are
 *   never capped, and dismissal records the cap so a dismissed popup
 *   stays dismissed.
 *
 * Installation is idempotent: element binding is per-element guarded
 * and the global listeners install once per page, so the several
 * BlockInteractionScope wrappers on a page may each render this
 * component without double-binding.
 */

const HIDDEN_CLASS = 'rg-interaction-hidden'
const OVERLAY_CLASS = 'rg-overlay-open'
const ANIMATING_CLASS = 'rg-animating'

let globalListenersInstalled = false

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

function findBlockElement(from: HTMLElement, target: string): HTMLElement | null {
  if (target === 'self') return from
  const candidates = from.ownerDocument.querySelectorAll('[data-block-id]')
  for (const candidate of candidates)
    if (candidate.getAttribute('data-block-id') === target) return candidate as HTMLElement
  return null
}

function setHidden(element: HTMLElement, hidden: boolean): void {
  element.classList.toggle(HIDDEN_CLASS, hidden)
  if (hidden) {
    element.setAttribute('aria-hidden', 'true')
    if ('inert' in element) (element as { inert?: boolean }).inert = true
  } else {
    element.removeAttribute('aria-hidden')
    if ('inert' in element) (element as { inert?: boolean }).inert = false
  }
}

const isHidden = (element: HTMLElement): boolean => element.classList.contains(HIDDEN_CLASS)

function durationMs(duration: string | undefined): number {
  const parsed = Number.parseInt(duration ?? DEFAULT_INTERACTION_DURATION, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 200
}

function applyAnimate(declaration: CompiledInteraction, target: HTMLElement): void {
  if (reducedMotion()) return
  const recipe = declaration.recipe ?? DEFAULT_INTERACTION_RECIPE
  if (declaration.recipe !== undefined && !isKnownRecipe(declaration.recipe)) return
  if (target.dataset.rgAnimating === 'true') return
  target.dataset.rgAnimating = 'true'
  if (recipe === 'stagger') {
    const root = target.firstElementChild
    if (root)
      Array.from(root.children).forEach((child, index) => {
        ;(child as HTMLElement).style.setProperty('--rg-stagger-i', String(index))
      })
  }
  target.style.setProperty(
    '--rg-interaction-duration',
    declaration.duration ?? DEFAULT_INTERACTION_DURATION,
  )
  target.classList.add(ANIMATING_CLASS, `rg-recipe-${recipe}`)
  window.setTimeout(
    () => {
      target.classList.remove(ANIMATING_CLASS, `rg-recipe-${recipe}`)
      delete target.dataset.rgAnimating
    },
    durationMs(declaration.duration) + 80,
  )
}

const overlayOpeners = new WeakMap<HTMLElement, HTMLElement>()

/**
 * Frequency caps for automatic overlay opens (SITE-02 PX-09). A popup
 * block declares its cap through data attributes its renderer emits on
 * the panel element inside the target wrapper (`data-frequency` of
 * `session` or `once`, plus `data-frequency-key` derived from the
 * popup's content). The cap binds ONLY automatic triggers — load,
 * viewport-enter, scroll-progress: a visitor-initiated open (click,
 * focus, hover) always works, because the visitor asked for it. Any
 * successful open records the key, and closing records it too, so a
 * dismissed popup never auto-reopens inside its cap window. Storage
 * failures (private mode, disabled storage) fail open — the popup
 * still shows — because a frequency cap is an annoyance control, not
 * a security boundary.
 */
type FrequencyCap = { mode: 'session' | 'once'; key: string }

const AUTOMATIC_TRIGGERS: ReadonlySet<string> = new Set([
  'load',
  'viewport-enter',
  'scroll-progress',
])

function frequencyCapOf(target: HTMLElement): FrequencyCap | null {
  const panel = target.querySelector<HTMLElement>('[data-frequency][data-frequency-key]')
  if (!panel) return null
  const mode = panel.getAttribute('data-frequency')
  if (mode !== 'session' && mode !== 'once') return null
  const key = panel.getAttribute('data-frequency-key')
  if (!key) return null
  return { mode, key: `rg-popup:${key}` }
}

function frequencyStore(cap: FrequencyCap): Storage | null {
  try {
    return cap.mode === 'session' ? window.sessionStorage : window.localStorage
  } catch {
    return null
  }
}

function frequencySeen(cap: FrequencyCap): boolean {
  try {
    return frequencyStore(cap)?.getItem(cap.key) !== null
  } catch {
    return false
  }
}

function frequencyRecord(cap: FrequencyCap): void {
  try {
    frequencyStore(cap)?.setItem(cap.key, '1')
  } catch {
    // Best-effort: a cap that cannot be recorded simply does not bind.
  }
}

function closeOverlay(target: HTMLElement): void {
  const wasOpen = target.classList.contains(OVERLAY_CLASS)
  const cap = frequencyCapOf(target)
  if (cap) frequencyRecord(cap)
  target.classList.remove(OVERLAY_CLASS)
  const dialog = target.querySelector('dialog')
  if (dialog?.open) dialog.close()
  const opener = overlayOpeners.get(target)
  if (opener && opener.isConnected) opener.focus()
  // PX-10: a close is an observation only when an open overlay
  // actually closed — a stray close interaction records nothing.
  if (wasOpen)
    emitAnalyticsBeacon({
      eventType: 'overlay_close',
      contentId: target.getAttribute('data-block-id') ?? undefined,
    })
}

function applyOpenOverlay(
  target: HTMLElement,
  source: HTMLElement,
  declaration: CompiledInteraction,
): void {
  const cap = frequencyCapOf(target)
  if (cap && AUTOMATIC_TRIGGERS.has(declaration.trigger) && frequencySeen(cap)) return
  if (cap) frequencyRecord(cap)
  overlayOpeners.set(target, source)
  if (isHidden(target)) setHidden(target, false)
  target.classList.add(OVERLAY_CLASS)
  const dialog =
    target.tagName === 'DIALOG'
      ? (target as unknown as HTMLDialogElement)
      : target.querySelector('dialog')
  if (dialog && typeof dialog.showModal === 'function' && !dialog.open) {
    try {
      dialog.showModal()
    } catch {
      // A dialog already modal or detached: the class-based overlay stands.
    }
  }
  const focusable = target.querySelector<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
  )
  const focusTarget = focusable ?? target
  if (!focusable && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
  focusTarget.focus()
  // PX-10: the open is offered as a conversion observation through
  // the analytics beacon bridge. The runtime never fetches and knows
  // nothing of consent: the consent-gated ConsentManager forwards it,
  // or nobody does. A cap-suppressed open returned earlier and never
  // reaches this line, so a suppressed popup records no open.
  emitAnalyticsBeacon({
    eventType: 'overlay_open',
    contentId: target.getAttribute('data-block-id') ?? undefined,
  })
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    document.removeEventListener('keydown', onKey, true)
    closeOverlay(target)
  }
  document.addEventListener('keydown', onKey, true)
  if (target.dataset.rgOverlayCloseBound !== 'true') {
    target.dataset.rgOverlayCloseBound = 'true'
    target.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('[data-overlay-close]')) closeOverlay(target)
    })
  }
}

function applyAction(
  declaration: CompiledInteraction,
  source: HTMLElement,
  phase: 'apply' | 'reverse',
): void {
  const target = findBlockElement(source, declaration.target)
  if (!target) return
  switch (declaration.action) {
    case 'show':
      setHidden(target, phase === 'reverse')
      break
    case 'hide':
      setHidden(target, phase === 'apply')
      break
    case 'toggle':
      setHidden(target, !isHidden(target))
      break
    case 'animate':
      if (phase === 'apply') applyAnimate(declaration, target)
      break
    case 'scroll-to-anchor':
      if (phase === 'apply')
        target.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' })
      break
    case 'open-overlay':
      if (phase === 'apply') applyOpenOverlay(target, source, declaration)
      break
  }
}

const INTERACTIVE_SELECTOR =
  'a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]'

function bindDeclaration(source: HTMLElement, declaration: CompiledInteraction): void {
  switch (declaration.trigger) {
    case 'load': {
      applyAction(declaration, source, 'apply')
      break
    }
    case 'viewport-enter': {
      if (typeof IntersectionObserver === 'undefined') {
        applyAction(declaration, source, 'apply')
        break
      }
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue
            applyAction(declaration, source, 'apply')
            observer.disconnect()
          }
        },
        { threshold: 0.15 },
      )
      observer.observe(source)
      break
    }
    case 'click': {
      source.addEventListener('click', () => applyAction(declaration, source, 'apply'))
      // Keyboard equivalent: Enter/Space on the block itself when the
      // event did not originate from a real interactive descendant
      // (whose own activation already bubbles a click).
      source.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        const origin = event.target as HTMLElement
        if (origin !== source && origin.closest(INTERACTIVE_SELECTOR)) return
        if (event.key === ' ') event.preventDefault()
        applyAction(declaration, source, 'apply')
      })
      // Make the block focusable when nothing inside it already is,
      // so the keyboard path can reach it.
      if (!source.querySelector(INTERACTIVE_SELECTOR) && !source.hasAttribute('tabindex'))
        source.setAttribute('tabindex', '0')
      break
    }
    case 'focus': {
      source.addEventListener('focusin', (event) => {
        const from = event.relatedTarget as Node | null
        if (from && source.contains(from)) return
        applyAction(declaration, source, 'apply')
      })
      break
    }
    case 'hover': {
      source.addEventListener('pointerenter', () => applyAction(declaration, source, 'apply'))
      source.addEventListener('pointerleave', () => applyAction(declaration, source, 'reverse'))
      // Keyboard/touch equivalent: focus entering applies, leaving reverses.
      source.addEventListener('focusin', (event) => {
        const from = event.relatedTarget as Node | null
        if (from && source.contains(from)) return
        applyAction(declaration, source, 'apply')
      })
      source.addEventListener('focusout', (event) => {
        const to = event.relatedTarget as Node | null
        if (to && source.contains(to)) return
        applyAction(declaration, source, 'reverse')
      })
      break
    }
    case 'scroll-progress': {
      scrollProgressDeclarations.push({ source, declaration })
      ensureScrollListener()
      updateScrollProgress()
      break
    }
  }
}

type ScrollEntry = { source: HTMLElement; declaration: CompiledInteraction }
const scrollProgressDeclarations: ScrollEntry[] = []
let scrollTicking = false

function updateScrollProgress(): void {
  scrollTicking = false
  const doc = document.documentElement
  const max = doc.scrollHeight - window.innerHeight
  const progress = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 1
  for (const { source, declaration } of scrollProgressDeclarations) {
    const target = findBlockElement(source, declaration.target)
    if (!target) continue
    target.style.setProperty('--rg-scroll-progress', progress.toFixed(4))
    if (declaration.action === 'animate') {
      const recipe = declaration.recipe ?? 'progress'
      if (isKnownRecipe(recipe)) target.classList.add(`rg-recipe-${recipe}`)
    } else if (
      declaration.action === 'show' ||
      declaration.action === 'hide' ||
      declaration.action === 'toggle'
    ) {
      // Threshold state: past halfway reads as the applied state.
      const applied = progress >= 0.5
      setHidden(target, declaration.action === 'hide' ? applied : !applied)
    }
  }
}

function ensureScrollListener(): void {
  if (globalListenersInstalled) return
  globalListenersInstalled = true
  window.addEventListener(
    'scroll',
    () => {
      if (scrollTicking) return
      scrollTicking = true
      window.requestAnimationFrame(updateScrollProgress)
    },
    { passive: true },
  )
}

/**
 * Bind every not-yet-bound `[data-interactions]` element in the
 * document. Safe to call repeatedly (per-element guard) and from
 * several mounted scopes.
 */
export function installInteractionRuntime(): void {
  if (typeof document === 'undefined') return
  const elements = document.querySelectorAll<HTMLElement>('[data-interactions]')
  for (const element of elements) {
    if (element.dataset.rgBound === 'true') continue
    element.dataset.rgBound = 'true'
    for (const declaration of parseCompiledInteractions(element.getAttribute('data-interactions')))
      bindDeclaration(element, declaration)
  }
}

export function InteractionRuntime() {
  useEffect(() => {
    installInteractionRuntime()
  }, [])
  return null
}
