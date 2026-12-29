'use strict'

const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

const DEFAULT_PORT = 4317

function readSettings(userData) {
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'))
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error()
    if (settings.vaultPath !== undefined && typeof settings.vaultPath !== 'string') throw Error()
    return settings
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error('KIVO 데스크탑 설정 파일을 읽을 수 없습니다. settings.json을 확인해 주세요.')
  }
}

function resolveVaultPath({ userData, isPackaged, appPath, env = process.env }) {
  const configured = env.KIVO_DESKTOP_VAULT?.trim() || readSettings(userData).vaultPath?.trim()
  if (configured && !path.isAbsolute(configured)) throw new Error('문서함은 절대 경로로 지정해 주세요.')
  const vaultPath = path.resolve(configured || path.join(isPackaged ? userData : appPath, 'vault'))
  try {
    if (!fs.lstatSync(vaultPath).isDirectory()) throw new Error('Not a directory')
  } catch (error) {
    if (configured || error.code !== 'ENOENT') {
      throw new Error('KIVO 문서함 폴더를 열 수 없습니다: ' + vaultPath)
    }
    fs.mkdirSync(vaultPath, { recursive: true, mode: 0o700 })
  }
  return vaultPath
}

function configuredPort(env = process.env) {
  const port = Number(env.KIVO_DESKTOP_PORT || DEFAULT_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('KIVO 포트를 확인해 주세요.')
  return port
}

function localJson(port, pathname) {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: pathname }, (response) => {
      if (response.statusCode !== 200) {
        response.resume()
        return finish({ status: 'occupied' })
      }
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        body += chunk
        if (body.length > 1024 * 1024) {
          finish({ status: 'occupied' })
          request.destroy()
        }
      })
      response.on('error', () => finish({ status: 'occupied' }))
      response.on('end', () => {
        try {
          finish({ status: 'ok', data: JSON.parse(body) })
        } catch {
          finish({ status: 'occupied' })
        }
      })
    })
    const timer = setTimeout(() => {
      finish({ status: 'occupied' })
      request.destroy()
    }, 1000)
    function finish(result) {
      clearTimeout(timer)
      resolve(result)
    }
    request.on('error', (error) => {
      finish({ status: error.code === 'ECONNREFUSED' ? 'closed' : 'occupied' })
    })
  })
}

async function kivoStatus(port) {
  const manifest = await localJson(port, '/app.webmanifest')
  if (manifest.status === 'closed') return 'closed'
  if (manifest.data?.short_name !== 'KIVO' || manifest.data?.start_url !== '/') return 'occupied'
  const response = await localJson(port, '/api/spaces')
  const data = response.data
  return Array.isArray(data?.spaces) &&
    data.spaces.some((space) => space?.id === 'default' && space?.kind === 'default') &&
    typeof data.canPick === 'boolean'
    ? 'kivo'
    : 'occupied'
}

function externalTarget(value, baseUrl) {
  try {
    const url = new URL(value, baseUrl)
    if (url.username || url.password) return undefined
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

function isAppUrl(value, baseUrl) {
  try {
    const url = new URL(value)
    const base = new URL(baseUrl)
    return url.protocol === base.protocol && !url.username && !url.password && url.origin === base.origin
  } catch {
    return false
  }
}

module.exports = { configuredPort, externalTarget, isAppUrl, kivoStatus, resolveVaultPath }
