import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ConnectionRecord, ProviderAdapter } from '../extensions/contracts'
import { hostingPolicyById, type HostingPolicyId } from './policies'
import {
  HOSTING_PROVIDER_KEY,
  HOSTING_SUPPLIER_SELECTION,
  hostingProviderContract,
} from './provider-contract'
import { GOLDEN_IMAGE, STANDARD_INSTANCE } from './standard-instance'

/**
 * RC4-13 (#78): the LOCAL-SINK hosting proof adapter. It implements the
 * hosting ProviderAdapter seam end to end against the local filesystem —
 * execute() renders the standard instance configuration (compose/env/policy)
 * into a local target directory and returns a typed receipt; revoke()
 * deletes the rendered instances this connection provisioned. It is labeled
 * honestly everywhere as the local proof adapter: it provisions NO real
 * VPS, talks to NO supplier, and is not a stand-in for the owner-held live
 * NODED/UpCloud legs.
 */

export type LocalHostingSinkConfig = {
  /** Directory under which one subdirectory per instance is rendered. */
  targetDir: string
}

type InstanceManifest = {
  instanceId: string
  connectionId: string
  policyId: HostingPolicyId
  supplierSelection: typeof HOSTING_SUPPLIER_SELECTION
  standardInstance: typeof STANDARD_INSTANCE
  goldenImage: string
  lifecycle: 'running' | 'stopped'
  renderedAt: string
  idempotencyKey: string
}

const instanceIdFrom = (payload: Record<string, unknown>): string => {
  const raw = typeof payload.instanceId === 'string' ? payload.instanceId : ''
  const cleaned = raw.replace(/[^a-zA-Z0-9-_]/g, '')
  if (!cleaned) throw new Error('hosting execute requires payload.instanceId')
  return cleaned
}

const policyIdFrom = (payload: Record<string, unknown>): HostingPolicyId => {
  const raw = typeof payload.policyId === 'string' ? payload.policyId : 'managed'
  if (raw !== 'lite' && raw !== 'unmanaged' && raw !== 'managed')
    throw new Error(`unknown hosting policy: ${raw}`)
  return raw
}

const renderCompose = (manifest: InstanceManifest): string =>
  [
    '# Rendered by the Renegade local hosting sink (proof adapter — no real VPS).',
    `x-instance: ${manifest.instanceId}`,
    `x-policy: ${manifest.policyId}`,
    'services:',
    '  app:',
    `    image: renegade/golden:${GOLDEN_IMAGE.id}`,
    '    restart: unless-stopped',
    '    env_file: .env',
    '    deploy:',
    '      resources:',
    '        limits:',
    `          cpus: "${STANDARD_INSTANCE.vcpus}"`,
    `          memory: ${STANDARD_INSTANCE.memoryGb}G`,
    '  db:',
    '    image: postgres:16-alpine',
    '    restart: unless-stopped',
    '    volumes:',
    '      - db-data:/var/lib/postgresql/data',
    'volumes:',
    '  db-data:',
    '',
  ].join('\n')

const renderEnv = (manifest: InstanceManifest): string =>
  [
    '# Per-instance values rendered at provision time by the local sink.',
    '# Secrets are placeholders here: a live provision generates real',
    '# per-instance secrets on first boot and never reuses golden-image values.',
    `RENEGADE_INSTANCE_ID=${manifest.instanceId}`,
    `RENEGADE_HOSTING_POLICY=${manifest.policyId}`,
    `RENEGADE_GOLDEN_IMAGE=${GOLDEN_IMAGE.id}`,
    'POSTGRES_PASSWORD=__generated-on-first-boot__',
    '',
  ].join('\n')

