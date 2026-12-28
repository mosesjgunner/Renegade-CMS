import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

import { jwtVerify } from 'jose'

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import type { Payload } from 'payload'

import { loadConfig, type AppConfig } from '../core/config'
import { migrations } from '../../migrations'
import { buildClaimUrl } from './claim-handoff'
import { createPasskeySession } from './passkey-auth'
import { requireAdminUser } from './passkey-auth'
import {
  provisionOnboardingSite,
  validateOnboardingInput,
  type OnboardingInput,
} from './onboarding'

const bootstrapLifetimeMs = 15 * 60 * 1000
const recoveryCodeCount = 10

type SqlClient = {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<{ rowCount?: number | null; rows: T[] }>
  release: () => void
}

type SqlPool = {
  connect: () => Promise<SqlClient>
  query: SqlClient['query']
}

type InstallationRow = {
  state: 'incomplete' | 'installing' | 'complete'
  bootstrap_token_hash: string | null
  bootstrap_expires_at: Date | null
  registration_challenge: string | null
  registration_email: string | null
  registration_session_hash: string | null
}

const authChallengeLifetimeMs = 5 * 60 * 1000
const authWindowMs = 10 * 60 * 1000
const authWindowAttempts = 10

export type InstallationStatus = {
  state: 'incomplete' | 'installing' | 'complete' | 'expired'
  ownerEmail?: string
  /**
   * The fragment claim URL for the bootstrap token — present ONLY on the
   * call that actually minted the token. The raw token is never stored
   * (only its HMAC hash), so a later call cannot rebuild the URL; callers
   * that did not mint must not fabricate one. This is what lets the
   * installer's completion step (the `mint-bootstrap` CLI) print a real
   * claim link on a fresh install through this same code path the /setup
   * page uses, instead of depending on a first page visit.
   */
  claimUrl?: string
}

export type InstallationReadiness = {
  ready: boolean
  database: 'connected' | 'disconnected'
  migrationState: 'applied' | 'pending' | 'uninitialized'
  appliedMigrations: number
  totalMigrations: number
  pendingMigrations: string[]
  installationState: 'uninitialized' | 'incomplete' | 'installing' | 'complete' | 'expired'
  recoveryAction?: string
}

export class InstallationError extends Error {
  constructor(
    readonly code:
      | 'INSTALLATION_COMPLETE'
      | 'INSTALLATION_EXPIRED'
      | 'INSTALLATION_IN_PROGRESS'
      | 'INSTALLATION_INVALID'
      | 'INSTALLATION_TOKEN_INVALID',
    message: string,
  ) {
    super(message)
    this.name = 'InstallationError'
  }
}

export async function getInstallationReadiness(
  payload: Payload,
  config?: AppConfig,
): Promise<InstallationReadiness> {
  let pool: SqlPool
  try {
    pool = getPool(payload)
  } catch {
    return {
      ready: false,
      database: 'disconnected',
      migrationState: 'uninitialized',
      appliedMigrations: 0,
      totalMigrations: migrations.length,
      pendingMigrations: migrations.map((m) => m.name),
      installationState: 'uninitialized',
      recoveryAction: 'Start PostgreSQL and verify DATABASE_URL in .env.',
    }
  }

  try {
    await pool.query('SELECT 1')
  } catch {
    return {
      ready: false,
      database: 'disconnected',
      migrationState: 'uninitialized',
      appliedMigrations: 0,
      totalMigrations: migrations.length,
      pendingMigrations: migrations.map((m) => m.name),
      installationState: 'uninitialized',
      recoveryAction:
        'PostgreSQL is unavailable. Start container with "docker compose up -d" and verify DATABASE_URL.',
    }
  }

  try {
    const tableRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'payload_migrations'`,
    )
    if (!tableRes.rows.length) {
      return {
        ready: false,
        database: 'connected',
        migrationState: 'uninitialized',
        appliedMigrations: 0,
        totalMigrations: migrations.length,
        pendingMigrations: migrations.map((m) => m.name),
        installationState: 'uninitialized',
        recoveryAction: 'Run "npm run db:migrate" to apply schema migrations.',
      }
    }

    const appliedRes = await pool.query<{ name: string }>(
      'SELECT name FROM payload_migrations ORDER BY name',
    )
    const appliedNames = new Set(appliedRes.rows.map((row) => row.name))
    const pending = migrations.filter((m) => !appliedNames.has(m.name)).map((m) => m.name)

    if (pending.length > 0) {
      return {
        ready: false,
        database: 'connected',
        migrationState: 'pending',
        appliedMigrations: appliedNames.size,
        totalMigrations: migrations.length,
        pendingMigrations: pending,
        installationState: 'uninitialized',
        recoveryAction: `Run "npm run db:migrate" to apply ${pending.length} pending migration(s).`,
      }
    }

    const installTableRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'installation_state'`,
    )
    if (!installTableRes.rows.length) {
      return {
        ready: false,
        database: 'connected',
        migrationState: 'uninitialized',
        appliedMigrations: appliedNames.size,
        totalMigrations: migrations.length,
        pendingMigrations: ['installation_state'],
        installationState: 'uninitialized',
        recoveryAction: 'Run "npm run db:migrate" to create installation tables.',
      }
    }

    const stateRow = await getState(pool)
    let installState: InstallationReadiness['installationState'] = 'incomplete'
    if (!stateRow) {
      installState = 'incomplete'
    } else if (stateRow.state === 'complete') {
      installState = 'complete'
    } else if (
      stateRow.state === 'incomplete' &&
      (!stateRow.bootstrap_expires_at || stateRow.bootstrap_expires_at <= new Date())
    ) {
      installState = 'expired'
    } else {
      installState = stateRow.state
    }

    let recoveryAction: string | undefined
    if (installState === 'complete') {
      recoveryAction = 'Installation is already complete. Sign in at /login.'
    } else if (installState === 'expired') {
      recoveryAction = 'Bootstrap token expired. Run "npm run installation:recover" locally.'
    }

    return {
      ready: true,
      database: 'connected',
      migrationState: 'applied',
      appliedMigrations: appliedNames.size,
      totalMigrations: migrations.length,
      pendingMigrations: [],
      installationState: installState,
      recoveryAction,
    }
  } catch (error) {
    return {
      ready: false,
      database: 'connected',
      migrationState: 'uninitialized',
      appliedMigrations: 0,
      totalMigrations: migrations.length,
      pendingMigrations: migrations.map((m) => m.name),
      installationState: 'uninitialized',
      recoveryAction: 'Database error occurred. Verify schema integrity with "npm run db:status".',
    }
  }
}

