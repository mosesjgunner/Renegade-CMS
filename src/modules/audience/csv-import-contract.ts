export const MAX_CONTACTS_PER_IMPORT = 100
export const MAX_CONTACT_IMPORT_BYTES = 160 * 1024

export type ContactImportResult = {
  created: number
  existing: number
  suppressed: number
  duplicates: number
}
