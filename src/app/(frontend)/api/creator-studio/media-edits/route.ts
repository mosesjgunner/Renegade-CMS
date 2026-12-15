import {
  exportEditBundle,
  importEditBundle,
  portableAsset,
} from '@/modules/creator-studio/edit-portability'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { mediaStorage } from '@/modules/media/storage'
import { parseByteRange } from '@/modules/media/range-serving'
import { readBoundedUploadBody } from '@/modules/media/upload-staging'
import { MediaWorkflowError } from '@/modules/media/workflow'
import { privateHeaders, submissionActor } from '@/modules/creator-studio/submission-http'
import {
  createEditProject,
  editNotFound,
  editProjectView,
  listEditProjects,
  listEditSources,
  ownEditProject,
  ownedEditSource,
  requireEdit,
  saveEditProject,
} from '@/modules/creator-studio/media-edit-projects'
import {
  listEditExports,
  queueEditExport,
  readyNativeStillAsset,
} from '@/modules/creator-studio/media-edit-exports'
import { captionSource, captionAction } from '@/modules/creator-studio/media-edit-captions'
import { dubAudio } from '@/modules/creator-studio/synthetic-dub'
import { saveEditedStill } from '@/modules/creator-studio/media-edit-stills'

export const runtime = 'nodejs'
const v2Format = 'video-project-v2'
function projectFormat(params: URLSearchParams) {
  const format = params.get('format')
  if (format !== null && format !== 'recipe-v1' && format !== v2Format)
    throw new MediaWorkflowError('Unknown video project format.')
  return format
}

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: privateHeaders })
function failure(error: unknown) {
  if (error instanceof MediaWorkflowError) return json({ error: error.message }, error.status)
  console.error('Creator media edit request failed', error)
  return json({ error: 'Media edit request failed. Please retry.' }, 500)
}

export async function GET(request: Request) {
  try {
    const payload = await getPayload({ config })
    const actor = await submissionActor(payload, request)
    await requireEdit(payload, actor)
    const params = new URL(request.url).searchParams
    const id = params.get('id')
    const native = projectFormat(params) === v2Format
    let nativeOutput: string | undefined
    if (native) {
      if (params.has('editCopy')) {
        const keys = ['id', 'format', 'editCopy', 'revision', 'clip']
        const mode = params.get('editCopy')
        const fetchSite = request.headers.get('sec-fetch-site')
        if (
          !id ||
          keys.some((key) => params.getAll(key).length !== 1) ||
          [...params.keys()].some((key) => !keys.includes(key)) ||
          (mode !== 'status' && mode !== 'video' && mode !== 'index') ||
          (fetchSite !== null && fetchSite !== 'same-origin')
        )
          throw editNotFound()
        const revision = Number(params.get('revision'))
        const clip = params.get('clip')
        const { readSavedEditProxy } = await import('@/modules/creator-studio/video-project-server')
        if (mode === 'status')
          return json(await readSavedEditProxy(payload, actor, id, revision, clip, false))
        if (mode === 'index')
          return Response.json(
            await readSavedEditProxy(payload, actor, id, revision, clip, 'index'),
            {
              headers: { ...privateHeaders, 'cross-origin-resource-policy': 'same-origin' },
            },
          )
        const bytes = await readSavedEditProxy(payload, actor, id, revision, clip, true)
        const size = bytes.byteLength
        const range = parseByteRange(request.headers.get('range'), size)
        const headers = new Headers({
          ...privateHeaders,
          'content-type': 'video/mp4',
          'x-content-type-options': 'nosniff',
          'cross-origin-resource-policy': 'same-origin',
          'content-security-policy': "default-src 'none'; sandbox",
          'accept-ranges': 'bytes',
        })
        if (range === null) {
          headers.set('content-range', `bytes */${size}`)
          return new Response(null, { status: 416, headers })
        }
        const { from, to } = range ?? { from: 0, to: size - 1 }
        if (range) headers.set('content-range', `bytes ${from}-${to}/${size}`)
        headers.set('content-length', String(to - from + 1))
        const body = request.method === 'HEAD' ? null : bytes.subarray(from, to + 1)
        return new Response(body, { status: range ? 206 : 200, headers })
      }
      if (
        !id ||
        [...params.keys()].some(
          (key) => !['id', 'format', 'exports', 'exportDownload'].includes(key),
        )
      )
        throw editNotFound()
      const exportId = params.get('exportDownload')
      if (exportId !== null && !params.has('exports')) {
        nativeOutput = await readyNativeStillAsset(payload, actor, id, exportId)
      } else if (params.has('exports') && exportId === null) {
        return json(await listEditExports(payload, actor, id, true))
      } else if (exportId === null) {
        const { reopenVideoProject } = await import('@/modules/creator-studio/video-project-server')
        return json(await reopenVideoProject(payload, actor, id))
      } else {
        throw editNotFound()
      }
    }
    const dub = params.get('dub')
    if (dub) return await dubAudio(payload, actor, dub, params.has('download'))
    const asset = nativeOutput ?? params.get('asset')
    if (asset && params.has('transcript')) return json(await captionSource(payload, actor, asset))
    if (asset) {
      const { dependency, key } = await (params.has('portable') ? portableAsset : ownedEditSource)(
        payload,
        actor,
        asset,
      )
      const { size, mimeType } = dependency
      const range = parseByteRange(request.headers.get('range'), size)
      const headers = new Headers({
        ...privateHeaders,
        'content-type': mimeType,
        'accept-ranges': 'bytes',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      })
      if (range === null) {
        headers.set('content-range', `bytes */${size}`)
        return new Response(null, { status: 416, headers })
      }
      const { from, to } = range ?? { from: 0, to: size - 1 }
      if (range) headers.set('content-range', `bytes ${from}-${to}/${size}`)
      if (nativeOutput || params.has('download')) {
        const extension =
          mimeType === 'image/jpeg'
            ? 'jpg'
            : mimeType === 'audio/mpeg'
              ? 'mp3'
              : mimeType === 'audio/mp4'
                ? 'm4a'
                : mimeType === 'audio/x-wav'
                  ? 'wav'
                  : mimeType.split('/')[1] || 'bin'
        headers.set(
          'content-disposition',
          `attachment; filename="creator-edit-${asset}.${extension}"`,
        )
      }
      headers.set('content-length', String(to - from + 1))
      const stream =
        request.method === 'HEAD' ? null : await mediaStorage(loadConfig()).open(key, from, to)
      if (!stream && request.method !== 'HEAD') throw editNotFound()
      return new Response(stream, { status: range ? 206 : 200, headers })
    }
    if (id && params.has('bundle'))
      return Response.json(await exportEditBundle(payload, actor, id), {
        headers: {
          ...privateHeaders,
          'content-disposition': 'attachment; filename="studio-project.json"',
        },
      })
    if (id && params.has('exports')) return json(await listEditExports(payload, actor, id))
    if (id) return json(editProjectView(await ownEditProject(payload, actor, id)))
    const [projects, sources] = await Promise.all([
      listEditProjects(payload, actor),
      listEditSources(payload, actor),
    ])
    return json({ projects, sources })
  } catch (error) {
    return failure(error)
  }
}

