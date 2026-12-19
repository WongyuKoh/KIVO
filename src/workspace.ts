import { useEffect, useRef, useState } from 'react'
import type { Draft, Note, Workspace } from '../shared/model'
import { asDraft } from '../shared/model'
import { ApiError, errorText, request } from './api'

export function useWorkspace() {
  const [data, setData] = useState<Workspace>()
  const [login, setLogin] = useState(false)
  const [offline, setOffline] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [pending, setPending] = useState<Note>()
  const latest = useRef<Note | undefined>(undefined)
  const running = useRef<Promise<boolean> | undefined>(undefined)
  const saved = useRef<{ from: Note; to: Note } | undefined>(undefined)
  const justSaved = (note: Note) => (saved.current?.from === note ? saved.current.to : note)
  const revision = useRef(0)
  const mounted = useRef(true)
  const lastSeen = useRef('')
  const loading = useRef(false)
  const local = (note?: Note) => {
    latest.current = note
    setPending(note)
  }

  async function refresh() {
    if (loading.current) return
    loading.current = true
    const ticket = ++revision.current
    try {
      const ws = await request<Workspace | null>('workspace?since=' + lastSeen.current)
      if (ticket !== revision.current || !mounted.current) return
      if (ws) {
        lastSeen.current = ws.version
        setData(ws)
      }
      setOffline('')
      setLogin(false)
    } catch (err) {
      if (ticket !== revision.current || !mounted.current) return
      if (err instanceof ApiError && err.status === 401) setLogin(true)
      else setOffline(errorText(err))
    } finally {
      loading.current = false
    }
  }

  function received(note: Note) {
    lastSeen.current = ''
    revision.current++
    setData((ws) => ws && { ...ws, notes: [note, ...ws.notes.filter((n) => n.id !== note.id)] })
    setOffline('')
  }

  async function drain() {
    setSaving(true)
    try {
      while (latest.current) {
        const change = latest.current
        const updated = await request<Note>('notes/' + encodeURIComponent(change.id), change, 'PUT')
        saved.current = { from: change, to: updated }
        received(updated)
        // Keystrokes received during a write belong to the next revision.
        if (change === latest.current) local()
        else if (latest.current) local({ ...latest.current, version: updated.version })
      }
      setSaveError('')
      return true
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setLogin(true)
      setSaveError(errorText(err))
      return false
    } finally {
      running.current = undefined
      setSaving(false)
    }
  }

  function flush() {
    if (!latest.current) return Promise.resolve(true)
    return (running.current ??= drain())
  }

  function change(note: Note, patch: Partial<Draft>) {
    if (latest.current && latest.current.id !== note.id) return
    local({ ...(latest.current ?? note), ...patch })
  }

  async function create(draft: Draft) {
    const note = await request<Note>('notes', draft)
    received(note)
    return note
  }

  async function trash(note: Note, trashed: boolean) {
    const updated = await request<Note>(
      'notes/' + encodeURIComponent(note.id),
      { ...note, trashed },
      'PUT',
    )
    received(updated)
  }

  async function copyPending() {
    const current = latest.current!
    const note = await create({
      ...asDraft(current),
      title: current.title.trim().slice(0, 60) + ' 사본 ' + Date.now().toString().slice(-6),
    })
    if (current === latest.current) discard()
    return note
  }

  function discard() {
    local()
    setSaveError('')
    void refresh()
  }

  useEffect(() => {
    if (!pending || saveError) return
    const timer = window.setTimeout(flush, 600)
    return () => window.clearTimeout(timer)
  }, [pending, saveError])

  useEffect(() => {
    mounted.current = true
    void refresh()
    const sync = () => {
      if (!document.hidden && !running.current) void refresh()
    }
    const timer = window.setInterval(sync, 5000)
    const leave = (e: BeforeUnloadEvent) => {
      if (latest.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    const visibility = () => {
      if (document.hidden && latest.current) void flush()
      else sync()
    }
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('beforeunload', leave)
    return () => {
      mounted.current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('beforeunload', leave)
    }
  }, [])

  return {
    data,
    pending,
    saving,
    saveError,
    login,
    offline,
    refresh,
    create,
    trash,
    change,
    flush,
    discard,
    copyPending,
    justSaved,
  }
}