export function createLocalHostingSinkAdapter(config: LocalHostingSinkConfig): ProviderAdapter {
  const provisionedByConnection = new Map<string, Set<string>>()
  const instanceDir = (instanceId: string) => join(config.targetDir, instanceId)
  const manifestPath = (instanceId: string) => join(instanceDir(instanceId), 'instance.json')

  const requireConnection = (connection: ConnectionRecord) => {
    if (connection.providerKey !== HOSTING_PROVIDER_KEY)
      throw new Error(
        `connection providerKey ${connection.providerKey} does not match ${HOSTING_PROVIDER_KEY}`,
      )
  }

  const probeTargetDir = async () => {
    await mkdir(config.targetDir, { recursive: true })
    const probePath = join(config.targetDir, '.probe')
    await writeFile(probePath, 'ok', 'utf8')
    await rm(probePath, { force: true })
    const info = await stat(config.targetDir)
    if (!info.isDirectory())
      throw new Error(`hosting target ${config.targetDir} is not a directory`)
  }

  return {
    contract: hostingProviderContract,
    async test(connection) {
      requireConnection(connection)
      // A genuine probe of the local connection config: the target directory
      // must exist (or be creatable) and be writable. A broken config throws
      // here and the caller normalizes it — test() never fakes a pass.
      await probeTargetDir()
      return {
        capabilities: hostingProviderContract.provides.map((key) => ({
          key,
          support: 'supported' as const,
          observedAt: new Date().toISOString(),
        })),
      }
    },
    async execute({ capability, payload, idempotencyKey }, connection) {
      requireConnection(connection)
      const instanceId = instanceIdFrom(payload)
      if (capability === 'hosting.instance.provision') {
        const policy = hostingPolicyById(policyIdFrom(payload))
        const manifest: InstanceManifest = {
          instanceId,
          connectionId: connection.id,
          policyId: policy.id,
          supplierSelection: HOSTING_SUPPLIER_SELECTION,
          standardInstance: STANDARD_INSTANCE,
          goldenImage: GOLDEN_IMAGE.id,
          lifecycle: 'running',
          renderedAt: new Date().toISOString(),
          idempotencyKey,
        }
        await mkdir(instanceDir(instanceId), { recursive: true })
        await writeFile(
          join(instanceDir(instanceId), 'docker-compose.yml'),
          renderCompose(manifest),
        )
        await writeFile(join(instanceDir(instanceId), '.env'), renderEnv(manifest))
        await writeFile(
          join(instanceDir(instanceId), 'policy.json'),
          `${JSON.stringify(policy, null, 2)}\n`,
        )
        await writeFile(manifestPath(instanceId), `${JSON.stringify(manifest, null, 2)}\n`)
        const owned = provisionedByConnection.get(connection.id) ?? new Set<string>()
        owned.add(instanceId)
        provisionedByConnection.set(connection.id, owned)
        return {
          providerRef: `local-sink:${instanceId}`,
          status: 'provisioned',
          rawStatus: 'local-sink-provisioned',
          observedAt: new Date().toISOString(),
        }
      }
      if (capability === 'hosting.instance.lifecycle') {
        const action = typeof payload.action === 'string' ? payload.action : ''
        if (action !== 'start' && action !== 'stop')
          throw new Error('hosting.instance.lifecycle requires payload.action of start or stop')
        let manifest: InstanceManifest
        try {
          manifest = JSON.parse(
            await readFile(manifestPath(instanceId), 'utf8'),
          ) as InstanceManifest
        } catch {
          throw new Error(`no local-sink instance rendered for ${instanceId}`)
        }
        manifest.lifecycle = action === 'start' ? 'running' : 'stopped'
        await writeFile(manifestPath(instanceId), `${JSON.stringify(manifest, null, 2)}\n`)
        return {
          providerRef: `local-sink:${instanceId}`,
          status: manifest.lifecycle,
          rawStatus: `local-sink-${manifest.lifecycle}`,
          observedAt: new Date().toISOString(),
        }
      }
      throw new Error(`unsupported hosting capability: ${capability}`)
    },
    async revoke(connection) {
      requireConnection(connection)
      // Real local revoke: delete every rendered instance this connection
      // provisioned. Canonical records (the receipts already returned) are
      // preserved by the caller, per the contract's disconnect settings.
      const owned = provisionedByConnection.get(connection.id) ?? new Set<string>()
      for (const instanceId of owned) {
        await rm(instanceDir(instanceId), { recursive: true, force: true })
      }
      provisionedByConnection.delete(connection.id)
    },
  }
}
