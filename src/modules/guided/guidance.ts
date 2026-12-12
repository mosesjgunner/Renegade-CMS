/**
 * SITE-02 PX-14 — builder guidance mode and the novice task guide
 * (CX-01 fold into PX-14).
 *
 * Progressive disclosure for the builder: `guided` mode is the
 * beginner surface — the advanced Interactions field (PX-06) is not
 * offered, while content fields and the Style inspector (PX-02) stay,
 * because styling your own text is a beginner task. `advanced` mode
 * offers everything. The mode changes which FIELDS ARE OFFERED only:
 * stored interaction data is never touched by the mode — the
 * puck-adapter round-trips a block's interactions from its props
 * whether or not the field is currently offered, so switching modes
 * cannot delete anyone's work (fixture-pinned in the PX-14 suite).
 *
 * The novice task guide names the six tasks the CX-01 exit criteria
 * are written around, in plain language, each with the shell action
 * that takes the user to the right surface. The guide teaches; it
 * never performs edits for the user.
 */

export type GuidanceMode = 'guided' | 'advanced'

export type EditorFieldPlan = Readonly<{
  style: boolean
  interactions: boolean
}>

export function editorFieldPlan(mode: GuidanceMode): EditorFieldPlan {
  return { style: true, interactions: mode === 'advanced' }
}

export type NoviceTaskAction =
  | Readonly<{ type: 'tab'; tab: 'canvas' | 'pages' | 'templates' | 'globals' | 'patterns' }>
  | Readonly<{ type: 'viewport'; viewport: 'desktop' | 'tablet' | 'mobile' }>
  | Readonly<{ type: 'panel'; panel: 'history' }>
  | Readonly<{ type: 'link'; href: string }>

export type NoviceTask = Readonly<{
  id: string
  title: string
  summary: string
  steps: readonly string[]
  action: NoviceTaskAction
  actionLabel: string
}>

export const NOVICE_TASKS: readonly NoviceTask[] = [
  {
    id: 'replace-hero',
    title: 'Replace the big opening section',
    summary: 'Change the first thing visitors see.',
    steps: [
      'On the canvas, click the first section at the top of the page.',
      'Type your own headline and text in the panel — the preview updates as you type.',
      'Your draft saves itself. Nothing goes live until you choose Publish Live.',
    ],
    action: { type: 'tab', tab: 'canvas' },
    actionLabel: 'Go to the canvas',
  },
  {
    id: 'change-colors',
    title: 'Change colors for the whole site',
    summary: 'One change, everywhere — not page by page.',
    steps: [
      'Open the Theme Center (inside the Capability Center).',
      'Adjust the brand colors and type tokens; the preview shows the whole site, not one page.',
      'Save the theme draft, then activate it when it looks right. The previous theme stays one click away if you change your mind.',
    ],
    action: { type: 'link', href: '/admin/capabilities' },
    actionLabel: 'Open the Theme Center',
  },
  {
    id: 'add-section',
    title: 'Add a section to a page',
    summary: 'Text, images, galleries, forms — pick from the palette.',
    steps: [
      'On the canvas, use the component palette to add a section where you want it.',
      'Or open Patterns and insert a ready-made arrangement as a snapshot or a linked copy.',
      'Edit its text and images in place; drag it to a new position if it landed in the wrong spot.',
    ],
    action: { type: 'tab', tab: 'patterns' },
    actionLabel: 'Browse patterns',
  },
  {
    id: 'reorder-blocks',
    title: 'Reorder sections',
    summary: 'Drag sections up or down — on the canvas or in the outline.',
    steps: [
      'Drag a section by its handle on the canvas to move it.',
      'For long pages, the outline (layers) list is easier: drag the section name instead.',
      'The order you see is the order visitors get once you publish.',
    ],
    action: { type: 'tab', tab: 'canvas' },
    actionLabel: 'Go to the canvas',
  },
  {
    id: 'fix-mobile-spacing',
    title: 'Fix spacing on phones',
    summary: 'Check the mobile preview before you publish.',
    steps: [
      'Switch the preview to Mobile (375 px) using the buttons above the canvas.',
      'Select the section that looks cramped and open its Styles.',
      'Adjust spacing for the mobile view — responsive overrides apply to small screens without changing the desktop design.',
    ],
    action: { type: 'viewport', viewport: 'mobile' },
    actionLabel: 'Switch to mobile preview',
  },
  {
    id: 'restore-deletion',
    title: 'Restore something you deleted',
    summary: 'Every save is kept in the revision history.',
    steps: [
      'Open the revision history below the canvas.',
      'Find the revision from before the deletion — each entry shows when it was saved and how many sections it had.',
      'Choose Restore. The old version comes back as a draft; the live page does not change until you publish.',
    ],
    action: { type: 'panel', panel: 'history' },
    actionLabel: 'Open revision history',
  },
]

/**
 * The keyboard shortcuts the builder ACTUALLY wires. The shortcuts
 * dialog renders exactly this list — a shortcut is listed only when
 * a handler exists for it (shell handlers for find/save; the canvas
 * editor's own platform shortcuts for undo/redo/delete).
 */
export const BUILDER_SHORTCUTS: readonly Readonly<{
  keys: string
  description: string
  scope: 'builder' | 'canvas'
}>[] = [
  {
    keys: 'Ctrl/⌘ + K',
    description: 'Find pages, templates, globals, and patterns',
    scope: 'builder',
  },
  { keys: 'Ctrl/⌘ + S', description: 'Save the current draft', scope: 'builder' },
  { keys: 'Ctrl/⌘ + Z', description: 'Undo (in the canvas)', scope: 'canvas' },
  { keys: 'Ctrl/⌘ + Shift + Z', description: 'Redo (in the canvas)', scope: 'canvas' },
  {
    keys: 'Delete',
    description: 'Remove the selected section (restorable from history)',
    scope: 'canvas',
  },
  { keys: 'Esc', description: 'Close the publish review or a dialog', scope: 'builder' },
]
