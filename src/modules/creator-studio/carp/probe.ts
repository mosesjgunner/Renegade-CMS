/**
 * CARP-05B — browser capability probe.
 *
 * Lifted from the CARP-05A qualification harness
 * (`tests/carp/prototypes/browser-execution/main.js`) into production
 * shape. The probe answers exactly one question for the CARP-01
 * contract: what does this browser CLAIM it can do? Its result feeds
 * `SelectionContext.client.capabilityHint` and nothing else — a hint
 * never authorizes client execution; the contract additionally
 * requires the server-side `verifiedCompatible` and `authorized`
 * facts, which this module cannot and does not supply.
 *
 * Structural types are used for the WebCodecs surface, following the
 * journal-opfs.ts pattern, so the file does not depend on a specific
 * TypeScript DOM lib version.
 */

type ConfigSupport = { supported?: boolean }

type WebCodecsSurface = {
  VideoEncoder?: { isConfigSupported(config: unknown): Promise<ConfigSupport> }
  VideoDecoder?: { isConfigSupported(config: unknown): Promise<ConfigSupport> }
  AudioEncoder?: { isConfigSupported(config: unknown): Promise<ConfigSupport> }
}

export type ProbeConfig = {
  videoEncode?: Record<string, unknown>
  videoDecode?: Record<string, unknown>
  audioEncode?: Record<string, unknown>
}

export type CapabilityProbeResult = {
  /** True only when every supplied config probed as supported. */
  capabilityHint: boolean
  environment: {
    secureContext: boolean
    hasVideoEncoder: boolean
    hasVideoDecoder: boolean
    hasAudioEncoder: boolean
    hasWorker: boolean
    hasOPFS: boolean
    hardwareConcurrency: number | null
  }
  /** Per-config probe outcomes, verbatim (false on any error). */
  supported: Record<string, boolean>
}

const supportedOrFalse = async (check: Promise<ConfigSupport> | undefined): Promise<boolean> => {
  if (!check) return false
  try {
    return (await check).supported === true
  } catch {
    return false
  }
}

/**
 * Probe the given encoder/decoder configs. `surface` defaults to the
 * global scope; tests inject a fake. A config that is not supplied is
 * not probed and does not affect the hint.
 */
export async function probeCapabilities(
  configs: ProbeConfig,
  surface: WebCodecsSurface & {
    isSecureContext?: boolean
    Worker?: unknown
    navigator?: {
      hardwareConcurrency?: number
      storage?: { getDirectory?: unknown }
    }
  } = globalThis as never,
): Promise<CapabilityProbeResult> {
  const nav = surface.navigator
  const supported: Record<string, boolean> = {}
  if (configs.videoEncode) {
    supported.videoEncode = await supportedOrFalse(
      surface.VideoEncoder?.isConfigSupported(configs.videoEncode),
    )
  }
  if (configs.videoDecode) {
    supported.videoDecode = await supportedOrFalse(
      surface.VideoDecoder?.isConfigSupported(configs.videoDecode),
    )
  }
  if (configs.audioEncode) {
    supported.audioEncode = await supportedOrFalse(
      surface.AudioEncoder?.isConfigSupported(configs.audioEncode),
    )
  }
  const probed = Object.values(supported)
  return {
    capabilityHint: probed.length > 0 && probed.every(Boolean),
    environment: {
      secureContext: surface.isSecureContext === true,
      hasVideoEncoder: typeof surface.VideoEncoder !== 'undefined',
      hasVideoDecoder: typeof surface.VideoDecoder !== 'undefined',
      hasAudioEncoder: typeof surface.AudioEncoder !== 'undefined',
      hasWorker: typeof surface.Worker !== 'undefined',
      hasOPFS: typeof nav?.storage?.getDirectory === 'function',
      hardwareConcurrency: nav?.hardwareConcurrency ?? null,
    },
    supported,
  }
}
