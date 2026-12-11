import { z } from 'zod'
import { MediaWorkflowError } from '../media/workflow'
import { readBoundedUploadBody } from '../media/upload-staging'
import {
  CATALOG_MANIFEST_VERSION,
  catalogAccessPolicies,
  catalogListingPolicies,
  type CatalogManifest,
} from './contracts'
import { MAX_CATALOG_MANIFEST_BYTES, MAX_CATALOG_MANIFEST_WORKS } from './intake-limits'

const shortText = z.string().max(240)
const identifier = shortText.refine((value) => value.trim().length > 0)
const policy = z.string().max(40).optional()
const listingPolicy = z.enum(catalogListingPolicies).optional()
const accessPolicy = z.enum(catalogAccessPolicies).optional()
const work = z.strictObject({
  sourceId: identifier,
  kind: shortText,
  title: identifier,
  slug: shortText.optional(),
  season: z.int().optional(),
  position: z.int().optional(),
  legacyUrl: z.string().max(2048).optional(),
  workRef: z.strictObject({ collection: shortText, id: shortText }).optional(),
  transcript: z
    .string()
    .max(64 * 1024)
    .optional(),
  variants: z.array(z.unknown()).max(20).optional(),
  listingPolicy,
  accessPolicy,
  rightsStatus: policy,
  consentStatus: policy,
  checksum: shortText.optional(),
  roster: z.boolean().optional(),
})
const manifestSchema = z.strictObject({
  formatVersion: z.literal(CATALOG_MANIFEST_VERSION),
  source: identifier,
  series: z
    .array(
      z.strictObject({
        sourceId: identifier,
        title: identifier,
        slug: shortText.optional(),
        description: z.string().max(8192).optional(),
        listingPolicy,
        accessPolicy,
        items: z.array(work).max(MAX_CATALOG_MANIFEST_WORKS),
      }),
    )
    .min(1)
    .max(50),
})

function limitedDepth(value: unknown, depth = 0): boolean {
  if (depth > 12) return false
  if (value === null || typeof value !== 'object') return true
  return Object.values(value).every((child) => limitedDepth(child, depth + 1))
}

export async function readCatalogManifest(request: Request): Promise<CatalogManifest> {
  const bytes = await readBoundedUploadBody(request, MAX_CATALOG_MANIFEST_BYTES)
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new MediaWorkflowError('Choose a valid UTF-8 catalog JSON file.', 400)
  }
  if (!limitedDepth(value))
    throw new MediaWorkflowError('The catalog JSON is nested too deeply.', 400)
  const parsed = manifestSchema.safeParse(value)
  if (!parsed.success)
    throw new MediaWorkflowError(
      'Use a version 1 catalog manifest with a source, series, and work records.',
      400,
    )
  const count = parsed.data.series.reduce((total, series) => total + series.items.length, 0)
  if (count < 1 || count > MAX_CATALOG_MANIFEST_WORKS)
    throw new MediaWorkflowError('The manifest must contain 1 to 500 works.', 400)
  return parsed.data
}