export async function ensureBootstrap(
  payload: Payload,
  config: AppConfig,
): Promise<InstallationStatus> {
  const pool = getPool(payload)
  const existing = await getState(pool)
  if (existing) return toStatus(existing)

  const token = createBootstrapToken()
  let claimUrl: string | undefined
  try {
    await pool.query(
      `INSERT INTO installation_state (singleton, state, bootstrap_token_hash, bootstrap_expires_at)
       VALUES (true, 'incomplete', $1, $2)`,
      [hashValue(token, config.payloadSecret), new Date(Date.now() + bootstrapLifetimeMs)],
    )
    announceBootstrapToken(token, config.appUrl)
    // Only the minting call knows the raw token, so only it can hand out
    // the claim URL. The insert above is the single claim on the singleton
    // row: a racing caller loses the insert and returns no URL.
    claimUrl = buildClaimUrl(config.appUrl, token)
  } catch {
    // Another application process created the singleton row. Its token is the only valid one.
  }

  const state = await getState(pool)
  if (!state)
    throw new InstallationError('INSTALLATION_INVALID', 'Installation state is unavailable.')
  const status = toStatus(state)
  return claimUrl && status.state === 'incomplete' ? { ...status, claimUrl } : status
}

export async function beginPasskeyRegistration(
  payload: Payload,
  config: AppConfig,
  input: { email: string; token: string; enrollmentToken?: string },
) {
  const email = validateOwnerEmail(input.email, config.ownerEmail)
  const pool = getPool(payload)
  const existing = await getState(pool)
  if (existing?.state === 'installing') {
    return resumePasskeyRegistration(pool, config, existing, email, input.enrollmentToken)
  }
  const state = await getRequiredOpenState(pool, config, input.token)
  const options = await registrationOptions(config, email)

  const enrollmentToken = createBootstrapToken()
  const updated = await pool.query(
    `UPDATE installation_state
     SET state = 'installing', bootstrap_token_hash = NULL, registration_challenge = $1,
         registration_email = $2, registration_session_hash = $3, updated_at = now()
   WHERE singleton = true AND state = 'incomplete' AND bootstrap_token_hash = $4`,
    [
      options.challenge,
      email,
      hashValue(enrollmentToken, config.payloadSecret),
      state.bootstrap_token_hash,
    ],
  )
  if (!updated.rowCount) {
    throw new InstallationError(
      'INSTALLATION_IN_PROGRESS',
      'Setup requires local operator recovery.',
    )
  }
  return { enrollmentToken, options }
}

/**
 * Resume an enrollment that already consumed its bootstrap token.
 *
 * The browser that began enrollment holds the enrollment session in an
 * HttpOnly cookie. Presenting it proves this is the same operator returning —
 * most often after cancelling the passkey prompt, which must never strand
 * setup (acceptance contract: a cancelled prompt cannot permanently strand
 * ownership). The challenge and enrollment session rotate on every resume;
 * the bootstrap token is never restored, and a completed installation can
 * never be reached from here.
 */
async function resumePasskeyRegistration(
  pool: SqlPool,
  config: AppConfig,
  state: InstallationRow,
  email: string,
  enrollmentToken: string | undefined,
) {
  if (
    !enrollmentToken ||
    !state.registration_session_hash ||
    !safeEqual(hashValue(enrollmentToken, config.payloadSecret), state.registration_session_hash)
  ) {
    throw new InstallationError(
      'INSTALLATION_IN_PROGRESS',
      'Setup is already in progress in another browser session. If that session is lost, run local operator recovery.',
    )
  }
  if (!state.bootstrap_expires_at || state.bootstrap_expires_at.getTime() <= Date.now()) {
    throw new InstallationError(
      'INSTALLATION_EXPIRED',
      'The enrollment session expired. Run local recovery.',
    )
  }
  if (state.registration_email !== email) {
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'The owner email does not match the enrollment in progress.',
    )
  }
  const options = await registrationOptions(config, email)
  const nextEnrollmentToken = createBootstrapToken()
  const updated = await pool.query(
    `UPDATE installation_state
     SET registration_challenge = $1, registration_session_hash = $2,
         bootstrap_expires_at = $3, updated_at = now()
     WHERE singleton = true AND state = 'installing' AND registration_session_hash = $4`,
    [
      options.challenge,
      hashValue(nextEnrollmentToken, config.payloadSecret),
      new Date(Date.now() + bootstrapLifetimeMs),
      state.registration_session_hash,
    ],
  )
  if (!updated.rowCount) {
    throw new InstallationError(
      'INSTALLATION_IN_PROGRESS',
      'Setup is already in progress in another browser session. If that session is lost, run local operator recovery.',
    )
  }
  return { enrollmentToken: nextEnrollmentToken, options }
}

