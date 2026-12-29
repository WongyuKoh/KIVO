import { useRef, useState } from 'react'
import { ArrowUpRight, ChevronDown, KeyRound } from 'lucide-react'
import type { NotionSpace } from '../shared/notion'
import { errorText, request } from './api'
import { isKivoApp, openExternal } from './platform'
import './NotionConnect.css'

type Props = {
  login: boolean
  failed: boolean
  busy: boolean
  run: (action: () => Promise<void>) => Promise<void>
  error?: Error
  open: (space: NotionSpace) => void
  close: () => void
}

export function NotionConnect({ login, failed, busy, run, error, open, close }: Props) {
  const token = useRef<HTMLInputElement>(null)
  const desktop = (window as Window & { kivoDesktop?: boolean }).kivoDesktop === true
  const app = isKivoApp()
  const [manual, setManual] = useState(!login)
  const [name, setName] = useState('')
  const [retry, setRetry] = useState(failed)
  const [authorizing, setAuthorizing] = useState(false)
  async function authorize() {
    setRetry(false)
    if (token.current) token.current.value = ''
    if (desktop) {
      // Start and finish OAuth in the same browser so the callback has its nonce cookie.
      window.open('/?notion=connect', '_blank', 'noopener,noreferrer')
      return
    }
    if (app) {
      openExternal(location.origin + '/?notion=connect')
      return
    }
    setAuthorizing(true)
    try {
      const { url } = await request<{ url: string }>('notion/authorize', {})
      const target = new URL(url)
      if (
        target.username ||
        target.password ||
        !['https://api.notion.com/v1/oauth/authorize', 'https://mcp.notion.com/authorize'].includes(
          target.origin + target.pathname,
        )
      )
        throw new Error('Notion 로그인 주소를 확인할 수 없습니다.')
      location.assign(target.href)
    } finally {
      setAuthorizing(false)
    }
  }
  async function connect() {
    setRetry(false)
    const value = token.current!.value.trim()
    token.current!.value = ''
    if (!value) throw new Error('개인 액세스 토큰을 입력하세요.')
    open(await request<NotionSpace>('notion/connect', { token: value, name: name.trim() || undefined }))
  }
  return (
    <section className="notion-connect">
      {login ? (
        <>
          <p>
            Notion에서 로그인한 뒤 연결할 워크스페이스와 접근 권한을 확인하세요. 개인 토큰을 만들 필요가
            없습니다.
          </p>
          <button
            className="primary sign-in-notion"
            data-focus
            type="button"
            disabled={busy}
            onClick={() => run(authorize)}
          >
            {authorizing
              ? '로그인 페이지 여는 중…'
              : desktop || app
                ? '브라우저에서 Notion 연결'
                : 'Notion으로 로그인'}
            <ArrowUpRight />
          </button>
          {(desktop || app) && (
            <p>연결이 끝나면 KIVO로 돌아와 워크스페이스 목록을 다시 열어 주세요.</p>
          )}
        </>
      ) : (
        <p>
          이 서버에서는 Notion 로그인을 사용할 수 없습니다. 아래 안내에 따라 개인 액세스 토큰으로
          연결하세요.
        </p>
      )}
      <p className="notion-permissions">
        KIVO는 인증 정보를 서버에 암호화해 저장하고 재시작 후에도 연결을 유지합니다. 이 서버에 접속할 수
        있는 사람은 연결한 페이지를 읽을 수 있습니다. KIVO는 Notion 원본을 수정하지 않습니다.
      </p>
      {retry && (
        <p role="alert">
          로그인이 취소되었거나 연결을 완료하지 못했습니다. 다시 시도하거나 토큰으로 연결하세요.
        </p>
      )}
      {error && <p role="alert">{errorText(error)}</p>}
      {login && (
        <button
          type="button"
          className="token-toggle"
          aria-expanded={manual}
          aria-controls="notion-token"
          disabled={busy}
          onClick={() => setManual(!manual)}
        >
          <KeyRound />
          개인 토큰으로 연결하기
          <ChevronDown />
        </button>
      )}
      {manual && (
        <form
          id="notion-token"
          className="fields space-form"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            void run(connect)
          }}
        >
          <div className="token-guide">
            <h3>개인 액세스 토큰 발급 방법</h3>
            <ol>
              <li>
                <a
                  className="link"
                  href="https://www.notion.so/developers/tokens"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Notion 토큰 발급 페이지
                  <ArrowUpRight />
                </a>
                에서 로그인하고 <strong>New token</strong>을 누르세요.
              </li>
              <li>
                이름에 <strong>KIVO</strong>를 입력하고 연결할 워크스페이스를 선택하세요.
              </li>
              <li>
                권한은 <strong>Notion API</strong>만 선택하고 만료 기간을 정하세요.
              </li>
              <li>
                <strong>Create token</strong>을 누르고 한 번만 표시되는 토큰을 복사해 아래에
                붙여넣으세요.
              </li>
            </ol>
            <p>발급 버튼이나 API 권한이 보이지 않으면 워크스페이스 관리자에게 발급 권한을 확인하세요.</p>
          </div>
          <label>
            개인 액세스 토큰 (PAT)
            <input
              ref={token}
              required
              type="password"
              autoComplete="off"
              disabled={busy}
              placeholder="발급받은 토큰 붙여넣기"
            />
          </label>
          <label>
            표시 이름 (선택)
            <input
              value={name}
              disabled={busy}
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
              placeholder="Notion 워크스페이스 이름 사용"
            />
          </label>
          <p>토큰은 내 계정의 권한으로 동작합니다. 다른 사람과 공유하지 마세요.</p>
          <div className="actions">
            <button className="outline" type="button" disabled={busy} onClick={close}>
              취소
            </button>
            <button className="primary" disabled={busy}>
              {busy && !authorizing ? '연결 중…' : '연결'}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
