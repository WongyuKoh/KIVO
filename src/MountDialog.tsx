import { useEffect, useState } from 'react'
import { FolderOpen, FolderSymlink, Unlink } from 'lucide-react'
import type { Space } from '../shared/spaces'
import { request, errorText } from './api'
import { Dialog, IconButton } from './ui'

type Source = { ticket: string; name: string }
type Locations = {
  mounts: { id: string; name: string; folder: string; available: boolean }[]
  folders: string[]
}

export function MountDialog({ close, refresh }: { close: () => void; refresh: () => Promise<void> }) {
  const current = new URLSearchParams(location.search).get('space') ?? 'default'
  const [id, setId] = useState(current)
  const [spaces, setSpaces] = useState<Space[]>([])
  const [locations, setLocations] = useState<Locations>()
  const [source, setSource] = useState<Source>()
  const [parent, setParent] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const query = '?space=' + encodeURIComponent(id)
  const path = [parent.trim(), name.trim()].filter(Boolean).join('/')
  useEffect(() => {
    let active = true
    setLocations(undefined)
    setError('')
    Promise.all([request<{ spaces: Space[] }>('spaces'), request<Locations>('mounts' + query)]).then(
      ([list, result]) => {
        if (!active) return
        setSpaces(list.spaces)
        setLocations(result)
      },
      (err) => {
        if (active) setError(errorText(err))
      },
    )
    return () => {
      active = false
    }
  }, [query, revision])
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  async function choose() {
    const selected = await request<Source>('mounts/select', {})
    setSource(selected)
    setName(selected.name)
  }
  async function connect() {
    if (!source || !name.trim()) return
    await request('mounts' + query, { ticket: source.ticket, folder: path })
    const params = new URLSearchParams({ reveal: path.normalize() })
    if (id !== 'default') params.set('space', id)
    location.assign('/?' + params + '#all')
  }
  async function remove(mount: Locations['mounts'][number]) {
    if (!confirm('‘' + mount.folder + '’ 연결을 해제할까요? 원본 파일은 그대로 남습니다.')) return
    await request('mounts/remove' + query, { id: mount.id })
    setRevision((n) => n + 1)
    if (id === current) await refresh()
  }
  return (
    <Dialog title="폴더 연결" close={busy ? () => {} : close}>
      <form
        className="fields mount-fields"
        onSubmit={(e) => {
          e.preventDefault()
          void run(connect)
        }}
      >
        <button type="button" className="outline" data-focus disabled={busy} onClick={() => run(choose)}>
          <FolderOpen />
          {source ? source.name + ' · 다시 선택' : 'Mac에서 폴더 선택'}
        </button>
        <p>원본 마크다운 파일을 직접 엽니다. 편집과 휴지통 이동은 Mac에도 반영됩니다.</p>
        <label>
          워크스페이스
          <select
            value={id}
            disabled={busy}
            onChange={(e) => {
              setId(e.target.value)
              setParent('')
            }}
          >
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {source && (
          <>
            <label>
              상위 폴더
              <input
                list="mount-folders"
                value={parent}
                disabled={busy}
                placeholder="최상위 또는 새 경로 입력"
                onChange={(e) => setParent(e.target.value)}
              />
            </label>
            <datalist id="mount-folders">
              {locations?.folders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            <label>
              표시할 폴더 이름
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                disabled={busy}
                pattern="[^/]+"
              />
            </label>
            <p className="mount-path">
              <FolderSymlink />
              {spaces.find((s) => s.id === id)?.name} / {path}
            </p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {source && (
          <div className="actions">
            <button type="button" disabled={busy} className="outline" onClick={close}>
              취소
            </button>
            <button className="primary" disabled={busy || !name.trim() || !locations}>
              연결하기
            </button>
          </div>
        )}
        {Boolean(locations?.mounts.length) && (
          <section className="mount-list">
            <h3>연결된 폴더</h3>
            {locations?.mounts.map((m) => (
              <div key={m.id} className="between">
                <span>
                  {m.folder}
                  <small>{m.available ? m.name : '원본을 찾을 수 없습니다'}</small>
                </span>
                <IconButton
                  disabled={busy}
                  label={m.folder + ' 연결 해제'}
                  onClick={() => run(() => remove(m))}
                >
                  <Unlink />
                </IconButton>
              </div>
            ))}
          </section>
        )}
      </form>
    </Dialog>
  )
}
