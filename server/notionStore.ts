import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const version = Buffer.from([1])
const maxBytes = 8 * 1024 * 1024
const invalid = () => new Error('Notion 로그인 저장소를 사용할 수 없습니다.')

function missing(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT') throw error
}

// 없는 상위 폴더도 링크를 통과해 만들지 않도록 먼저 기존 경로를 검사한다.
async function prepare(path: string, create: boolean, store = true): Promise<boolean> {
  let info = await lstat(path).catch(missing)
  if (store || !info) {
    if (!(await prepare(dirname(path), create, false))) return false
  }
  if (!info) {
    if (!create) return false
    await mkdir(path, { mode: 0o700 })
    info = await lstat(path)
  }
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (store ? (info.mode & 0o7777) !== 0o700 : (info.mode & 0o022) !== 0) ||
    (await realpath(path)) !== path
  )
    throw invalid()
  return true
}

async function readPrivate(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    missing,
  )
  if (!file) return
  try {
    const info = await file.stat()
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o7777) !== 0o600 ||
      info.size > limit
    )
      throw invalid()
    return await file.readFile()
  } finally {
    await file.close()
  }
}

// 버전 1바이트, IV 12바이트, 인증 태그 16바이트, 암호문 순으로 기록한다.
function encrypt(key: Buffer, entries: readonly unknown[]) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(version)
  const encrypted = cipher.update(JSON.stringify(entries))
  const end = cipher.final()
  return Buffer.concat([version, iv, cipher.getAuthTag(), encrypted, end])
}

function decrypt(key: Buffer, data: Buffer): unknown[] {
  if (data[0] !== version[0] || data.length <= 29) throw invalid()
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(1, 13), { authTagLength: 16 })
  cipher.setAAD(version)
  cipher.setAuthTag(data.subarray(13, 29))
  const plain = Buffer.concat([cipher.update(data.subarray(29)), cipher.final()])
  const entries = JSON.parse(plain.toString('utf8'))
  if (!Array.isArray(entries)) throw invalid()
  return entries
}

export function createNotionStore(directory: string) {
  const dir = resolve(directory)
  const keyFile = join(dir, 'notion.key')
  const dataFile = join(dir, 'connections.enc')

  // 갱신과 연결 해제 때도 기존 암호문을 인증한 뒤에만 변경한다.
  async function read(create: boolean) {
    if (!(await prepare(dir, create))) return { entries: [] }
    const key = await readPrivate(keyFile, 32)
    const data = await readPrivate(dataFile, maxBytes)
    if (key && key.length !== 32) throw invalid()
    if (!data) return { entries: [], key }
    if (!key) throw invalid()
    return { entries: decrypt(key, data), key }
  }

  return {
    async load(): Promise<unknown[]> {
      try {
        return (await read(false)).entries
      } catch {
        throw invalid()
      }
    },
    async save(entries: readonly unknown[]): Promise<void> {
      try {
        const current = await read(entries.length > 0)
        if (!entries.length) {
          if (current.key) {
            await unlink(dataFile).catch(missing)
            await unlink(keyFile)
          }
          return
        }
        const key = current.key ?? randomBytes(32)
        const data = encrypt(key, entries)
        if (data.length > maxBytes) throw invalid()
        const options = { mode: 0o600, flag: 'wx', flush: true }
        if (!current.key) await writeFile(keyFile, key, options)
        const temp = dataFile + '.' + randomBytes(16).toString('hex') + '.tmp'
        try {
          await writeFile(temp, data, options)
          await rename(temp, dataFile)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await unlink(temp).catch(() => {})
          throw error
        }
      } catch {
        throw invalid()
      }
    },
  }
}
