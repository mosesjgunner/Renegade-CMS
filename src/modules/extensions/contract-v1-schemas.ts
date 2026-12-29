import { CAPABILITY_KEYS, EXTENSION_CONTRACT_VERSION } from './contracts'
import {
  DESCRIPTOR_KIND_V1,
  EXTENSION_ERROR_CODES_V1,
  EXTENSION_PROTOCOL_MAJOR_V1,
  GRANT_CATALOGUE_V1,
  LIFECYCLE_STATES_V1,
  UI_PRIMITIVES_V1,
} from './contract-v1'

/**
 * EXTENSION-PRO A01 — JSON Schema (draft 2020-12) forms of the frozen v1
 * contract. These objects are the single source the A01 handoff schemas are
 * generated from; the runtime validators in contract-v1.ts enforce the same
 * shapes plus the cross-field rules JSON Schema cannot express (versions
 * block vs manifest agreement, set-level dependency semantics, grant
 * declaration checks).
 */

const PLUGIN_KEY_PATTERN = '^[a-z0-9]+(?:-[a-z0-9]+)*(?:\\.[a-z0-9]+(?:-[a-z0-9]+)*)+$'
const LOCAL_NAME_PATTERN = '^[a-z0-9]+(?:-[a-z0-9]+)*(?:\\.[a-z0-9]+(?:-[a-z0-9]+)*)*$'
const DIGEST_PATTERN = '^sha256:[0-9a-f]{64}$'
const SEMVER_PATTERN =
  '^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$'

export const VIEW_NODE_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/view-node.schema.json',
  title: 'Renegade extension v1 view node',
  type: 'object',
  required: ['primitive', 'props'],
  additionalProperties: false,
  properties: {
    primitive: { enum: [...UI_PRIMITIVES_V1] },
    props: { type: 'object' },
    children: { type: 'array', items: { $ref: '#' }, maxItems: 64 },
  },
} as const

export const CONTRIBUTION_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/contribution.schema.json',
  title: 'Renegade extension v1 contribution',
  type: 'object',
  required: ['id', 'surface', 'label', 'requiredGrants', 'propsVersion', 'view'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: PLUGIN_KEY_PATTERN },
    surface: { enum: ['admin', 'account', 'public'] },
    label: { type: 'string', minLength: 1, maxLength: 200 },
    requiredGrants: { type: 'array', items: { type: 'string', pattern: LOCAL_NAME_PATTERN } },
    propsVersion: { type: 'integer', minimum: 1 },
    view: { $ref: 'view-node.schema.json' },
  },
} as const

