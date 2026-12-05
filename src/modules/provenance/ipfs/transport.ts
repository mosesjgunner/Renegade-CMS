import { localIpfsEndpoint } from '../config'
import { maxPublicBlock, rawCid } from './raw'

import { isReleaseBlock, type ReleaseBlock } from './snapshot'

async function rpc(path: string, options?: FormData) {
  const endpoint = localIpfsEndpoint()
  if (!endpoint) throw new Error('IPFS is disabled.')
  return fetch(endpoint + path, {
    method: 'POST',
    redirect: 'error',
    body: options,
    signal: AbortSignal.timeout(5000),
  })
}

async function bytes(response: Response, max: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks)
      size += value.byteLength
      if (size > max) {
        await reader.cancel()
        throw new Error('IPFS response exceeded its cap.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return JSON.parse(Buffer.from(await bytes(response, 8192)).toString('utf8')) as Record<
    string,
    unknown
  >
}

export async function ownedNode(): Promise<string> {
  const expected = process.env.RENEGADE_IPFS_NODE_ID
  if (!expected || !/^[a-zA-Z0-9]{32,128}$/.test(expected))
    throw new Error('An owned IPFS node must be configured.')
  const response = await rpc('id')
  if (!response.ok || (await json(response)).ID !== expected)
    throw new Error('Configured IPFS node did not match.')
  return expected
}

async function pinned(cid: string): Promise<boolean> {
  if (!/^bafkrei[a-z2-7]{52}$/.test(cid)) throw new Error('Invalid raw CID.')
  const response = await rpc('pin/ls?arg=' + cid + '&type=all')
  const result = await json(response)
  if (response.ok) {
    if (!result.Keys || typeof result.Keys !== 'object' || Array.isArray(result.Keys))
      throw new Error('Unrecognized IPFS state response.')
    const type = (result.Keys as Record<string, { Type?: string }>)[cid]?.Type
    if (type === 'recursive' || type === 'direct') return true
    if (type) throw new Error('The block is pinned by another graph or unknown type.')
    return false
  }
  if (
    response.status === 500 &&
    typeof result.Message === 'string' &&
    /not pinned/i.test(result.Message)
  )
    return false
  throw new Error('IPFS pin state not verified.')
}

export async function pinPublicBlock(block: ReleaseBlock): Promise<void> {
  if (
    !isReleaseBlock(block) ||
    block.bytes.length > maxPublicBlock ||
    rawCid(block.bytes) !== block.cid
  )
    throw new Error('Only a verified public release block can be pinned.')
  await ownedNode()
  if (!(await pinned(block.cid))) {
    const form = new FormData()
    form.set('file', new Blob([Buffer.from(block.bytes)]), 'public-image.webp')
    const output = await rpc('block/put?cid-codec=raw&mhtype=sha2-256&mhlen=32&pin=true', form)
    if (!output.ok || (await json(output)).Key !== block.cid)
      throw new Error('IPFS receipt did not match the CID.')
  }
  const readback = await rpc('block/get?arg=' + block.cid)
  if (
    !readback.ok ||
    rawCid(await bytes(readback, maxPublicBlock)) !== block.cid ||
    !(await pinned(block.cid))
  )
    throw new Error('IPFS local readback did not verify.')
}

export async function unpinOwnedBlock(cid: string) {
  await ownedNode()
  if (!(await pinned(cid))) return
  // A raw block has no children. Kubo's recursive parameter also removes its direct pin.
  const response = await rpc('pin/rm?arg=' + cid)
  const result = await json(response)
  if (
    !response.ok ||
    !Array.isArray(result.Pins) ||
    !result.Pins.includes(cid) ||
    (await pinned(cid))
  )
    throw new Error('Unpin not verified.')
}
