import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

interface Invocation {
  args: string[]
  input: string
  cwd: string
  leaked: boolean
}

// A self-contained executable fixture, so tests never use a developer's login.
export async function fakeCli(dir: string, mode = 'ok') {
  const file = join(dir, 'mock codex ' + mode + '.cjs')
  await writeFile(
    file,
    `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const mode = ${JSON.stringify(mode)}
if (args.join(' ') === 'login status') {
  if (fs.existsSync(__filename+'.logout') || mode === 'signed-out') {console.error('Not logged in'); process.exit(1)}
  if (mode === 'unavailable') {console.error('internal failure'); process.exit(2)}
  console.error('Logged in using ChatGPT')
  process.exit(0)
}
if (!args.includes('exec'))process.exit(2)
const input = fs.readFileSync(0, 'utf8')
const leaked = ['KIVO_PASSWORD','OPENAI_API_KEY','NODE_OPTIONS'].some(key => key in process.env)
fs.appendFileSync(__filename+'.jsonl',JSON.stringify({input,args,cwd:process.cwd(),leaked})+'\\n')
console.error('fake-secret upstream-detail')
switch(mode){
  case 'fail': process.exit(1); break
  case 'empty': break
  case 'large': console.log('x'.repeat(2 * 1024 * 1024));break
  case 'slow': setInterval(()=>{},1000); break
  case 'quota': console.error('usage limit exceeded'); process.exit(1); break
  default: console.log('금요일입니다. [1]')
}
`,
    { mode: 0o700 },
  )
  process.env.KIVO_CODEX_BIN = file
  process.env.KIVO_CODEX_ENABLED = 'true'
  return async (): Promise<Invocation[]> => {
    try {
      const lines = await readFile(file + '.jsonl', 'utf8')
      return lines
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
  }
}