export const MANIFEST_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/extension-manifest.schema.json',
  title: 'Renegade ExtensionManifest (contract v1)',
  type: 'object',
  required: [
    'key',
    'version',
    'family',
    'compatibleCore',
    'compatibleSchema',
    'dependencies',
    'conflicts',
    'provides',
    'requires',
    'permissions',
    'configSchema',
    'migrations',
    'failureMode',
    'dataOwner',
    'exportOwner',
    'retention',
    'uninstall',
    'budget',
  ],
  properties: {
    contractVersion: { const: EXTENSION_CONTRACT_VERSION },
    key: { type: 'string', pattern: PLUGIN_KEY_PATTERN },
    version: { type: 'string', pattern: SEMVER_PATTERN },
    family: { enum: ['module', 'theme', 'provider', 'trusted-plugin'] },
    compatibleCore: { type: 'string', minLength: 1 },
    compatibleSchema: { type: 'string', minLength: 1 },
    dependencies: { type: 'array', items: { type: 'string', pattern: PLUGIN_KEY_PATTERN } },
    conflicts: { type: 'array', items: { type: 'string', pattern: PLUGIN_KEY_PATTERN } },
    provides: { type: 'array', items: { enum: [...CAPABILITY_KEYS] } },
    requires: { type: 'array', items: { enum: [...CAPABILITY_KEYS] } },
    permissions: { type: 'array', items: { type: 'string', pattern: LOCAL_NAME_PATTERN } },
    configSchema: {
      type: 'object',
      required: ['version', 'jsonSchema'],
      properties: {
        version: { type: 'integer', minimum: 1 },
        jsonSchema: { type: 'object' },
      },
    },
    migrations: {
      type: 'object',
      required: ['owner', 'versions'],
      properties: {
        owner: { type: 'string' },
        versions: { type: 'array', items: { type: 'string' } },
      },
    },
    failureMode: { enum: ['fail-closed', 'degraded', 'disabled'] },
    dataOwner: { type: 'string' },
    exportOwner: { type: 'string' },
    retention: { enum: ['shared-policy-required', 'module-owned'] },
    uninstall: { enum: ['retain', 'archive', 'export', 'delete-confirmed'] },
    budget: {
      type: 'object',
      required: [
        'baseline',
        'peak',
        'separateWorker',
        'externalProvider',
        'concurrency',
        'degradedMode',
      ],
      properties: {
        baseline: { type: 'string', minLength: 1, maxLength: 200 },
        peak: { type: 'string', minLength: 1, maxLength: 200 },
        separateWorker: { type: 'boolean' },
        externalProvider: { type: 'boolean' },
        concurrency: { type: 'integer', minimum: 1, maximum: 64 },
        degradedMode: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
} as const

/**
 * A08-fix amendment: the additive descriptor declarations. Workflow
 * bindings and agent tools are declared in the descriptor (reviewed,
 * digest-bound data) so packages can surface them; the runtime
 * validators in contract-v1.ts enforce the same shapes plus the
 * cross-field rules (declared commands/grants) JSON Schema cannot
 * express.
 */
export const WORKFLOW_BINDING_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/workflow-binding.schema.json',
  title: 'Renegade extension v1 workflow binding declaration',
  type: 'object',
  required: [
    'id',
    'label',
    'trigger',
    'action',
    'grants',
    'inputFields',
    'quotaPerMinute',
    'timeoutMs',
    'retry',
    'notifyOnComplete',
  ],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: PLUGIN_KEY_PATTERN },
    label: { type: 'string', minLength: 1, maxLength: 200 },
    trigger: {
      type: 'object',
      required: ['kind'],
      additionalProperties: false,
      properties: {
        kind: { enum: ['event', 'schedule', 'manual'] },
        event: { type: 'string', pattern: LOCAL_NAME_PATTERN },
        cron: { type: 'string', minLength: 1 },
      },
    },
    action: {
      type: 'object',
      required: ['kind'],
      additionalProperties: false,
      properties: {
        kind: { enum: ['tool', 'command', 'notification'] },
        tool: { type: 'string', pattern: LOCAL_NAME_PATTERN },
        command: { type: 'string', pattern: LOCAL_NAME_PATTERN },
      },
    },
    grants: { type: 'array', items: { type: 'string', pattern: LOCAL_NAME_PATTERN } },
    sensitive: { type: 'boolean' },
    inputFields: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'type'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' },
          type: { enum: ['text', 'number', 'boolean', 'json'] },
          required: { type: 'boolean' },
          maxLength: { type: 'integer', minimum: 1 },
        },
      },
    },
    quotaPerMinute: { type: 'integer', minimum: 1 },
    timeoutMs: { type: 'integer', minimum: 1 },
    retry: {
      type: 'object',
      required: ['maxAttempts', 'backoffMs'],
      additionalProperties: false,
      properties: {
        maxAttempts: { type: 'integer', minimum: 1 },
        backoffMs: { type: 'integer', minimum: 0 },
      },
    },
    notifyOnComplete: { type: 'boolean' },
  },
} as const

