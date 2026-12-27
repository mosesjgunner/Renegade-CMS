import { randomUUID } from 'node:crypto'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { aiContextReviewKey, workflowContextControls } from '@/modules/ai/context-review'
import { NextResponse } from 'next/server'
import { AI_TASKS } from '@/modules/ai/contracts'
import { buildInspectableContext } from '@/modules/ai/gateway'
import {
  checkOperatorRecordAccess,
  checkOperatorSiteAccess,
} from '@/modules/operations/operator-grants'
import { isSiteDesignTask, type SiteDesignInput } from '@/modules/presentation/ai-design-target'
import {
  AI_WORKFLOW_TASKS,
  loadAiWorkflowTarget,
  type AiWorkflowTask,
} from '@/modules/ai/workflows'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user || !['owner', 'administrator', 'staff'].includes(String(auth.user.role)))
    return NextResponse.json({ error: 'Editor access required.' }, { status: 403 })
  try {
    const body = (await request.json()) as {
      task?: string
      targetId?: string
      siteId?: string
      selection?: string
      design?: SiteDesignInput
    }
    if (!body.targetId || !body.siteId || !AI_WORKFLOW_TASKS.includes(body.task as AiWorkflowTask))
      throw new Error('Choose a workflow, target, and site.')
    if (!(await checkOperatorSiteAccess(payload, auth.user, body.siteId)))
      return NextResponse.json({ error: 'Staff site access required.' }, { status: 403 })
    const task = body.task as AiWorkflowTask
    if (
      isSiteDesignTask(task) &&
      !(await checkOperatorRecordAccess(payload, auth.user, 'page-layouts', body.targetId))
    )
      return NextResponse.json({ error: 'Layout access denied.' }, { status: 403 })
    const target = await loadAiWorkflowTarget(
      payload,
      task,
      body.targetId,
      body.selection,
      body.siteId,
      body.design,
    )
    if (target.siteId !== body.siteId)
      return NextResponse.json({ error: 'Target belongs to another site.' }, { status: 403 })
    const context = buildInspectableContext(
      AI_TASKS[task],
      target.context,
      workflowContextControls(task),
    )
    const nonce = isSiteDesignTask(task) ? randomUUID() : undefined
    const mac = aiContextReviewKey(loadConfig().payloadSecret, {
      siteId: target.siteId,
      task,
      targetId: String(target.doc.id),
      updatedAt: target.updatedAt,
      contextText: context.prompt,
      ...(nonce ? { actorId: String(auth.user.id), nonce } : {}),
    })
    return NextResponse.json({
      task,
      target: { collection: target.collection, id: target.doc.id, updatedAt: target.updatedAt },
      original: target.original,
      contextPreview: context.preview,
      reviewKey: nonce ? nonce + '.' + mac : mac,
      contextText: context.prompt,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Preview failed.' },
      { status: 400 },
    )
  }
}
