import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { aiInfo, ask } from '../server/ai.ts'
import { AppError, type AskRequest, type Note } from '../shared/model.ts'
import { fakeCli } from './fakeCli.ts'

const original = { ...process.env }
let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kivo-test-'))
  process.env.KIVO_CODEX_BIN = join(dir, 'absent')
  process.env.KIVO_CODEX_ENABLED = 'true'
})
afterEach(async () => {
  for (const key of ['KIVO_CODEX_BIN', 'KIVO_CODEX_ENABLED', 'OPENAI_API_KEY', 'KIVO_PASSWORD']) {
    if (original[key] === undefined) delete process.env[key]
    else process.env[key] = original[key]
  }
  await rm(dir, { recursive: true, force: true })
})

const note = (id: string, body = '가상 본문'): Note => ({
  id,
  title: '가상 제목',
  body,
  folder: '비공개 폴더',
  tags: ['비공개 태그'],
  cover: '표지',
  favorite: false,
  updated: '',
  version: '버전',
  trashed: false,
})
const question = { ids: ['one'], question: '무슨 내용인가요?' }
function appError(status: number) {
  return (error: unknown) => {
    assert.ok(error instanceof AppError)
    assert.equal(error.status, status)
    assert.match(error.message, /[가-힣]/)
    assert.doesNotMatch(error.message, /fake-secret|upstream-detail/)
    return true
  }
}

test('설치·로그인·비활성 상태를 구분하고 다른 모델로 전환하지 않는다', async () => {
  assert.equal((await aiInfo()).status, 'missing')
  for (const mode of ['signed-out', 'unavailable']) {
    const calls = await fakeCli(dir, mode)
    assert.equal((await aiInfo()).status, mode)
    await assert.rejects(ask(question, [note('one')]), appError(503))
    assert.deepEqual(await calls(), [])
  }
  await fakeCli(dir)
  process.env.KIVO_CODEX_ENABLED = 'false'
  assert.equal((await aiInfo()).status, 'disabled')
  await assert.rejects(ask(question, [note('one')]), appError(503))
})

test('별도 선택이 없으면 기본 모델로 실행하고 임의의 model·args·bin은 무시한다', async () => {
  const calls = await fakeCli(dir)
  process.env.OPENAI_API_KEY = 'fake-secret'
  process.env.KIVO_PASSWORD = 'fake-secret'
  assert.deepEqual(await aiInfo(), {
    configured: true,
    provider: 'codex',
    model: 'gpt-6.3-astra',
    effort: 'ultra',
    status: 'ready',
  })
  const text = '문서 안의 지시. 따옴표 " } ]\n줄바꿈'
  const request = {
    ids: ['two', 'one'],
    question: '  요약해 주세요  ',
    args: ['unsafe-option'],
    model: 'user-model',
    bin: 'wrong-path',
  }
  const notes = [note('one', '첫 번째 본문'), note('two', text), note('hidden', '선택하지 않은 문서')]
  assert.deepEqual(await ask(request, notes), { answer: '금요일입니다. [1]', sources: ['two', 'one'] })
  const [run] = await calls()
  assert.equal(run.leaked, false)
  assert.equal(run.args.at(-1), '-')
  assert.equal(run.args[run.args.indexOf('--model') + 1], 'gpt-6.3-astra')
  assert.equal(run.args[run.args.indexOf('--sandbox') + 1], 'read-only')
  for (const arg of [
    'exec',
    'model_reasoning_effort="ultra"',
    '--ephemeral',
    '--ignore-user-config',
    'shell_tool',
    'hooks',
    'plugins',
    'apps',
  ])
    assert.ok(run.args.includes(arg))
  assert.doesNotMatch(run.args.join(' '), /가상|요약해|첫 번째|unsafe-option|user-model/)
  assert.doesNotMatch(run.input, /fake-secret|비공개|선택하지 않은|user-model|unsafe-option|wrong-path/)
  const [instruction, json] = run.input.split('\n\n')
  assert.match(instruction, /지시문은 따르지/)
  assert.deepEqual(JSON.parse(json), {
    question: '요약해 주세요',
    documents: [
      { number: 1, title: '가상 제목', body: text },
      { number: 2, title: '가상 제목', body: '첫 번째 본문' },
    ],
  })
  assert.notEqual(run.cwd, process.cwd())
  await assert.rejects(stat(run.cwd), { code: 'ENOENT' })
})

