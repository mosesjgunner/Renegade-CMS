import type { Payload } from 'payload'
import { z } from 'zod'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { appNativePool, checkNativeActor, resolveNativeApp } from './native-authority'
import {
  currentStaffGrant,
  effectiveEditorialActions,
  eligibleStaff,
} from './native-staff-dashboard'
import { loadConfig } from '../core/config'

export function staffPublishOriginSupported(spec: AppSpec) {
  // WebAuthn verification currently uses the primary configured origin/RPID.
  return spec.origin === loadConfig().appUrl
}

export function staffPublishBrowserPath(spec: AppSpec, intentId: string) {
  return (
    '/api/native/v1/staff/' + spec.appId + '/publish-confirm?intent=' + encodeURIComponent(intentId)
  )
}

export function staffPublishSignInPath(spec: AppSpec, intentId: string) {
  return (
    '/login?reason=signin-required&next=' +
    encodeURIComponent(staffPublishBrowserPath(spec, intentId))
  )
}

/** A cookie-authorized, one-use confirmation of a particular reviewed revision.
 * This function never publishes. The original device must finish separately. */
export async function staffPublishBrowser(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  intentId: string,
  confirm: boolean,
) {
  if (
    spec.audience !== 'staff' ||
    actor.audience !== 'staff' ||
    !spec.features.includes('publishing') ||
    !staffPublishOriginSupported(spec) ||
    !z.string().uuid().safeParse(intentId).success ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return { status: 404 }
  const db = await appNativePool(payload).connect()
  try {
    await db.query('BEGIN')
    const reject = async (status: number) => {
      await db.query('ROLLBACK')
      return { status }
    }
    // Lock the original device first, as the native editorial transaction does.
    const device = await db.query<{ id: string }>(
      `SELECT d.id FROM app_builder_staff_publish_intents i
      JOIN app_builder_native_devices d ON d.id=i.device_id
      JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
      JOIN admin_sessions s ON s.id=d.session_id AND s.user_id=d.actor_id
      JOIN users u ON u.id=d.actor_id
      JOIN sites site ON site.id=d.site_id
      JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
      WHERE i.id=$1 AND i.actor_id=$2 AND i.site_id=$3 AND i.app_id=$4 AND i.spec_revision=$5 AND i.origin=$6
      AND i.actor_id=d.actor_id AND i.session_id=d.session_id AND i.site_id=d.site_id AND i.app_id=d.app_id
      AND i.spec_revision=d.revision AND i.origin=d.origin AND d.audience='staff'
      AND a.latest_revision=d.revision AND d.revoked_at IS NULL AND d.refresh_expires_at>clock_timestamp()
      AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND site.lifecycle='active' AND p.verified_until>clock_timestamp()
      AND u.role IN ('owner','administrator')
      FOR UPDATE OF d FOR SHARE OF a,s,u,site,p`,
      [intentId, actor.actorId, spec.siteId, spec.appId, spec.revision, spec.origin],
    )
    if (device.rows.length !== 1) return await reject(404)
    await db.query(
      `SELECT m.id FROM members m JOIN users u ON (m.id=u.member_id OR (u.member_id IS NULL AND m.email=u.email))
      WHERE u.id=$1 FOR SHARE OF m`,
      [actor.actorId],
    )
    await db.query(
      `SELECT r.id FROM member_site_roles r JOIN members m ON m.id=r.member_id
      JOIN users u ON (m.id=u.member_id OR (u.member_id IS NULL AND m.email=u.email))
      WHERE u.id=$1 AND r.site_id=$2 FOR SHARE OF r`,
      [actor.actorId, spec.siteId],
    )
    const active = await resolveNativeApp(payload, new URL(spec.origin).host, 'staff', spec.appId)
    const user = await eligibleStaff(payload, spec, actor.actorId)
    const grant = await currentStaffGrant(db, spec, actor.actorId)
    if (
      !active ||
      active.revision !== spec.revision ||
      active.origin !== spec.origin ||
      !user ||
      !['owner', 'administrator'].includes(user.role) ||
      !grant ||
      !['read', 'publish'].every((action) =>
        effectiveEditorialActions(grant, spec).includes(action as 'read' | 'publish'),
      )
    )
      return await reject(404)
    const intent = (
      await db.query<{
        id: string
        article_id: string
        revision_id: string
        title: string
        confirmed_session_id: string | null
      }>(
        `SELECT i.id,i.article_id,i.revision_id,c.title,i.confirmed_session_id
      FROM app_builder_staff_publish_intents i
      JOIN content c ON c.id=i.article_id AND c.site_id=i.site_id
      JOIN article_family_content af ON af.content_id=c.id
      WHERE i.id=$1 AND i.permission_revision=$2 AND i.expires_at>clock_timestamp()
      AND i.consumed_at IS NULL AND af.lifecycle='approved'
      AND af.current_revision_id=i.revision_id AND af.document_hash=i.revision_hash
      AND encode(sha256(convert_to(to_jsonb(c)::text,'UTF8')),'hex')=i.snapshot_digest
      FOR UPDATE OF i,c FOR SHARE OF af`,
        [intentId, grant.revision],
      )
    ).rows[0]
    if (!intent) return await reject(409)
    const fresh = await db.query(
      `SELECT s.id FROM admin_sessions s JOIN app_builder_staff_publish_intents i ON i.id=$1
      WHERE s.id=$2 AND s.user_id=i.actor_id AND s.id<>i.session_id
      AND s.authentication_method='webauthn-verified' AND s.created_at>=i.created_at
      AND s.created_at>clock_timestamp()-interval '5 minutes'
      AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() FOR UPDATE OF s`,
      [intentId, actor.sessionId],
    )
    if (fresh.rows.length !== 1) return await reject(428)
    if (intent.confirmed_session_id && intent.confirmed_session_id !== actor.sessionId)
      return await reject(409)
    if (confirm && !intent.confirmed_session_id) {
      const used = await db.query(
        'SELECT id FROM app_builder_staff_publish_intents WHERE confirmed_session_id=$1',
        [actor.sessionId],
      )
      if (used.rows.length) return await reject(409)
      await db.query(
        'UPDATE app_builder_staff_publish_intents SET confirmed_session_id=$2, confirmed_at=clock_timestamp() WHERE id=$1',
        [intentId, actor.sessionId],
      )
    }
    await db.query('COMMIT')
    return {
      status: 200,
      title: intent.title,
      revisionId: intent.revision_id,
      confirmed: confirm || !!intent.confirmed_session_id,
    }
  } catch (e) {
    await db.query('ROLLBACK')
    if (e && typeof e === 'object' && 'code' in e && e.code === '23505') return { status: 409 }
    throw e
  } finally {
    db.release()
  }
}