async function registrationOptions(config: AppConfig, email: string) {
  const origin = new URL(config.appUrl)
  return generateRegistrationOptions({
    rpID: origin.hostname,
    rpName: 'Renegade CMS',
    userID: Buffer.from(randomUUID()),
    userName: email,
    userDisplayName: email,
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })
}

export async function completeInstallation(
  payload: Payload,
  config: AppConfig,
  input: {
    credential: RegistrationResponseJSON
    enrollmentToken: string
    onboarding: OnboardingInput
  },
): Promise<{
  recoveryCodes: string[]
  session: { expirationSeconds: number; sessionId: string; token: string }
  onboarding: {
    publicUrl: string
    adminUrl: string
    configuredCapabilities: string[]
    needsConfiguration: string[]
    availableLater: string[]
    systemHealth: string
  }
}> {
  const pool = getPool(payload)
  const state = await getRequiredEnrollmentState(pool, config, input.enrollmentToken)
  if (!state.registration_challenge || !state.registration_email) {
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'Start passkey enrollment before completing setup.',
    )
  }

  const origin = new URL(config.appUrl)
  const verification = await verifyRegistrationResponse({
    response: input.credential,
    expectedChallenge: state.registration_challenge,
    expectedOrigin: config.appUrl,
    expectedRPID: origin.hostname,
    requireUserVerification: true,
  }).catch(() => {
    throw new InstallationError('INSTALLATION_INVALID', 'Passkey enrollment could not be verified.')
  })
  if (!verification.verified) {
    throw new InstallationError('INSTALLATION_INVALID', 'Passkey enrollment could not be verified.')
  }

  const onboarding = validateOnboardingInput(input.onboarding)
  const provisioned = await provisionOnboardingSite(payload, state.registration_email, onboarding)
  const recoveryCodes = createRecoveryCodes()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const locked = await client.query<InstallationRow>(
      `SELECT state, bootstrap_token_hash, bootstrap_expires_at, registration_challenge,
              registration_email, registration_session_hash
       FROM installation_state WHERE singleton = true FOR UPDATE`,
    )
    const current = locked.rows[0]
    assertEnrollmentState(current, config, input.enrollmentToken)
    if (
      current.registration_challenge !== state.registration_challenge ||
      current.registration_email !== state.registration_email
    ) {
      throw new InstallationError(
        'INSTALLATION_IN_PROGRESS',
        'A newer enrollment request must be completed.',
      )
    }

    const owner = await client.query<{ id: string }>(
      `INSERT INTO users (email, role, member_id, is_global_owner) VALUES ($1, 'owner', $2, true) RETURNING id`,
      [current.registration_email, provisioned.member?.id ?? null],
    )
    const ownerId = owner.rows[0]?.id
    if (!ownerId)
      throw new InstallationError('INSTALLATION_INVALID', 'Owner creation did not return an ID.')

    await client.query(
      `INSERT INTO passkeys (user_id, credential_id, public_key, counter, device_type, backed_up, name, transports)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        ownerId,
        verification.registrationInfo.credential.id,
        Buffer.from(verification.registrationInfo.credential.publicKey).toString('base64url'),
        verification.registrationInfo.credential.counter,
        verification.registrationInfo.credentialDeviceType,
        verification.registrationInfo.credentialBackedUp,
        'Initial passkey',
        JSON.stringify(input.credential.response.transports ?? []),
      ],
    )
    for (const recoveryCode of recoveryCodes) {
      await client.query(`INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [
        ownerId,
        hashValue(recoveryCode, config.payloadSecret),
      ])
    }
    await client.query(
      `UPDATE installation_state
       SET state = 'complete', bootstrap_token_hash = NULL, bootstrap_expires_at = NULL,
           registration_challenge = NULL, registration_email = NULL, registration_session_hash = NULL,
           owner_user_id = $1,
           completed_at = now(), updated_at = now()
       WHERE singleton = true`,
      [ownerId],
    )
    await client.query('COMMIT')
    const session = await createAdminSession(payload, config, {
      email: current.registration_email,
      id: ownerId,
    })
    await audit(payload, ownerId, 'installation.completed')
    return {
      recoveryCodes,
      session,
      onboarding: {
        publicUrl: onboarding.primaryUrl,
        adminUrl: new URL('/admin', onboarding.primaryUrl).toString(),
        ...(provisioned.podcastShow ? { studioUrl: provisioned.podcastShow.studioUrl } : {}),
        configuredCapabilities: provisioned.configuredCapabilities,
        needsConfiguration: onboarding.optionalConnections,
        availableLater: ['email', 'ai', 'social', 'commerce', 'analytics', 'networking'].filter(
          (key) =>
            !onboarding.optionalConnections.includes(
              key as OnboardingInput['optionalConnections'][number],
            ),
        ),
        systemHealth:
          onboarding.featureProfile === 'Lean'
            ? 'Core publishing is ready. Worker-heavy optional features remain deferred.'
            : 'Core publishing and the standard operations profile are ready.',
      },
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function rotateBootstrapToken(payload: Payload, config: AppConfig): Promise<void> {
  const pool = getPool(payload)
  const existing = await getState(pool)
  if (!existing) {
    await ensureBootstrap(payload, config)
    return
  }
  if (existing.state === 'complete') {
    throw new InstallationError(
      'INSTALLATION_COMPLETE',
      'Completed installations cannot reopen setup.',
    )
  }
  const token = createBootstrapToken()
  await pool.query(
    `UPDATE installation_state
     SET state = 'incomplete', bootstrap_token_hash = $1, bootstrap_expires_at = $2,
       registration_challenge = NULL, registration_email = NULL, registration_session_hash = NULL,
       updated_at = now()
     WHERE singleton = true`,
    [hashValue(token, config.payloadSecret), new Date(Date.now() + bootstrapLifetimeMs)],
  )
  announceBootstrapToken(token, config.appUrl)
}

/**
 * In-product recovery-kit rotation for the signed-in installation owner.
 *
 * Setup completion returns recovery codes exactly once; an owner who loses
 * that response (refresh, closed tab, lost network) must be able to obtain a
 * fresh set without server access and without reopening public setup. The
 * previous unused codes are invalidated in the same transaction, other admin
 * sessions are revoked, and the current session survives so the owner can
 * save the new kit. The local CLI rotation in owner-recovery.ts remains the
 * path for an owner who cannot sign in at all.
 */
export async function rotateOwnRecoveryCodes(
  payload: Payload,
  config: AppConfig,
  headers: Headers,
): Promise<{ recoveryCodes: string[] }> {
  const user = await requireAdminUser(payload, config.payloadSecret, headers)
  if (user.role !== 'owner') {
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'Only the installation owner can rotate recovery codes.',
    )
  }
  const pool = getPool(payload)
  const sessionId = await sessionIdFromHeaders(headers, config.payloadSecret)
  const recoveryCodes = createRecoveryCodes()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const owner = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND role = 'owner' FOR UPDATE`,
      [user.id],
    )
    if (!owner.rows[0]) {
      throw new InstallationError(
        'INSTALLATION_INVALID',
        'Only the installation owner can rotate recovery codes.',
      )
    }
    await client.query(
      `UPDATE recovery_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
      [user.id],
    )
    for (const recoveryCode of recoveryCodes) {
      await client.query(`INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [
        user.id,
        hashValue(recoveryCode, config.payloadSecret),
      ])
    }
    await client.query(
      `UPDATE admin_sessions SET revoked_at = now()
       WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
      [user.id, sessionId],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  await audit(payload, user.id, 'recovery_codes.rotated')
  return { recoveryCodes }
}

export async function beginPasskeyAuthentication(payload: Payload, email: string) {
  const normalizedEmail = validateOwnerEmail(email)
  const pool = getPool(payload)
  await enforceRateLimit(pool, `passkey:${hashValue(normalizedEmail, payload.config.secret)}`)
  const credentials = await pool.query<{ credential_id: string; user_id: string }>(
    `SELECT passkeys.credential_id, passkeys.user_id
     FROM passkeys INNER JOIN users ON users.id = passkeys.user_id
     WHERE users.email = $1`,
    [normalizedEmail],
  )
  if (!credentials.rows.length) {
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'No passkey is registered for this account. Please use your staff enrollment invitation to register your first passkey.',
    )
  }
  const appUrl = loadConfig().appUrl
  const origin = new URL(appUrl)
  const options = await generateAuthenticationOptions({
    rpID: origin.hostname,
    allowCredentials: credentials.rows.map(({ credential_id }) => ({ id: credential_id })),
    userVerification: 'required',
  })
  await pool.query(
    `UPDATE passkeys SET login_challenge = $1, login_expires_at = $2 WHERE user_id = $3`,
    [
      options.challenge,
      new Date(Date.now() + authChallengeLifetimeMs),
      credentials.rows[0].user_id,
    ],
  )
  await audit(payload, credentials.rows[0].user_id, 'passkey.authentication.started')
  return options
}

