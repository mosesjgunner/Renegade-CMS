/**
 * RC4-13 (#78): the three managed-hosting policies as pure configuration on
 * ONE provisioning plane. The governing plan is halfway scope: the policies
 * differ in who operates what — not in separate stacks, separate code paths,
 * or separate billing systems. This module is configuration only: no Payload
 * collection, no migration, no runtime state.
 */

export type HostingPolicyId = 'lite' | 'unmanaged' | 'managed'

export type HostingRootPosture = 'not-applicable' | 'available-not-needed' | 'available'

export type HostingPolicy = {
  id: HostingPolicyId
  label: string
  summary: string
  /** What the Renegade operator does for the customer under this policy. */
  operatorManages: readonly string[]
  /** What stays the customer's own responsibility under this policy. */
  customerManages: readonly string[]
  rootPosture: HostingRootPosture
  rootNote: string
  /** Reference to the published support-boundary text (the runbook section). */
  supportBoundaryRef: string
  supportBoundarySummary: string
}

export const HOSTING_SUPPORT_BOUNDARY_REF = 'docs/HOSTING_OPERATIONS.md#support-boundary'

export const HOSTING_POLICIES: readonly HostingPolicy[] = [
  {
    id: 'lite',
    label: 'Lite',
    summary:
      'Free shared tier: a deeply limited starting taste — basically a blog and a shop — on shared operator infrastructure.',
    operatorManages: [
      'the shared host, its updates and its security patches',
      'the golden image and the standard runtime',
      'backups of the shared host',
      'uptime of the shared plane',
    ],
    customerManages: [
      'their content, products and audience',
      'their own domain, if they bring one',
    ],
    rootPosture: 'not-applicable',
    rootNote: 'Shared tier: no per-customer machine exists, so there is no root to hand over.',
    supportBoundaryRef: HOSTING_SUPPORT_BOUNDARY_REF,
    supportBoundarySummary:
      'Best-effort help inside the published boundary; the boundary is a floor, not a wall — crossings are counted, not refused.',
  },
  {
    id: 'unmanaged',
    label: 'Unmanaged',
    summary:
      'The quiet rung: the customer gets the standard VPS with the golden image installed and then runs it themselves.',
    operatorManages: [
      'provisioning the standard instance from the golden image',
      'the handover itself',
    ],
    customerManages: [
      'operating system updates and security patches',
      'the Renegade install and its updates',
      'backups, monitoring and recovery',
      'everything after handover',
    ],
    rootPosture: 'available',
    rootNote: 'Root is the customer’s from handover; the operator keeps no standing access.',
    supportBoundaryRef: HOSTING_SUPPORT_BOUNDARY_REF,
    supportBoundarySummary:
      'Support covers provisioning and handover defects. Anything beyond that is a counted boundary crossing, offered as help — never as an obligation.',
  },
  {
    id: 'managed',
    label: 'Managed',
    summary: 'The full operated layer: Renegade runs the machine so the customer runs their site.',
    operatorManages: [
      'provisioning and the golden image',
      'operating system updates and security patches',
      'Renegade updates',
      'backups and restore',
      'monitoring and first-response incident handling',
      'the email/AI plumbing that ships with the operated layer',
    ],
    customerManages: ['their content, products, audience and business decisions'],
    rootPosture: 'available-not-needed',
    rootNote:
      'Root is available to the customer on request but never needed for normal use; handing root over does not move the operator’s duties unless the customer changes managed components.',
    supportBoundaryRef: HOSTING_SUPPORT_BOUNDARY_REF,
    supportBoundarySummary:
      'Support covers the operated layer end to end. Help outside it is a counted boundary crossing — the floor-not-wall rule applies to every policy.',
  },
]

export const hostingPolicyById = (id: HostingPolicyId): HostingPolicy => {
  const policy = HOSTING_POLICIES.find((candidate) => candidate.id === id)
  if (!policy) throw new Error(`unknown hosting policy: ${id}`)
  return policy
}