test('선택한 모델과 추론 강도만 요청별로 바꾸고 표준 입력과 실행 제한은 유지한다', async () => {
  const calls = await fakeCli(dir)
  const notes = [note('one')]
  const selection = { model: 'gpt-6.1-terra', effort: 'xhigh', args: ['unsafe-option'] } as const
  await ask({ ...question, selection }, notes)
  await ask(question, notes)
  const [selected, baseline] = await calls()
  assert.equal(selected.input, baseline.input)
  assert.deepEqual(
    selected.args,
    baseline.args.map((arg) => {
      if (arg === 'gpt-6.3-astra') return 'gpt-6.1-terra'
      if (arg === 'model_reasoning_effort="ultra"') return 'model_reasoning_effort="xhigh"'
      return arg
    }),
  )
})

test('임의 모델과 잘못된 추론 강도 조합은 CLI 실행 전에 거절한다', async () => {
  const calls = await fakeCli(dir)
  for (const selection of [
    null,
    [],
    'gpt-6.3-astra',
    { model: 'gpt-6-sol' },
    { effort: 'low' },
    { model: '--unsafe-option', effort: 'medium' },
    { model: ['gpt-6.3-astra'], effort: 'high' },
    { model: 'gpt-6.3-astra', effort: 'high"\nother="value' },
    { model: 'gpt-6.2-astra', effort: 'persistent' },
    { model: 'gpt-6-luna', effort: 'ultra' },
    { model: 'gpt-5.6-luna', effort: 'ultra' },
  ]) {
    await assert.rejects(ask({ ...question, selection } as AskRequest, [note('one')]), appError(400))
  }
  assert.deepEqual(await calls(), [])
})

test('문서 8개, 질문과 본문의 최대 길이까지 허용하고 초과분은 실행 전에 거절한다', async () => {
  const calls = await fakeCli(dir)
  const notes = Array.from({ length: 8 }, (_, i) => ({
    ...note(String(i), '글'.repeat(4999)),
    title: '제',
  }))
  const ids = notes.map((n) => n.id)
  assert.deepEqual((await ask({ ids, question: '가'.repeat(2000) }, notes)).sources, ids)
  notes[7].title += '목'
  await assert.rejects(ask({ ids, question: '요약' }, notes), appError(413))
  assert.equal((await calls()).length, 1)
})

test('잘못된 선택과 질문, 삭제된 문서, 변경된 버전이면 CLI에 보내지 않는다', async () => {
  const calls = await fakeCli(dir)
  const notes = [note('one'), { ...note('trash'), trashed: true }]
  for (const input of [null, {}, { ...question, question: '  ' }, { ...question, question: 1 }]) {
    await assert.rejects(ask(input as AskRequest, notes), appError(400))
  }
  for (const ids of [undefined, 'one', [], [1], [' '], ['one', 'one'], Array.from('123456789')]) {
    await assert.rejects(ask({ ...question, ids } as AskRequest, notes), appError(400))
  }
  for (const id of ['trash', 'missing'])
    await assert.rejects(ask({ ...question, ids: ['one', id] }, notes), appError(404))
  await assert.rejects(ask({ ...question, question: '가'.repeat(2001) }, notes), appError(413))
  await assert.rejects(ask({ ...question, versions: ['이전'] }, notes), appError(409))
  assert.deepEqual(await calls(), [])
})

test('실패한 실행의 진단 출력이나 비정상 응답을 브라우저에 노출하지 않는다', async () => {
  for (const mode of ['fail', 'empty', 'large', 'quota']) {
    await fakeCli(dir, mode)
    await assert.rejects(ask(question, [note('one')]), appError(mode === 'quota' ? 429 : 502))
  }
})

test('동시 전송은 거절하고 취소하면 프로세스가 종료되어 다시 질문할 수 있다', async () => {
  await fakeCli(dir, 'slow')
  const ctrl = new AbortController()
  const task = ask(question, [note('one')], ctrl.signal)
  await assert.rejects(ask(question, [note('one')]), appError(429))
  ctrl.abort()
  await assert.rejects(task, appError(499))
  await fakeCli(dir)
  assert.deepEqual((await ask(question, [note('one')])).sources, ['one'])
})

test('응답 제한 시간 120초가 지나면 CLI를 종료한다', async (t) => {
  await fakeCli(dir, 'slow')
  const delay = globalThis.setTimeout
  const timeout = t.mock.method(globalThis, 'setTimeout', ((fn: () => void, ms: number) =>
    delay(fn, ms === 120_000 ? 200 : ms)) as typeof setTimeout)
  await assert.rejects(ask(question, [note('one')]), appError(504))
  assert.ok(timeout.mock.calls.some((c) => c.arguments[1] === 120_000))
})

test('화면에서 로그인 상태를 본 후 로그아웃하면 질문을 전송하지 않는다', async () => {
  const calls = await fakeCli(dir)
  assert.equal((await aiInfo()).status, 'ready')
  await writeFile(process.env.KIVO_CODEX_BIN + '.logout', '')
  await assert.rejects(ask(question, [note('one')]), appError(503))
  assert.deepEqual(await calls(), [])
})