async function ensureCanonicalMemberForUser(
  payload: Payload,
  userId: string,
  email: string,
  role: string,
) {
  try {
    const user = (await payload.findByID({ collection: 'users', id: userId, depth: 0 })) as {
      id?: string
      member?: string | { id?: string }
    }
    let memberId = typeof user?.member === 'string' ? user.member : user?.member?.id
    if (!memberId) {
      const existingMembers = await payload.find({
        collection: 'members',
        where: { email: { equals: email } },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      })
      if (existingMembers.docs.length > 0) {
        memberId = existingMembers.docs[0].id
      } else {
        const created = await payload.create({
          collection: 'members',
          data: {
            email,
            displayName: email.split('@')[0],
            status: 'active',
          },
          overrideAccess: true,
        })
        memberId = created.id
      }
      await payload.update({
        collection: 'users',
        id: userId,
        data: { member: memberId },
        overrideAccess: true,
      })
    }

    const sites = await payload.find({
      collection: 'sites',
      depth: 0,
      limit: 10,
      overrideAccess: true,
    })
    const targetSites = sites.docs.length === 1 ? sites.docs : []
    for (const site of targetSites) {
      const existingRoles = await payload.find({
        collection: 'member-site-roles',
        where: {
          and: [{ site: { equals: site.id } }, { member: { equals: memberId } }],
        },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      })
      if (!existingRoles.docs.length) {
        await payload.create({
          collection: 'member-site-roles',
          data: {
            site: site.id,
            member: memberId,
            role: role === 'staff' ? 'contributor' : 'community-manager',
            grantedByUserId: userId,
          },
          overrideAccess: true,
        })
      }
    }
  } catch {
    // Non-blocking member linkage
  }
}

