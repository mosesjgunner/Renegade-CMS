import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  AppSpecSchema,
  readWire,
  canonicalAppJSON,
} from '../../../src/modules/app-builder/contracts.ts'
const expected = {
  'reader-a': '3d4668bb609916852d8fbc7a86a1983407bbd85584c4a89f445c29a5a21d4aa3',
  'staff-b': 'b67902d8e42a6c204741c20afa3f6f459a6f57e457fd3c5ed57f399bc4464ea9',
}
for (const [name, digest] of Object.entries(expected)) {
  const spec = readWire(
    readFileSync(new URL(name + '.json', import.meta.url), 'utf8'),
    AppSpecSchema,
  )
  const actual = createHash('sha256').update(canonicalAppJSON(spec)).digest('hex')
  if (actual !== digest) throw Error('Digest mismatch: ' + name)
  console.log(name + ' PASS ' + actual)
}