export const TOOL_DECLARATION_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/tool-declaration.schema.json',
  title: 'Renegade extension v1 agent tool declaration',
  type: 'object',
  required: [
    'name',
    'version',
    'input',
    'output',
    'permission',
    'dataSensitivity',
    'rateLimit',
    'idempotency',
    'approval',
    'timeoutMs',
    'audit',
    'rollback',
    'command',
  ],
  additionalProperties: false,
  properties: {
    name: { type: 'string', pattern: LOCAL_NAME_PATTERN },
    version: { type: 'integer', minimum: 1 },
    input: { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
    output: { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
    permission: { type: 'string', pattern: LOCAL_NAME_PATTERN },
    dataSensitivity: { enum: ['public', 'member', 'staff', 'restricted'] },
    rateLimit: { type: 'string', pattern: '^\\d+/min$' },
    idempotency: { enum: ['required', 'supported', 'none'] },
    approval: { enum: ['never', 'always'] },
    timeoutMs: { type: 'integer', minimum: 1 },
    audit: { const: 'required' },
    rollback: { enum: ['none', 'compensating-action'] },
    capability: { type: 'string' },
    command: { type: 'string', pattern: LOCAL_NAME_PATTERN },
  },
} as const

/**
 * A07-fix amendment: the additive record-definition declaration. A
 * package declares the versioned record definitions its records live
 * under (the A07 CustomRecordDefinition shape); the host registers
 * them into the scoped generic collections and the worker reaches
 * them through the records channel. Absence means the package
 * declares no record definitions — the pre-amendment shape.
 */
export const RECORD_DEFINITION_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/record-definition.schema.json',
  title: 'Renegade extension v1 record definition declaration',
  type: 'object',
  required: ['name', 'version', 'fields', 'grants'],
  additionalProperties: false,
  properties: {
    name: {
      type: 'string',
      pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*(?:\\.[a-z0-9]+(?:-[a-z0-9]+)*)*$',
    },
    version: { type: 'integer', minimum: 1 },
    fields: {
      type: 'array',
      maxItems: 64,
      items: {
        type: 'object',
        required: ['name', 'type'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' },
          type: { enum: ['text', 'number', 'boolean', 'date', 'select', 'json'] },
          required: { type: 'boolean' },
          options: { type: 'array', items: { type: 'string', minLength: 1 } },
        },
      },
    },
    grants: { type: 'array', items: { type: 'string', pattern: LOCAL_NAME_PATTERN } },
    readGrants: { type: 'array', items: { type: 'string', pattern: LOCAL_NAME_PATTERN } },
  },
} as const

export const DESCRIPTOR_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/extension-descriptor.schema.json',
  title: 'Renegade extension descriptor v1',
  type: 'object',
  required: [
    'kind',
    'protocol',
    'plugin',
    'versions',
    'family',
    'publisher',
    'manifest',
    'commands',
    'contributions',
    'propMigrations',
  ],
  additionalProperties: false,
  properties: {
    kind: { const: DESCRIPTOR_KIND_V1 },
    protocol: { const: EXTENSION_PROTOCOL_MAJOR_V1 },
    plugin: { type: 'string', pattern: PLUGIN_KEY_PATTERN },
    versions: {
      type: 'object',
      required: ['release', 'contract', 'sdkRange', 'coreRange', 'schemaRange', 'dataRevision'],
      additionalProperties: false,
      properties: {
        release: { type: 'string', pattern: SEMVER_PATTERN },
        contract: { const: EXTENSION_CONTRACT_VERSION },
        sdkRange: { type: 'string', minLength: 1 },
        coreRange: { type: 'string', minLength: 1 },
        schemaRange: { type: 'string', minLength: 1 },
        dataRevision: { type: 'integer', minimum: 1 },
      },
    },
    family: { enum: ['module', 'theme', 'provider', 'trusted-plugin'] },
    publisher: {
      type: 'object',
      required: ['keyId', 'digest'],
      additionalProperties: false,
      properties: {
        keyId: { type: 'string', minLength: 1 },
        digest: { type: 'string', pattern: DIGEST_PATTERN },
        // A01-fix amendment (B00 gap-01): additive optional signature
        // material, keyed by keyId. Expressible in v1, never required;
        // the digest remains the trust binding (see compatibility
        // policy amendment in handoff/A/A01-fix).
        signature: { type: 'string', minLength: 1, maxLength: 512 },
      },
    },
    manifest: { $ref: 'extension-manifest.schema.json' },
    commands: {
      type: 'array',
      maxItems: 128,
      items: {
        type: 'object',
        required: ['id', 'kind', 'grants', 'idempotency'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', pattern: LOCAL_NAME_PATTERN },
          kind: { enum: ['read', 'command'] },
          grants: { type: 'array', items: { type: 'string', pattern: LOCAL_NAME_PATTERN } },
          idempotency: { enum: ['required', 'supported', 'none'] },
          privileged: { type: 'boolean' },
        },
      },
    },
    contributions: { type: 'array', maxItems: 128, items: { $ref: 'contribution.schema.json' } },
    // A08-fix amendment: additive optional declarations (see the
    // binding/tool schemas above). Absence means the package declares
    // no workflow bindings and no agent tools — the pre-amendment shape.
    workflows: {
      type: 'array',
      maxItems: 32,
      items: { $ref: 'workflow-binding.schema.json' },
    },
    tools: { type: 'array', maxItems: 32, items: { $ref: 'tool-declaration.schema.json' } },
    // A07-fix amendment: additive optional record definitions (see
    // the record-definition schema above). Absence means the package
    // declares no record definitions — the pre-amendment shape.
    records: {
      type: 'array',
      maxItems: 32,
      items: { $ref: 'record-definition.schema.json' },
    },
    propMigrations: {
      type: 'array',
      items: {
        type: 'object',
        required: ['viewId', 'from', 'to', 'steps'],
        additionalProperties: false,
        properties: {
          viewId: { type: 'string', pattern: PLUGIN_KEY_PATTERN },
          from: { type: 'integer', minimum: 1 },
          to: { type: 'integer', minimum: 2 },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              required: ['op'],
              properties: {
                op: { enum: ['rename', 'default', 'drop'] },
                from: { type: 'string' },
                to: { type: 'string' },
                key: { type: 'string' },
                value: {},
              },
            },
          },
        },
      },
    },
  },
} as const