export async function completePasskeyAuthentication(
  payload: Payload,
  config: AppConfig,
  credential: AuthenticationResponseJSON | RegistrationResponseJSON,
): Promise<{ expirationSeconds: number; token: string }> {
  const pool = getPool(payload)
  const isRegistration = Boolean(
    credential &&
      typeof credential === 'object' &&
      'response' in credential &&
      credential.response &&
      typeof credential.response === 'object' &&
      'attestationObject' in credential.response,
  )
  if (isRegistration) {
    const regCredential = credential as RegistrationResponseJSON
    let challenge: string | undefined
    try {
      const clientData = JSON.parse(
        Buffer.from(regCredential.response.clientDataJSON, 'base64url').toString('utf8'),
      ) as { challenge?: string }
      challenge = clientData.challenge
    } catch {
      throw new InstallationError('INSTALLATION_INVALID', 'Invalid client registration payload.')
    }
    const sessionResult = await pool.query<{
      id: string
      user_id: string
      registration_challenge: string
      email: string
      role: string
    }>(
      `SELECT admin_sessions.id, admin_sessions.user_id, admin_sessions.registration_challenge, users.email, users.role
       FROM admin_sessions
       INNER JOIN users ON users.id = admin_sessions.user_id
       WHERE admin_sessions.registration_challenge = $1
         AND admin_sessions.registration_expires_at > now()`,
      [challenge],
    )
    const session = sessionResult.rows[0]
    if (!session) {
      throw new InstallationError(
        'INSTALLATION_INVALID',
        'Start passkey enrollment before completing it.',
      )
    }
    const origin = new URL(config.appUrl)
    const verification = await verifyRegistrationResponse({
      response: regCredential,
      expectedChallenge: session.registration_challenge,
      expectedOrigin: config.appUrl,
      expectedRPID: origin.hostname,
      requireUserVerification: true,
    }).catch(() => {
      throw new InstallationError(
        'INSTALLATION_INVALID',
        'Passkey enrollment could not be verified.',
      )
    })
    if (!verification.verified || !verification.registrationInfo) {
      throw new InstallationError(
        'INSTALLATION_INVALID',
        'Passkey enrollment could not be verified.',
      )
    }
    await pool.query(`DELETE FROM admin_sessions WHERE id = $1`, [session.id])
    await pool.query(
      `INSERT INTO passkeys (user_id, credential_id, public_key, counter, device_type, backed_up, name, transports)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        session.user_id,
        verification.registrationInfo.credential.id,
        Buffer.from(verification.registrationInfo.credential.publicKey).toString('base64url'),
        verification.registrationInfo.credential.counter,
        verification.registrationInfo.credentialDeviceType,
        verification.registrationInfo.credentialBackedUp,
        'Passkey',
        JSON.stringify(regCredential.response.transports ?? []),
      ],
    )
    await ensureCanonicalMemberForUser(payload, session.user_id, session.email, session.role)
    const adminSession = await createAdminSession(payload, config, {
      email: session.email,
      id: session.user_id,
    })
    await audit(
      payload,
      session.user_id,
      'passkey.registration.completed',
      verification.registrationInfo.credential.id,
    )
    return adminSession
  }
  const authCredential = credential as AuthenticationResponseJSON
  const result = await pool.query<{
    backed_up: boolean
    counter: string
    credential_id: string
    email: string
    login_challenge: string | null
    login_expires_at: Date | null
    public_key: string
    user_id: string
  }>(
    `SELECT passkeys.backed_up, passkeys.counter, passkeys.credential_id, passkeys.login_challenge, passkeys.login_expires_at,
            passkeys.public_key, passkeys.user_id, users.email
     FROM passkeys INNER JOIN users ON users.id = passkeys.user_id
     WHERE passkeys.credential_id = $1`,
    [authCredential.id],
  )
  const stored = result.rows[0]
  if (
    !stored?.login_challenge ||
    !stored.login_expires_at ||
    stored.login_expires_at <= new Date()
  ) {
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'Start passkey sign-in before completing it.',
    )
  }
  const origin = new URL(config.appUrl)
  const verification = await verifyAuthenticationResponse({
    response: authCredential,
    expectedChallenge: stored.login_challenge,
    expectedOrigin: config.appUrl,
    expectedRPID: origin.hostname,
    credential: {
      id: stored.credential_id,
      publicKey: Buffer.from(stored.public_key, 'base64url'),
      counter: Number(stored.counter),
      transports: [],
    },
    requireUserVerification: true,
  }).catch(async () => {
    await audit(payload, stored.user_id, 'passkey.authentication.failed', stored.credential_id)
    throw new InstallationError('INSTALLATION_INVALID', 'Passkey sign-in could not be verified.')
  })
  if (!verification.verified) {
    await audit(payload, stored.user_id, 'passkey.authentication.failed', stored.credential_id)
    throw new InstallationError('INSTALLATION_INVALID', 'Passkey sign-in could not be verified.')
  }
  // Clone detection: a signature counter that fails to advance past the
  // stored value indicates a duplicated authenticator. Reject instead of
  // overwriting the stored counter. A stored counter of 0 means the
  // authenticator does not support counters at all.
  const storedCounter = Number(stored.counter)
  if (storedCounter !== 0 && verification.authenticationInfo.newCounter <= storedCounter) {
    await audit(payload, stored.user_id, 'passkey.authentication.failed', stored.credential_id)
    throw new InstallationError('INSTALLATION_INVALID', 'Passkey sign-in could not be verified.')
  }
  const consumed = await pool.query(
    `UPDATE passkeys SET counter = $1, login_challenge = NULL, login_expires_at = NULL, last_used_at = now()
     WHERE credential_id = $2 AND login_challenge = $3 RETURNING credential_id`,
    [verification.authenticationInfo.newCounter, stored.credential_id, stored.login_challenge],
  )
  if (!consumed.rowCount) {
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'This passkey request has already been used.',
    )
  }
  const session = await createAdminSession(
    payload,
    config,
    {
      email: stored.email,
      id: stored.user_id,
    },
    'webauthn-verified',
  )
  await audit(payload, stored.user_id, 'passkey.authentication.completed', stored.credential_id)
  return session
}

export async function authenticateWithRecoveryCode(
  payload: Payload,
  config: AppConfig,
  input: { email: string; recoveryCode: string },
) {
  const normalizedEmail = validateOwnerEmail(input.email)
  const normalizedCode = input.recoveryCode
    .trim()
    .toUpperCase()
    .replace(/[^A-F0-9]/g, '')
  if (normalizedCode.length !== 20) {
    throw new InstallationError('INSTALLATION_INVALID', 'Recovery code must be 20 characters.')
  }

  const pool = getPool(payload)
  await enforceRateLimit(pool, `recovery:${hashValue(normalizedEmail, payload.config.secret)}`)

  const codeHash = hashValue(normalizedCode, config.payloadSecret)

  const userResult = await pool.query<{ id: string; email: string; role: string }>(
    `SELECT id, email, role FROM users WHERE lower(email) = $1`,
    [normalizedEmail],
  )
  const user = userResult.rows[0]
  if (!user) {
    await audit(payload, null, 'recovery_code.failed')
    throw new InstallationError('INSTALLATION_INVALID', 'Invalid recovery credentials.')
  }

  const codeResult = await pool.query<{ id: string; user_id: string; used_at: Date | null }>(
    `UPDATE recovery_codes
     SET used_at = now()
     WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
     RETURNING id, user_id`,
    [user.id, codeHash],
  )

  if (!codeResult.rowCount) {
    await audit(payload, user.id, 'recovery_code.failed')
    throw new InstallationError('INSTALLATION_INVALID', 'Invalid or already used recovery code.')
  }

  const session = await createAdminSession(payload, config, {
    email: user.email,
    id: user.id,
  })
  // Session revocation on recovery events lives in rotateOwnRecoveryCodes
  // (which keeps the rotating session alive). A recovery-code sign-in does
  // NOT revoke other admin sessions: the shipped rotation contract
  // (installation-resume integration journey) has the owner's current
  // session survive, and silently killing it here would break that
  // contract. The sign-in is audited and alerted below instead.
  await audit(payload, user.id, 'recovery_code.used')
  // Alert slice (#66): there is no staff/owner notification system (the
  // notifications collection is member-scoped), so the alert is an
  // audit-visible event the Security Center surfaces.
  await audit(payload, user.id, 'alert.recovery_code.used')
  return session
}

async function createAdminSession(
  payload: Payload,
  config: AppConfig,
  user: { email: string; id: string },
  authenticationMethod: 'webauthn-verified' | null = null,
) {
  const pool = getPool(payload)
  return createPasskeySession(user, config.payloadSecret, async (id, expiresAt) => {
    await pool.query(
      `INSERT INTO admin_sessions (id, user_id, expires_at, authentication_method) VALUES ($1, $2, $3, $4)`,
      [id, user.id, expiresAt, authenticationMethod],
    )
  })
}

async function audit(
  payload: Payload,
  userId: string | null,
  event: string,
  credentialId?: string,
) {
  await auditPool(getPool(payload), userId, event, credentialId)
}

async function auditPool(
  pool: SqlPool,
  userId: string | null,
  event: string,
  credentialId?: string,
  detail?: Record<string, unknown>,
) {
  await pool.query(
    `INSERT INTO admin_auth_audit_events (user_id, event, credential_id, detail) VALUES ($1, $2, $3, $4)`,
    [userId, event, credentialId ?? null, JSON.stringify(detail ?? {})],
  )
}

async function enforceRateLimit(pool: SqlPool, key: string) {
  const now = new Date()
  const result = await pool.query<{ attempts: number; window_started_at: Date }>(
    `INSERT INTO admin_auth_rate_limits AS limits (key, window_started_at, attempts)
     VALUES ($1, $2, 1)
     ON CONFLICT (key) DO UPDATE SET
       attempts = CASE WHEN limits.window_started_at <= $2 THEN 1 ELSE limits.attempts + 1 END,
       window_started_at = CASE WHEN limits.window_started_at <= $2 THEN EXCLUDED.window_started_at ELSE limits.window_started_at END
     RETURNING attempts, window_started_at`,
    [key, new Date(now.getTime() - authWindowMs)],
  )
  if ((result.rows[0]?.attempts ?? authWindowAttempts + 1) > authWindowAttempts) {
    // Security Center (#66): a tripped limiter is itself a security event.
    await auditPool(pool, null, 'auth.rate_limited', undefined, { key }).catch(() => undefined)
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'Too many sign-in attempts. Try again later.',
    )
  }
}

export async function beginAdditionalPasskeyRegistration(
  payload: Payload,
  config: AppConfig,
  headers: Headers,
) {
  const user = await requireAdminUser(payload, config.payloadSecret, headers)
  const pool = getPool(payload)
  const credentials = await pool.query<{ credential_id: string }>(
    `SELECT credential_id FROM passkeys WHERE user_id = $1`,
    [user.id],
  )
  const options = await generateRegistrationOptions({
    rpID: new URL(config.appUrl).hostname,
    rpName: 'Renegade CMS',
    userID: Buffer.from(user.id),
    userName: user.email,
    userDisplayName: user.email,
    excludeCredentials: credentials.rows.map(({ credential_id }) => ({ id: credential_id })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })
  const sessionId = await sessionIdFromHeaders(headers, config.payloadSecret)
  await pool.query(
    `UPDATE admin_sessions SET registration_challenge = $1, registration_expires_at = $2 WHERE id = $3`,
    [options.challenge, new Date(Date.now() + authChallengeLifetimeMs), sessionId],
  )
  await audit(payload, user.id, 'passkey.registration.started')
  return options
}

export async function completeAdditionalPasskeyRegistration(
  payload: Payload,
  config: AppConfig,
  headers: Headers,
  input: { credential: RegistrationResponseJSON; name?: string },
) {
  const user = await requireAdminUser(payload, config.payloadSecret, headers)
  const pool = getPool(payload)
  const sessionId = await sessionIdFromHeaders(headers, config.payloadSecret)
  const challenge = await pool.query<{
    registration_challenge: string | null
    registration_expires_at: Date | null
  }>(`SELECT registration_challenge, registration_expires_at FROM admin_sessions WHERE id = $1`, [
    sessionId,
  ])
  const pending = challenge.rows[0]
  if (
    !pending?.registration_challenge ||
    !pending.registration_expires_at ||
    pending.registration_expires_at <= new Date()
  )
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'Start passkey enrollment before completing it.',
    )
  const verification = await verifyRegistrationResponse({
    response: input.credential,
    expectedChallenge: pending.registration_challenge,
    expectedOrigin: config.appUrl,
    expectedRPID: new URL(config.appUrl).hostname,
    requireUserVerification: true,
  }).catch(() => {
    throw new InstallationError('INSTALLATION_INVALID', 'Passkey enrollment could not be verified.')
  })
  if (!verification.verified)
    throw new InstallationError('INSTALLATION_INVALID', 'Passkey enrollment could not be verified.')
  const claimed = await pool.query(
    `UPDATE admin_sessions SET registration_challenge = NULL, registration_expires_at = NULL
     WHERE id = $1 AND registration_challenge = $2 RETURNING id`,
    [sessionId, pending.registration_challenge],
  )
  if (!claimed.rowCount)
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'This enrollment request has already been used.',
    )
  try {
    await pool.query(
      `INSERT INTO passkeys (user_id, credential_id, public_key, counter, device_type, backed_up, name, transports)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        user.id,
        verification.registrationInfo.credential.id,
        Buffer.from(verification.registrationInfo.credential.publicKey).toString('base64url'),
        verification.registrationInfo.credential.counter,
        verification.registrationInfo.credentialDeviceType,
        verification.registrationInfo.credentialBackedUp,
        normalizePasskeyName(input.name),
        JSON.stringify(input.credential.response.transports ?? []),
      ],
    )
  } catch {
    throw new InstallationError('INSTALLATION_INVALID', 'That passkey is already registered.')
  }
  await audit(
    payload,
    user.id,
    'passkey.registration.completed',
    verification.registrationInfo.credential.id,
  )
}

