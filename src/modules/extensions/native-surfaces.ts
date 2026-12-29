/**
 * EXTENSION-PRO A07: the in-tree example extension's surface presence.
 *
 * The example extension (A00–A02's contract fixture) gains a v1
 * descriptor, authored in code next to its manifest, so the surface
 * system has a real native contribution set to place, render and
 * insert: an admin dashboard card, an account note and a public
 * banner. The banner's props are at version 2 with a declared
 * migration from version 1 (`title` was renamed to `text`), so stored
 * v1 props keep rendering after the upgrade — the A01 migration
 * discipline exercised against a live descriptor.
 */
import { exampleExtension } from './example-extension'
import type { ExtensionDescriptorV1 } from './contract-v1'
import { registerNativeDescriptor, registerRecordDefinition } from './surfaces'

export const exampleExtensionDescriptor: ExtensionDescriptorV1 = {
  kind: 'renegade.extension-descriptor',
  protocol: 1,
  plugin: 'example.health-check',
  versions: {
    release: exampleExtension.manifest.version,
    contract: 1,
    sdkRange: '^0.1.0',
    coreRange: exampleExtension.manifest.compatibleCore,
    schemaRange: exampleExtension.manifest.compatibleSchema,
    dataRevision: exampleExtension.manifest.configSchema.version,
  },
  family: exampleExtension.manifest.family,
  publisher: {
    keyId: 'renegade-in-tree',
    digest: `sha256:${'a'.repeat(64)}`,
  },
  manifest: exampleExtension.manifest,
  commands: [],
  contributions: [
    {
      id: 'example.health-check.dashboard-card',
      surface: 'admin',
      label: 'Extension health',
      requiredGrants: [],
      propsVersion: 1,
      view: {
        primitive: 'heading',
        props: { text: 'Extension health', level: 2 },
        children: [
          { primitive: 'progress', props: { value: 100, max: 100 } },
          {
            primitive: 'link',
            props: { href: '/admin/extensions', label: 'Open the Extension Center' },
          },
        ],
      },
    },
    {
      id: 'example.health-check.account-note',
      surface: 'account',
      label: 'Your extensions',
      requiredGrants: [],
      propsVersion: 1,
      view: {
        primitive: 'heading',
        props: { text: 'Extensions on your account', level: 3 },
        children: [{ primitive: 'link', props: { href: '/', label: 'Back to the site' } }],
      },
    },
    {
      id: 'example.health-check.public-banner',
      surface: 'public',
      label: 'Example banner',
      requiredGrants: [],
      propsVersion: 2,
      view: {
        primitive: 'heading',
        props: { text: 'Hello from the example extension', level: 2 },
        children: [{ primitive: 'link', props: { href: '/news', label: 'Read the news' } }],
      },
    },
  ],
  propMigrations: [
    {
      viewId: 'example.health-check.public-banner',
      from: 1,
      to: 2,
      steps: [{ op: 'rename', from: 'title', to: 'text' }],
    },
  ],
}

let registered = false

/**
 * Register the in-tree surface artifacts (descriptor + record
 * definition) exactly once per process. Route handlers and the public
 * hydration path call this before composing a surface service.
 */
export function ensureNativeSurfaces(): void {
  if (registered) return
  registerNativeDescriptor(exampleExtensionDescriptor)
  registerRecordDefinition({
    plugin: 'example.health-check',
    name: 'health-note',
    version: 1,
    fields: [
      { name: 'note', type: 'text', required: true },
      { name: 'count', type: 'number' },
    ],
  })
  registered = true
}
