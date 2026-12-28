import { strict as assert } from 'node:assert'
import {
  readRequiredEntitlement as read,
  membershipAccessState as state,
} from '../../../src/modules/app-builder/native-entitlement-policy.ts'
assert.deepEqual(read({ resource: 'article:abc', capability: 'read', scope: 'member' }), {
  resource: 'article:abc',
  capability: 'read',
  scope: 'member',
})
assert.deepEqual(
  read({ resource: 'article:abc', capability: 'read', scope: null, evidence: { secret: true } }),
  { resource: 'article:abc', capability: 'read' },
)
for (const x of [
  null,
  [],
  {},
  { resource: 'x', capability: '' },
  { resource: ' x', capability: 'read' },
  { resource: 'x', capability: 'read', scope: 42 },
  { resource: 'x', capability: 'read', scope: '' },
  { resource: 'x', capability: 'read', scope: '\u0000' },
])
  assert.equal(read(x), null)
assert.equal(state(0, true), 'unknown')
assert.equal(state(0, false), 'no-effective-access')
assert.equal(state(1, true), 'effective-access')
console.log('13 native entitlement policy assertions passed; no DB/API acceptance implied.')
