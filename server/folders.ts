import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, resolve, relative, isAbsolute, sep, parse } from 'node:path'
import { lstat, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { AppError } from '../shared/model.ts'
import { Vault } from './vault.ts'

function inside(parent: string, child: string) {
  const path = relative(parent, child)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

async function documentRoot(path: string) {
  const root = await realpath(path).catch(() => {
    throw new AppError(400, '지정한 문서 폴더를 찾을 수 없습니다.')
  })
  if (
    !(await stat(root)).isDirectory() ||
    root === parse(root).root ||
    root === homedir() ||
    ['public', 'dist'].some((dir) => inside(resolve(dir), root))
  ) {
    throw new AppError(
      400,
      '공개 웹 폴더나 전체 홈 대신 마크다운 문서가 있는 하위 폴더를 선택해 주세요.',
    )
  }
  return root
}

// 선택할 때와 다시 열 때 같은 검사를 거친다. 링크를 해석한 뒤 원래 경로를 잃지 않게 한다.
export async function pickedRoot(path: string) {
  const root = await documentRoot(path)
  const source = resolve(path)
  const parts = inside(process.cwd(), root) ? relative(process.cwd(), root) : root
  if (
    !(await lstat(source)).isDirectory() ||
    (source !== root && (process.platform !== 'darwin' || source.normalize() !== root.normalize())) ||
    basename(root).startsWith('.') ||
    parts.split(sep).some((part) => part.startsWith('.'))
  ) {
    throw new AppError(400, '숨김 폴더나 심볼릭 링크는 연결할 수 없습니다.')
  }
  return root
}

export async function openFolder(path: string) {
  const root = await documentRoot(path)
  const vault = new Vault(root)
  await vault.list()
  return { vault, name: basename(root) }
}

// Only a local Mac can show this trusted OS picker. The HTTP body never supplies a path.
let picking = false
export async function chooseFolder() {
  if (picking) throw new AppError(409, '이미 폴더 선택 창이 열려 있습니다.')
  picking = true
  try {
    const { stdout } = await promisify(execFile)(
      '/usr/bin/osascript',
      [
        '-e',
        'POSIX path of (choose folder with prompt "KIVO에서 읽고 편집할 마크다운 문서 폴더를 선택하세요.")',
      ],
      { timeout: 100_000 },
    )
    const root = await pickedRoot(stdout.trimEnd())
    return { vault: new Vault(root), name: basename(root) }
  } catch (err) {
    if (err instanceof AppError) throw err
    throw new AppError(400, '폴더를 열지 못했거나 선택을 취소했습니다.')
  } finally {
    picking = false
  }
}