export const HELLO_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/protocol-hello.schema.json',
  title: 'Renegade extension protocol v1 hello',
  type: 'object',
  required: [
    'v',
    'type',
    'plugin',
    'protocolMajors',
    'keyId',
    'digest',
    'release',
    'schemaRange',
    'health',
    'contributions',
  ],
  additionalProperties: false,
  properties: {
    v: { const: EXTENSION_PROTOCOL_MAJOR_V1 },
    type: { const: 'hello' },
    plugin: { type: 'string', pattern: PLUGIN_KEY_PATTERN },
    protocolMajors: { type: 'array', items: { type: 'integer' }, contains: { const: 1 } },
    keyId: { type: 'string', minLength: 1 },
    digest: { type: 'string', pattern: DIGEST_PATTERN },
    release: { type: 'string', pattern: SEMVER_PATTERN },
    schemaRange: { type: 'string', minLength: 1 },
    health: { enum: ['healthy', 'degraded', 'failed'] },
    contributions: { type: 'array', items: { type: 'string', pattern: PLUGIN_KEY_PATTERN } },
  },
} as const

export const DESCRIBE_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/protocol-describe.schema.json',
  title: 'Renegade extension protocol v1 describe',
  type: 'object',
  required: ['v', 'type', 'plugin', 'contributions'],
  additionalProperties: false,
  properties: {
    v: { const: EXTENSION_PROTOCOL_MAJOR_V1 },
    type: { const: 'describe' },
    plugin: { type: 'string', pattern: PLUGIN_KEY_PATTERN },
    contributions: { type: 'array', maxItems: 128, items: { $ref: 'contribution.schema.json' } },
  },
} as const

export const INVOKE_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/protocol-invoke.schema.json',
  title: 'Renegade extension protocol v1 invoke',
  type: 'object',
  required: ['v', 'id', 'plugin', 'site', 'actor', 'action', 'key', 'body'],
  additionalProperties: false,
  properties: {
    v: { const: EXTENSION_PROTOCOL_MAJOR_V1 },
    id: { type: 'string', minLength: 1 },
    plugin: { type: 'string', pattern: PLUGIN_KEY_PATTERN },
    site: { type: 'string', minLength: 1 },
    actor: {
      type: 'object',
      required: ['id', 'grants'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', minLength: 1 },
        grants: { type: 'array', items: { type: 'string', pattern: LOCAL_NAME_PATTERN } },
      },
    },
    action: { type: 'string', pattern: LOCAL_NAME_PATTERN },
    key: { type: 'string', minLength: 1 },
    expectedRevision: { type: 'integer', minimum: 0 },
    body: { type: 'object' },
  },
} as const