export const HEAD = GET

export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config })
    const actor = await submissionActor(payload, request)
    await requireEdit(payload, actor)
    const params = new URL(request.url).searchParams
    const id = params.get('id')
    const v2 = projectFormat(params) === v2Format
    if (v2 && [...params.keys()].some((key) => key !== 'id' && key !== 'format'))
      throw editNotFound()
    const asset = params.get('still')
    if (id && asset)
      return json(await saveEditedStill(payload, loadConfig(), actor, id, asset, request), 201)
    const bytes = await readBoundedUploadBody(request, 256 * 1024)
    let input: Record<string, unknown>
    try {
      input = JSON.parse(bytes.toString('utf8'))
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error()
    } catch {
      throw new MediaWorkflowError('Invalid media edit request.')
    }
    if (v2) {
      const action = input.action
      const restore = action === 'undo' || action === 'redo'
      if (id && action === 'convert-still-recipe') {
        const { convertStillRecipeProject } = await import(
          '@/modules/creator-studio/video-project-server'
        )
        const result = await convertStillRecipeProject(payload, actor, id, input.revision)
        return json(result.document, result.created ? 201 : 200)
      }
      if (id && action === 'source.append-edit-window') {
        if (Object.keys(input).some((key) => !['action', 'revision', 'operation'].includes(key)))
          throw editNotFound()
        const { appendSavedProxySourceWindow } = await import(
          '@/modules/creator-studio/video-project-server'
        )
        return json(
          await appendSavedProxySourceWindow(
            payload,
            actor,
            id,
            input.revision,
            input.operation,
            request.signal,
          ),
        )
      }
      if (id && action === 'source.append-long-edit-window') {
        if (Object.keys(input).some((key) => !['action', 'revision', 'operation'].includes(key)))
          throw editNotFound()
        const { appendSavedLongProxyWindow } = await import(
          '@/modules/creator-studio/video-project-server'
        )
        const result = await appendSavedLongProxyWindow(
          payload,
          actor,
          id,
          input.revision,
          input.operation,
          request.signal,
        )
        return json(result, 'preparation' in result ? 202 : 200)
      }
      if (id && action === 'edit-copy.prepare') {
        if (Object.keys(input).some((key) => !['action', 'revision', 'clipId'].includes(key)))
          throw editNotFound()
        const { queueSavedEditProxy } = await import(
          '@/modules/creator-studio/video-project-server'
        )
        return json(
          await queueSavedEditProxy(payload, actor, id, input.revision, input.clipId),
          202,
        )
      }
      if (id && action === 'export')
        return json(await queueEditExport(payload, actor, id, input, true), 202)
      if (id && (action === 'picture-in-picture.add' || action === 'picture-in-picture.remove')) {
        const { editSavedPictureInPicture } = await import(
          '@/modules/creator-studio/video-project-server'
        )
        return json(
          await editSavedPictureInPicture(
            payload,
            actor,
            id,
            input.revision,
            action,
            input.operation,
          ),
        )
      }
      if (id && action === 'picture-in-picture.preflight') {
        const { preflightPictureInPicture } = await import(
          '@/modules/creator-studio/video-project-server'
        )
        return json(await preflightPictureInPicture(payload, actor, id, input, request.signal))
      }
      if (
        (!id && action !== 'create') ||
        (id &&
          action !== 'save' &&
          action !== 'clip.move' &&
          action !== 'marker.move' &&
          action !== 'marker.update' &&
          action !== 'clip.slip' &&
          action !== 'clip.trim' &&
          action !== 'clip.split' &&
          action !== 'source.append-cfr' &&
          action !== 'soundtrack.add' &&
          action !== 'caption.text' &&
          action !== 'caption.timing' &&
          action !== 'caption.add' &&
          action !== 'caption.remove' &&
          !restore)
      )
        throw new MediaWorkflowError('Select a supported action for a v2 video project.')
      const {
        addSavedSoundtrack,
        appendSavedCfrVideo,
        createVideoProject,
        saveVideoProject,
        restoreVideoProjectCheckpoint,
        moveSavedVideoClip,
        editSavedVideoCaption,
        editSavedVideoPointMarker,
        editSavedCfrVideoClip,
        splitSavedVideoClip,
      } = await import('@/modules/creator-studio/video-project-server')
      if (id && action === 'soundtrack.add')
        return json(await addSavedSoundtrack(payload, actor, id, input.revision, input.operation))
      if (id && action === 'source.append-cfr')
        return json(await appendSavedCfrVideo(payload, actor, id, input.revision, input.operation))
      if (id && (action === 'clip.slip' || action === 'clip.trim'))
        return json(
          await editSavedCfrVideoClip(payload, actor, id, input.revision, action, input.operation),
        )
      if (id && action === 'clip.split')
        return json(await splitSavedVideoClip(payload, actor, id, input.revision, input.operation))
      if (id && (action === 'marker.move' || action === 'marker.update'))
        return json(
          await editSavedVideoPointMarker(
            payload,
            actor,
            id,
            input.revision,
            action,
            input.operation,
          ),
        )
      if (
        id &&
        (action === 'caption.text' ||
          action === 'caption.timing' ||
          action === 'caption.add' ||
          action === 'caption.remove')
      )
        return json(
          await editSavedVideoCaption(payload, actor, id, input.revision, action, input.operation),
        )
      if (id && action === 'clip.move')
        return json(await moveSavedVideoClip(payload, actor, id, input.revision, input.operation))
      if (id && restore)
        return json(await restoreVideoProjectCheckpoint(payload, actor, id, input.revision, action))
      return id
        ? json(await saveVideoProject(payload, actor, id, input.revision, input.document))
        : json(await createVideoProject(payload, actor, input.document), 201)
    }
    const transcript = params.get('transcript')
    if (transcript) return json(await captionAction(payload, actor, transcript, input))
    if (input.action === 'import')
      return json(await importEditBundle(payload, actor, input.bundle), 201)
    if (input.action === 'create') return json(await createEditProject(payload, actor), 201)
    if (!id) throw editNotFound()
    if (input.action === 'export')
      return json(await queueEditExport(payload, actor, id, input), 202)
    if (['save', 'undo', 'redo'].includes(String(input.action)))
      return json(await saveEditProject(payload, actor, id, input))
    throw new MediaWorkflowError('Select a media edit action.')
  } catch (error) {
    return failure(error)
  }
}
