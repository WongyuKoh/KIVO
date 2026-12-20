import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import {
  AppError,
  defaultSelection,
  parseSelection,
  type CliInfo,
  type CliStatus,
  type ModelSelection,
} from '../shared/model.ts'

const maxBytes = 1024 * 1024
const executionOptions = [
  '--sandbox',
  'read-only',
  '--ignore-user-config',
  '--skip-git-repo-check',
  '--ephemeral',
  '--color',
  'never',
  '-c',
  'web_search="disabled"',
  '-c',
  'project_doc_max_bytes=0',
  ...[
    'shell_tool',
    'unified_exec',
    'shell_snapshot',
    'hooks',
    'plugins',
    'apps',
    'computer_use',
    'browser_use',
    'image_generation',
    'view_image',
    'multi_agent',
  ].flatMap((feature) => ['--disable', feature]),
  '-',
]

async function executable() {
  const explicit = process.env.KIVO_CODEX_BIN?.trim()
  const paths = explicit
    ? [explicit]
    : [
        ...(process.env.PATH ?? '').split(delimiter),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        join(homedir(), '.local/bin'),
      ]
        .filter(isAbsolute)
        .map((dir) => join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex'))
  for (const file of new Set(paths)) {
    if (!isAbsolute(file)) continue
    try {
      await access(file, constants.X_OK)
      if ((await stat(file)).isFile()) return file
    } catch {
      /* The CLI may be installed in another directory. */
    }
  }
}

function environment() {
  // Keep the local CLI's login, never forward KIVO credentials or arbitrary environment settings.
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'CODEX_HOME',
    'USERPROFILE',
    'SystemRoot',
    'APPDATA',
    'LOCALAPPDATA',
    'TMP',
    'TEMP',
    'XDG_CONFIG_HOME',
    'XDG_RUNTIME_DIR',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'SSL_CERT_FILE',
    'NODE_EXTRA_CA_CERTS',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

type Result = { code: number | null; output: string; diagnostic: string }
async function run(file: string, args: string[], input: string, timeout: number, signal?: AbortSignal) {
  const dir = await mkdtemp(join(tmpdir(), 'kivo-cli-'))
  try {
    return await new Promise<Result>((resolve, reject) => {
      if (signal?.aborted) return reject(new AppError(499, '질문이 취소되었습니다.'))
      const group = process.platform !== 'win32'
      const child = spawn(file, args, {
        cwd: dir,
        env: environment(),
        shell: false,
        detached: group,
        windowsHide: true,
      })
      const output: Buffer[] = []
      let diagnostic = '',
        size = 0,
        failure: AppError | undefined
      function cancel(error: AppError) {
        if (failure) return
        failure = error
        // The npm launcher can have a separate native Codex subprocess.
        if (group && child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL')
            return
          } catch {
            /* Already exited. */
          }
        }
        child.kill('SIGKILL')
      }
      const aborted = () => cancel(new AppError(499, '질문이 취소되었습니다.'))
      signal?.addEventListener('abort', aborted, { once: true })
      const timer = setTimeout(
        () => cancel(new AppError(504, 'Codex 응답 시간이 지났습니다. 다시 시도해 주세요.')),
        timeout,
      )
      child.on('error', () => {
        failure = new AppError(503, 'Codex CLI를 실행할 수 없습니다. 설치 경로를 확인하세요.')
      })
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes)
          cancel(new AppError(502, 'Codex 응답이 너무 깁니다. 질문 범위를 줄여 주세요.'))
        else output.push(chunk)
      })
      // The diagnostic stream can echo the prompt. Never log it or send it to the browser.
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (text: string) => {
        diagnostic = (diagnostic + text).slice(-4096)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', aborted)
        if (failure) reject(failure)
        else resolve({ code, output: Buffer.concat(output).toString('utf8').trim(), diagnostic })
      })
      child.stdin.on('error', () => {
        /* An early exit is reported through close. */
      })
      child.stdin.end(input)
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

let cache: { file: string; until: number; status: Promise<CliStatus> } | undefined
async function login(file: string): Promise<CliStatus> {
  try {
    const result = await run(file, ['login', 'status'], '', 8000)
    const message = result.output + ' ' + result.diagnostic
    if (/not logged in|not signed in|logged out/i.test(message)) return 'signed-out'
    if (result.code !== 0) return 'unavailable'
    // Use the requested ChatGPT session only, even if unrelated API credentials exist.
    return /logged in using chatgpt/i.test(message) ? 'ready' : 'signed-out'
  } catch {
    return 'unavailable'
  }
}

function info(status: CliStatus): CliInfo {
  return { configured: status === 'ready', provider: 'codex', ...defaultSelection, status }
}
async function connection(recheckLogin = false) {
  if (process.env.KIVO_CODEX_ENABLED?.trim().toLowerCase() === 'false') return { info: info('disabled') }
  const file = await executable()
  if (!file) return { info: info('missing') }
  if (recheckLogin || !cache || cache.file !== file || cache.until <= Date.now()) {
    cache = { file, until: Date.now() + 30_000, status: login(file) }
  }
  return { file, info: info(await cache.status) }
}
export async function aiInfo() {
  return (await connection()).info
}

let busy = false
export async function runCodex(
  prompt: string,
  selection: ModelSelection = defaultSelection,
  signal?: AbortSignal,
) {
  const selected = parseSelection(selection)
  if (!selected) throw new AppError(400, '설정에서 지원하는 모델과 추론 강도를 선택하세요.')
  if (busy) throw new AppError(429, '진행 중인 Codex 질문이 끝나면 다시 보내세요.')
  busy = true
  try {
    // A previous tab may still show the 30-second status cache after a logout.
    const { info: state, file } = await connection(true)
    if (state.status === 'disabled') throw new AppError(503, '서버에서 Codex CLI 사용이 꺼져 있습니다.')
    if (state.status === 'signed-out')
      throw new AppError(503, '서버에서 codex login으로 ChatGPT 계정에 로그인하세요.')
    if (!file || !state.configured)
      throw new AppError(503, '서버의 Codex CLI 설치와 실행 경로를 확인하세요.')
    const args = [
      '--ask-for-approval',
      'never',
      'exec',
      '--model',
      selected.model,
      '-c',
      `model_reasoning_effort="${selected.effort}"`,
      ...executionOptions,
    ]
    const result = await run(file, args, prompt, 120_000, signal)
    if (result.code !== 0 || !result.output) {
      cache = undefined
      if (/usage limit|rate limit|quota exceeded/i.test(result.diagnostic))
        throw new AppError(429, 'Codex 사용량 한도를 확인한 뒤 다시 시도하세요.')
      if (/not logged in|login required|unauthorized/i.test(result.diagnostic))
        throw new AppError(503, 'Codex에 다시 로그인해 주세요.')
      throw new AppError(
        502,
        'Codex에서 답변을 받지 못했습니다. CLI 버전과 계정에서 사용할 수 있는 모델·추론 강도를 확인하세요.',
      )
    }
    return result.output
  } finally {
    busy = false
  }
}