export const INVOKE_RESPONSE_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/protocol-invoke-response.schema.json',
  title: 'Renegade extension protocol v1 invoke response',
  type: 'object',
  required: ['v', 'id', 'status'],
  properties: {
    v: { const: EXTENSION_PROTOCOL_MAJOR_V1 },
    id: { type: 'string', minLength: 1 },
    status: {
      enum: ['accepted', 'forbidden', 'invalid', 'conflict', 'unavailable', 'retry_later'],
    },
    operation: { type: 'string' },
    revision: { type: 'integer', minimum: 0 },
    correlationId: { type: 'string' },
    retryAfterSeconds: { type: 'number', minimum: 0 },
  },
} as const

export const READ_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/protocol-read.schema.json',
  title: 'Renegade extension protocol v1 scoped read',
  description:
    'Read actions use scoped cursor pagination and status readback. A read is an invoke whose action names a kind:"read" command; the response page shape below is frozen here.',
  type: 'object',
  required: ['v', 'id', 'status', 'items'],
  properties: {
    v: { const: EXTENSION_PROTOCOL_MAJOR_V1 },
    id: { type: 'string', minLength: 1 },
    status: {
      enum: ['accepted', 'forbidden', 'invalid', 'conflict', 'unavailable', 'retry_later'],
    },
    items: { type: 'array', items: { type: 'object' } },
    nextCursor: { type: ['string', 'null'] },
    revision: { type: 'integer', minimum: 0 },
  },
} as const

export const EVENT_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://renegade.dev/schemas/extension/v1/protocol-event.schema.json',
  title: 'Renegade extension protocol v1 durable event',
  type: 'object',
  required: ['v', 'event', 'site', 'kind', 'aggregate', 'revision', 'body'],
  additionalProperties: false,
  properties: {
    v: { const: EXTENSION_PROTOCOL_MAJOR_V1 },
    event: { type: 'string', minLength: 1 },
    site: { type: 'string', minLength: 1 },
    kind: { type: 'string', pattern: LOCAL_NAME_PATTERN },
    aggregate: { type: 'string', minLength: 1 },
    revision: { type: 'integer', minimum: 1 },
    sequence: { type: 'integer', minimum: 1 },
    body: { type: 'object' },
  },
} as const

export const ERROR_CATALOGUE_V1 = {
  version: 1,
  codes: Object.fromEntries(
    Object.entries(EXTENSION_ERROR_CODES_V1).map(([code, entry]) => [
      code,
      { status: entry.status, retryable: entry.retryable, description: entry.description },
    ]),
  ),
} as const

export const GRANT_CATALOGUE_DOCUMENT_V1 = {
  version: 1,
  note: 'Requests are not grants. A manifest requests catalogue keys (or its own declared command grants); an operator grants them through recorded review. Effective authority is the intersection of deployment policy, current approval, actor, tenant, resource and operation; deny by default.',
  grants: GRANT_CATALOGUE_V1,
} as const

export const LIFECYCLE_DOCUMENT_V1 = {
  version: 1,
  states: [...LIFECYCLE_STATES_V1],
  note: 'Ruling (A01-fix, B00 gap-02): discovered is a derivation-only transient state. It names the moment before evaluation completes; the service never persists or lands a record on it — discover() lands directly on compatible/incompatible, which are the only service landing states. deriveEffectiveStateV1 may return discovered only as a pass-through of a stored intent that predates evaluation (no rule fires); consumers must treat a derived discovered as "not yet evaluated", never as a resting state. Stored intent is never effective state: deriveEffectiveStateV1 in contract-v1.ts is the frozen derivation A02 wires into hydration, reconnect, worker pickup and dispatch.',
} as const

export const CONTRACT_SCHEMAS_V1 = {
  descriptor: DESCRIPTOR_SCHEMA_V1,
  manifest: MANIFEST_SCHEMA_V1,
  contribution: CONTRIBUTION_SCHEMA_V1,
  viewNode: VIEW_NODE_SCHEMA_V1,
  hello: HELLO_SCHEMA_V1,
  describe: DESCRIBE_SCHEMA_V1,
  invoke: INVOKE_SCHEMA_V1,
  invokeResponse: INVOKE_RESPONSE_SCHEMA_V1,
  read: READ_SCHEMA_V1,
  event: EVENT_SCHEMA_V1,
  workflowBinding: WORKFLOW_BINDING_SCHEMA_V1,
  toolDeclaration: TOOL_DECLARATION_SCHEMA_V1,
  recordDefinition: RECORD_DEFINITION_SCHEMA_V1,
} as const