export async function listOrRemovePasskeys(
  payload: Payload,
  config: AppConfig,
  headers: Headers,
  credentialId?: string,
) {
  const user = await requireAdminUser(payload, config.payloadSecret, headers)
  const pool = getPool(payload)
  if (credentialId) {
    const count = await pool.query<{ count: string }>(
      `SELECT count(*) FROM passkeys WHERE user_id = $1`,
      [user.id],
    )
    if (Number(count.rows[0]?.count) <= 1)
      throw new InstallationError(
        'INSTALLATION_INVALID',
        'Keep one passkey or use recovery before removing this one.',
      )
    const removed = await pool.query(
      `DELETE FROM passkeys WHERE user_id = $1 AND credential_id = $2 RETURNING credential_id`,
      [user.id, credentialId],
    )
    if (!removed.rowCount) throw new InstallationError('INSTALLATION_INVALID', 'Passkey not found.')
    await audit(payload, user.id, 'passkey.removed', credentialId)
    // Alert slice (#66): audit-visible alert event (no staff notification system exists).
    await audit(payload, user.id, 'alert.passkey.removed', credentialId)
    return []
  }
  return (
    await pool.query<{
      credential_id: string
      created_at: Date
      last_used_at: Date | null
      name: string
    }>(
      `SELECT credential_id, name, created_at, last_used_at FROM passkeys WHERE user_id = $1 ORDER BY created_at`,
      [user.id],
    )
  ).rows
}

