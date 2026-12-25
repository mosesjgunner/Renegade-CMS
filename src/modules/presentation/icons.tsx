/**
 * Curated inline icon set for the SITE-02 PX-04 widget kit (extended
 * by PX-05 with the media/motion control glyphs).
 *
 * Platform-first and dependency-free: stroke icons drawn on a 24×24
 * grid, rendered as inline SVG so they inherit the theme's text
 * color (`currentColor`) and ship no external asset, font, or script.
 * Icons are decorative by default (`aria-hidden`); `publisher.icon`
 * adds an accessible name only when the operator supplies a label.
 * No emoji, font or runtime library. The additive Tabler subset is
 * validated path-only data with pinned source and MIT notice (SP-12D).
 */
import type { ReactNode } from 'react'
import tablerCatalog from './tabler-icon-catalog.json'

const NATIVE_ICON_NAMES = [
  'check',
  'star',
  'heart',
  'shield',
  'clock',
  'calendar',
  'mail',
  'phone',
  'map-pin',
  'users',
  'spark',
  'leaf',
  'play',
  'pause',
  'chevron-left',
  'chevron-right',
  'close',
  'lock',
  'download',
  'expand',
] as const

type TablerIconName = keyof typeof tablerCatalog
const TABLER_ICON_NAMES = Object.keys(tablerCatalog) as TablerIconName[]
export const KIT_ICON_NAMES = [...NATIVE_ICON_NAMES, ...TABLER_ICON_NAMES] as const
export type KitIconName = (typeof KIT_ICON_NAMES)[number]
type NativeIconName = (typeof NATIVE_ICON_NAMES)[number]

const isTablerIcon = (value: string): value is TablerIconName => Object.hasOwn(tablerCatalog, value)

/** Public names and licenses are install-local. Only a closed ID is persisted. */
export function kitIconInfo(name: KitIconName) {
  if (isTablerIcon(name))
    return { label: tablerCatalog[name].label, license: '/icons/licenses/tabler-MIT.txt' }
  return {
    label: name.replaceAll('-', ' ').replace(/^./, (first) => first.toUpperCase()),
    license: null,
  }
}

const PATHS: Record<NativeIconName, ReactNode> = {
  check: <path d="M4 12.5l5 5L20 6.5" />,
  star: (
    <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5z" />
  ),
  heart: (
    <path d="M12 20.5C7 16.5 3.5 13.2 3.5 9.6 3.5 7 5.4 5 7.9 5c1.7 0 3.2.9 4.1 2.3C12.9 5.9 14.4 5 16.1 5c2.5 0 4.4 2 4.4 4.6 0 3.6-3.5 6.9-8.5 10.9z" />
  ),
  shield: (
    <>
      <path d="M12 3.5l7 2.5v5c0 4.6-3 7.7-7 9.5-4-1.8-7-4.9-7-9.5V6l7-2.5z" />
      <path d="M9 11.5l2.2 2.2L15.5 9.5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5.5" width="16" height="15" rx="2" />
      <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
    </>
  ),
  mail: (
    <>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
      <path d="M4 7l8 6 8-6" />
    </>
  ),
  phone: (
    <path d="M6.6 3.5h3l1.5 4-2.3 1.7a12.5 12.5 0 006 6L16.5 13l4 1.5v3c0 1.7-1.3 3-3 2.8C10 19.6 4.4 14 3.7 6.5c-.2-1.7 1.1-3 2.9-3z" />
  ),
  'map-pin': (
    <>
      <path d="M12 21s-6.5-5.3-6.5-10.2A6.5 6.5 0 0112 4a6.5 6.5 0 016.5 6.8C18.5 15.7 12 21 12 21z" />
      <circle cx="12" cy="10.8" r="2.3" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8.5" r="3.5" />
      <path d="M3.5 20c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" />
      <path d="M15.5 5.4a3.5 3.5 0 010 6.2M17.8 15.3c1.6.7 2.5 2.3 2.9 4.7" />
    </>
  ),
  spark: <path d="M12 3.5l1.8 5.7 5.7 1.8-5.7 1.8L12 18.5l-1.8-5.7L4.5 11l5.7-1.8L12 3.5z" />,
  leaf: (
    <>
      <path d="M5 19C5 10 11 4.5 20 4.5c0 9-5.5 15-14.5 15" />
      <path d="M5 19c2-5 5.5-8.5 10-10.5" />
    </>
  ),
  play: <path d="M8 5.5v13l11-6.5-11-6.5z" />,
  pause: (
    <>
      <path d="M8 5.5v13" />
      <path d="M16 5.5v13" />
    </>
  ),
  'chevron-left': <path d="M14.5 5L8 12l6.5 7" />,
  'chevron-right': <path d="M9.5 5L16 12l-6.5 7" />,
  close: (
    <>
      <path d="M6 6l12 12" />
      <path d="M18 6L6 18" />
    </>
  ),
  lock: (
    <>
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11" />
      <path d="M7 11l5 5 5-5" />
      <path d="M4.5 20h15" />
    </>
  ),
  expand: (
    <>
      <path d="M9 4.5H4.5V9" />
      <path d="M15 4.5h4.5V9" />
      <path d="M9 19.5H4.5V15" />
      <path d="M15 19.5h4.5V15" />
    </>
  ),
}

export function KitIcon({
  name,
  size = '1.25rem',
  label,
}: {
  name: KitIconName
  size?: string
  label?: string
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={isTablerIcon(name) ? 2 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={label ? undefined : 'true'}
      role={label ? 'img' : undefined}
      aria-label={label}
      focusable="false"
      className="rg-icon"
    >
      {label ? <title>{label}</title> : null}
      {isTablerIcon(name)
        ? tablerCatalog[name].paths.map((d, index) => <path key={index} d={d} />)
        : PATHS[name]}
    </svg>
  )
}

export const isKitIconName = (value: unknown): value is KitIconName =>
  typeof value === 'string' && (KIT_ICON_NAMES as readonly string[]).includes(value)
