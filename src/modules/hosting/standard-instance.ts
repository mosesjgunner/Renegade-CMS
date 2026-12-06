/**
 * RC4-13 (#78): the ONE standard VPS configuration and the golden-image
 * definition, as typed configuration values. Every policy provisions this
 * same shape; there is no per-customer bespoke sizing in the halfway scope.
 * Supplier SKUs are deliberately NOT named here — the supplier sells the
 * closest matching plan through its own branded tooling, and the mapping is
 * an operator concern recorded in the runbook, not code.
 */

export type StandardInstanceConfig = {
  id: 'standard-v1'
  vcpus: number
  memoryGb: number
  storageGb: number
  storageClass: 'ssd'
  os: string
  notes: string
}

export const STANDARD_INSTANCE: StandardInstanceConfig = {
  id: 'standard-v1',
  vcpus: 2,
  memoryGb: 4,
  storageGb: 80,
  storageClass: 'ssd',
  os: 'Ubuntu LTS (supplier image, pinned at golden-image build time)',
  notes:
    'One standard configuration for every dedicated instance (Unmanaged and Managed). Lite runs on the shared plane and does not get a dedicated instance.',
}

export type GoldenImageDefinition = {
  id: 'renegade-golden-v1'
  baseOs: string
  includes: readonly string[]
  excludes: readonly string[]
  firstBoot: readonly string[]
}

export const GOLDEN_IMAGE: GoldenImageDefinition = {
  id: 'renegade-golden-v1',
  baseOs: 'Ubuntu LTS, minimal, unattended security updates enabled',
  includes: [
    'Docker Engine + compose plugin (the Renegade runtime is containers on the host)',
    'the Renegade standard compose stack (app, PostgreSQL, reverse proxy with automatic TLS)',
    'host firewall allowing only SSH, HTTP and HTTPS inbound',
    'a non-root operator user with sudo; root login by key only',
    'backup agent hooks pointed at the per-customer backup target',
    'log rotation and disk-usage guardrails sized for the standard instance',
  ],
  excludes: [
    'no customer content, secrets or data of any kind',
    'no supplier credentials or provisioning tokens',
    'no development toolchains beyond what the runtime needs',
  ],
  firstBoot: [
    'generate per-instance secrets (never reuse golden-image values)',
    'bind the customer domain and issue TLS',
    'run the Renegade first-run setup so the owner account is created by the customer',
    'take the first backup and verify it lands in the per-customer target',
  ],
}