async function sessionIdFromHeaders(headers: Headers, secret: string): Promise<string> {
  const cookie = headers
    .get('cookie')
    ?.split(';')
    .map((part) => part.trim().split('='))
    .find(([name]) => name === 'renegade-passkey')?.[1]
  if (!cookie) throw new InstallationError('INSTALLATION_INVALID', 'Sign in is required.')
  const verified = await jwtVerify(cookie, new TextEncoder().encode(secret))
  if (typeof verified.payload.sid !== 'string')
    throw new InstallationError('INSTALLATION_INVALID', 'Your session has expired.')
  return verified.payload.sid
}

function normalizePasskeyName(name: string | undefined) {
  const normalized = name?.trim().replace(/\s+/g, ' ')
  return normalized && normalized.length <= 80 ? normalized : 'Passkey'
}

function getPool(payload: Payload): SqlPool {
  const database = payload.db as typeof payload.db & { pool?: SqlPool }
  if (!database.pool)
    throw new InstallationError('INSTALLATION_INVALID', 'PostgreSQL is unavailable.')
  return database.pool
}

async function getState(pool: SqlPool): Promise<InstallationRow | undefined> {
  try {
    const result = await pool.query<InstallationRow>(
      `SELECT state, bootstrap_token_hash, bootstrap_expires_at, registration_challenge,
              registration_email, registration_session_hash
       FROM installation_state WHERE singleton = true`,
    )
    return result.rows[0]
  } catch (error: any) {
    if (error?.code === '42P01') {
      return undefined
    }
    throw error
  }
}

