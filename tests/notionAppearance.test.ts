import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { notionAppearance } from '../server/notionAppearance.ts'

test('Notion 화면 설정은 해당 페이지의 그림과 표시 이름만 읽는다', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kivo-display-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'notion-appearance')
  await mkdir(dir)
  const id = randomUUID(),
    link = randomUUID().replaceAll('-', '')
  const file = join(dir, id + '.json')
  const icon = 'data:image/png;base64,Zm9v'
  await writeFile(
    file,
    JSON.stringify({
      icon,
      cover: 'https://example.com/ignored',
      markdown: '본문',
      links: {
        [link]: { label: '웹 사이트', icon: '🌏', url: 'https://example.com' },
        other: { label: '다른 페이지' },
      },
    }),
  )
  assert.deepEqual(await notionAppearance(root, id), {
    icon,
    cover: undefined,
    links: { [link]: { label: '웹 사이트', icon: '🌏' } },
  })
  for (const key of ['../' + id, id + '.json', randomUUID(), ''])
    assert.equal(await notionAppearance(root, key), undefined)
  const another = randomUUID()
  await symlink(file, join(dir, another + '.json'))
  assert.equal(await notionAppearance(root, another), undefined)
  await writeFile(file, '{')
  assert.equal(await notionAppearance(root, id), undefined)
})
