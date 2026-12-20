import { randomUUID } from 'node:crypto'
import express, { type Request } from 'express'
import { AppError } from '../shared/model.ts'
import type { Vault } from './vault.ts'
import type { Mounts } from './mounts.ts'
import { pickedRoot } from './folders.ts'

type Folder = { vault: Vault; name: string }

export function mountRouter(
  mounts: Mounts,
  selected: (req: Request) => Promise<Folder>,
  picker?: () => Promise<Folder>,
) {
  const api = express.Router()
  // Only a recent native selection can authorize a new source. Do not expose
  // its absolute path to the client or accept one from the request.
  const tickets = new Map<string, { source: Vault; expires: number; session: string }>()
  const session = (req: Request) =>
    req.headers.cookie?.match(/(?:^|;\s*)kivo=([a-f0-9]{64})(?:;|$)/)?.[1] ?? ''
  api.use((req, _res, next) => {
    if (!picker || !['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) {
      throw new AppError(403, '폴더 연결은 KIVO가 실행 중인 Mac에서 관리할 수 있습니다.')
    }
    for (const [id, ticket] of tickets) if (ticket.expires <= Date.now()) tickets.delete(id)
    next()
  })
  api.get('/', async (req, res) => {
    const { vault } = await selected(req)
    const [items, notes] = await Promise.all([mounts.list(vault), vault.list()])
    const folders = new Set<string>()
    for (const note of notes) {
      if (!note.folder || note.trashed) continue
      const parts = note.folder.split('/')
      for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join('/'))
    }
    res.json({ mounts: items, folders: [...folders].sort((a, b) => a.localeCompare(b, 'ko')) })
  })
  api.post('/select', async (req, res) => {
    const { vault, name } = await picker!()
    await pickedRoot(vault.root)
    const ticket = randomUUID()
    tickets.set(ticket, { source: vault, expires: Date.now() + 10 * 60_000, session: session(req) })
    res.json({ ticket, name: name.normalize() })
  })
  api.post('/', async (req, res) => {
    const { ticket, folder } = req.body ?? {}
    const item = tickets.get(ticket)
    if (!item || item.session !== session(req)) throw new AppError(400, '연결할 폴더를 다시 선택하세요.')
    tickets.delete(ticket)
    try {
      const { vault } = await selected(req)
      await pickedRoot(item.source.root)
      await mounts.add(vault, item.source, folder)
      res.status(201).json({ ok: true })
    } catch (error) {
      tickets.set(ticket, item)
      throw error
    }
  })
  api.post('/remove', async (req, res) => {
    const { vault } = await selected(req)
    await mounts.remove(vault, req.body?.id)
    res.json({ ok: true })
  })
  return api
}
