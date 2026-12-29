import { randomBytes } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { link, lstat, open, unlink, type FileHandle } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Request, Response } from 'express'
import { AppError } from '../shared/model.ts'
import { checkDirectory, ensureDirectory } from './vault.ts'

const maxBytes = 100 * 1024 * 1024
const types = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.m4v', 'video/mp4'],
  ['.ogv', 'video/ogg'],
])

function mediaPath(input: unknown, upload = false) {
  if (typeof input !== 'string') throw new AppError(400, '파일 이름이 필요합니다.')
  const parts = input.split('/')
  if (
    (upload && parts.length !== 1) ||
    parts.some(
      (part) =>
        !part.trim() ||
        part.startsWith('.') ||
        /[\\:\x00-\x1f\x7f]/.test(part) ||
        Buffer.byteLength(part) > 255,
    )
  ) {
    throw new AppError(400, '파일 경로를 확인해 주세요.')
  }
  const extension = extname(input).toLowerCase()
  const type = types.get(extension)
  if (!type) throw unsupported()
  return { parts, extension, type }
}

function unsupported() {
  return new AppError(415, '지원하는 이미지나 동영상 형식인지 확인해 주세요.')
}

// ISO 미디어 컨테이너는 ftyp의 주 브랜드와 호환 브랜드를 함께 확인한다.
function matchesBrand(type: string, header: Buffer, size: number) {
  if (header.toString('latin1', 4, 8) !== 'ftyp') return false
  const length = header.readUInt32BE()
  if (length < 16 || length % 4 || length > header.length || length >= size) return false
  const brands = [header.toString('latin1', 8, 12)]
  for (let i = 16; i < length; i += 4) brands.push(header.toString('latin1', i, i + 4))
  if (brands.includes('avif') || brands.includes('avis')) return type === 'image/avif'
  if (brands.includes('qt  ')) return type === 'video/quicktime'
  return (
    type === 'video/mp4' &&
    brands.some((brand) => /^(isom|iso[2-9]|mp4[12]|avc1|M4V |M4VH|M4VP|dash|MSNV)$/.test(brand))
  )
}

function matchesHeader(type: string, header: Buffer, size: number) {
  const text = header.toString('latin1')
  switch (type) {
    case 'image/png':
      return (
        size > 33 &&
        text.startsWith('\x89PNG\r\n\x1a\n\0\0\0\rIHDR') &&
        header.readUInt32BE(16) > 0 &&
        header.readUInt32BE(20) > 0
      )
    case 'image/jpeg':
      return (
        size > 6 &&
        text.startsWith('\xff\xd8\xff') &&
        header[3] >= 0xc0 &&
        header.readUInt16BE(4) + 4 <= size
      )
    case 'image/gif': {
      if (size <= 13 || !/^GIF8[79]a/.test(text)) return false
      const palette = header[10] & 0x80 ? 3 * (2 << (header[10] & 7)) : 0
      return header[13 + palette] === 0x21 || header[13 + palette] === 0x2c
    }
    case 'image/webp':
      return (
        size >= 20 &&
        text.startsWith('RIFF') &&
        /^WEBPVP8[ LX]/.test(text.slice(8)) &&
        header.readUInt32LE(4) >= 12 &&
        header.readUInt32LE(4) + 8 <= size
      )
    case 'video/webm':
      return text.startsWith('\x1a\x45\xdf\xa3') && text.includes('\x42\x82\x84webm')
    case 'video/ogg': {
      if (!text.startsWith('OggS\0') || !header[26]) return false
      const packet = text.slice(27 + header[26])
      return packet.startsWith('\x80theora') || packet.startsWith('OVP80')
    }
    default:
      return matchesBrand(type, header, size)
  }
}

// 검증한 파일 핸들을 그대로 사용해 경로를 다시 열지 않는다.
async function verifyMedia(file: FileHandle, expected: Stats, type: string) {
  const info = await file.stat()
  if (!info.isFile() || info.nlink !== 1 || expected.dev !== info.dev || expected.ino !== info.ino) {
    throw new AppError(404, '파일을 찾을 수 없습니다.')
  }
  const header = Buffer.alloc(Math.min(info.size, 4096))
  const { bytesRead } = await file.read(header, 0, header.length, 0)
  if (bytesRead !== header.length || !matchesHeader(type, header, info.size)) throw unsupported()
  return info.size
}

function byteRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value)
  if (!match || (!match[1] && !match[2])) return
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  if (start <= end) return { start, end }
}

async function openMedia(root: string, parts: string[]) {
  try {
    let path = root
    for (const part of parts) {
      await checkDirectory(path)
      path = join(path, part)
    }
    const expected = await lstat(path)
    if (!expected.isFile() || expected.nlink !== 1) throw new AppError(404, '파일을 찾을 수 없습니다.')
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    return { file, expected }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'ENAMETOOLONG') {
      throw new AppError(404, '파일을 찾을 수 없습니다.')
    }
    throw error
  }
}

export async function sendMedia(
  root: string,
  req: Request,
  res: Response,
  path: unknown = req.query.path,
) {
  const { parts, type } = mediaPath(path)
  const { file, expected } = await openMedia(root, parts)
  try {
    const size = await verifyMedia(file, expected, type)
    const range = req.get('Range')
    const span = range === undefined ? { start: 0, end: size - 1 } : byteRange(range, size)
    res.set('Accept-Ranges', 'bytes')
    if (!span) {
      res.status(416).set('Content-Range', `bytes */${size}`).end()
      return
    }
    const { start, end } = span
    if (range) res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`)
    res.set({ 'Content-Type': type, 'Content-Length': String(end - start + 1) })
    if (req.method === 'HEAD') res.end()
    else await pipeline(file.createReadStream({ start, end }), res)
  } catch (error) {
    // 동영상 탐색으로 브라우저가 직전 범위 요청을 취소할 수 있다.
    if (!res.destroyed) throw error
  } finally {
    await file.close()
  }
}

export async function uploadMedia(root: string, req: Request) {
  const { extension, type } = mediaPath(req.query.name, true)
  const tooLarge = new AppError(413, '파일 크기는 100 MiB 이하여야 합니다.')
  if (Number(req.get('Content-Length')) > maxBytes) throw tooLarge
  await checkDirectory(root)
  const id = randomBytes(16).toString('hex')
  const temp = join(root, `.kivo-${id}.tmp`)
  const file = await open(temp, 'wx+', 0o600)
  try {
    let size = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > maxBytes) throw tooLarge
      await file.writeFile(chunk)
    }
    await file.sync()
    const stored = await verifyMedia(file, await lstat(temp), type)
    if (stored !== size) throw new AppError(409, '업로드 중 파일이 변경되었습니다.')
    const dir = await ensureDirectory(root, ['attachments'])
    const name = id + extension
    // 같은 이름이 먼저 생겼더라도 기존 파일을 교체하지 않는다.
    await link(temp, join(dir, name))
    return 'attachments/' + name
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new AppError(409, '첨부 파일 이름이 겹칩니다. 다시 업로드해 주세요.')
    }
    throw error
  } finally {
    await file.close().finally(() => unlink(temp))
  }
}