async function getRequiredOpenState(
  pool: SqlPool,
  config: AppConfig,
  token: string,
): Promise<InstallationRow> {
  const state = await getState(pool)
  assertCurrentState(state, config, token)
  return state
}

function assertCurrentState(
  state: InstallationRow | undefined,
  config: AppConfig,
  token: string,
): asserts state is InstallationRow {
  if (!state || state.state === 'complete') {
    throw new InstallationError(
      'INSTALLATION_COMPLETE',
      'Setup is permanently disabled for this installation.',
    )
  }
  if (state.state === 'installing') {
    throw new InstallationError(
      'INSTALLATION_IN_PROGRESS',
      'Setup requires local operator recovery.',
    )
  }
  if (!state.bootstrap_expires_at || state.bootstrap_expires_at.getTime() <= Date.now()) {
    throw new InstallationError(
      'INSTALLATION_EXPIRED',
      'The bootstrap token expired. Run local recovery.',
    )
  }
  if (
    !state.bootstrap_token_hash ||
    !safeEqual(hashValue(token, config.payloadSecret), state.bootstrap_token_hash)
  ) {
    throw new InstallationError('INSTALLATION_TOKEN_INVALID', 'The bootstrap token is invalid.')
  }
}

function toStatus(state: InstallationRow): InstallationStatus {
  if (
    state.state === 'incomplete' &&
    (!state.bootstrap_expires_at || state.bootstrap_expires_at <= new Date())
  ) {
    return { state: 'expired' }
  }
  return { state: state.state, ownerEmail: state.registration_email ?? undefined }
}

function validateOwnerEmail(value: string, configuredOwner?: string): string {
  const email = value.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new InstallationError('INSTALLATION_INVALID', 'Enter a valid owner email address.')
  }
  if (configuredOwner && email !== configuredOwner) {
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'The owner email does not match OWNER_EMAIL.',
    )
  }
  return email
}

function createBootstrapToken(): string {
  return randomBytes(32).toString('base64url')
}

function createRecoveryCodes(): string[] {
  return Array.from({ length: recoveryCodeCount }, () =>
    randomBytes(10).toString('hex').toUpperCase(),
  )
}

function hashValue(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('hex')
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}

function announceBootstrapToken(token: string, appUrl?: string): void {
  // The raw-token line stays first and unchanged: it is the documented
  // log/CLI fallback path, and operator tooling greps for it.
  console.warn(`Renegade CMS setup token (expires in 15 minutes; use once): ${token}`)
  // Primary handoff (UXI-04): the fragment claim link. The token rides
  // in the URL fragment, which browsers never send to the server, so
  // opening this link puts the token in no access log or referrer.
  if (appUrl) {
    console.warn(
      `Renegade CMS setup claim link (expires in 15 minutes; use once): ${buildClaimUrl(appUrl, token)}`,
    )
  }
}

async function getRequiredEnrollmentState(
  pool: SqlPool,
  config: AppConfig,
  enrollmentToken: string,
): Promise<InstallationRow> {
  const state = await getState(pool)
  assertEnrollmentState(state, config, enrollmentToken)
  return state
}

function assertEnrollmentState(
  state: InstallationRow | undefined,
  config: AppConfig,
  enrollmentToken: string,
): asserts state is InstallationRow {
  if (!state || state.state === 'complete') {
    throw new InstallationError(
      'INSTALLATION_COMPLETE',
      'Setup is permanently disabled for this installation.',
    )
  }
  if (state.state !== 'installing') {
    throw new InstallationError(
      'INSTALLATION_INVALID',
      'Start passkey enrollment before completing setup.',
    )
  }
  if (!state.bootstrap_expires_at || state.bootstrap_expires_at.getTime() <= Date.now()) {
    throw new InstallationError(
      'INSTALLATION_EXPIRED',
      'The enrollment session expired. Run local recovery.',
    )
  }
  if (
    !state.registration_session_hash ||
    !safeEqual(hashValue(enrollmentToken, config.payloadSecret), state.registration_session_hash)
  ) {
    throw new InstallationError('INSTALLATION_TOKEN_INVALID', 'The enrollment session is invalid.')
  }
}
