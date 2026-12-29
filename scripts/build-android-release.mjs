import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = packageJson.version
const signingDir = join(homedir(), '.kivo', 'android')
const keystorePath = join(signingDir, 'kivo-release.jks')
const propertiesPath = join(signingDir, 'signing.properties')

function parseProperties(file) {
  const values = {}
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('!')) continue
    const index = line.indexOf('=')
    if (index < 0) continue
    values[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  return values
}

function ensureSigning() {
  if (existsSync(propertiesPath)) {
    if (!existsSync(keystorePath)) {
      throw new Error(`Android 서명 키가 없습니다: ${keystorePath}\n기존 서명 정보가 있으므로 새 키를 자동 생성하지 않습니다. 백업에서 키를 복원해 주세요.`)
    }
    const values = parseProperties(propertiesPath)
    if (!values.storeFile || !values.storePassword || !values.keyAlias || !values.keyPassword) {
      throw new Error(`Android 서명 정보가 올바르지 않습니다: ${propertiesPath}`)
    }
    if (resolve(values.storeFile) !== resolve(keystorePath)) {
      throw new Error(`signing.properties의 storeFile이 예상 경로와 다릅니다: ${values.storeFile}`)
    }
    return
  }

  if (existsSync(keystorePath)) {
    throw new Error(`서명 키는 있지만 signing.properties가 없습니다: ${keystorePath}`)
  }

  mkdirSync(signingDir, { recursive: true, mode: 0o700 })
  chmodSync(signingDir, 0o700)
  const password = randomBytes(24).toString('base64url')
  const env = { ...process.env, KIVO_ANDROID_KEYSTORE_PASSWORD: password }
  execFileSync(
    'keytool',
    [
      '-genkeypair',
      '-noprompt',
      '-keystore',
      keystorePath,
      '-storetype',
      'PKCS12',
      '-alias',
      'kivo',
      '-keyalg',
      'RSA',
      '-keysize',
      '4096',
      '-validity',
      '10000',
      '-dname',
      'CN=KIVO, OU=Mobile, O=KWG, L=Seoul, ST=Seoul, C=KR',
      '-storepass:env',
      'KIVO_ANDROID_KEYSTORE_PASSWORD',
      '-keypass:env',
      'KIVO_ANDROID_KEYSTORE_PASSWORD',
    ],
    { env, stdio: ['ignore', 'ignore', 'inherit'] },
  )
  chmodSync(keystorePath, 0o600)
  writeFileSync(
    propertiesPath,
    [
      `storeFile=${keystorePath}`,
      `storePassword=${password}`,
      'keyAlias=kivo',
      `keyPassword=${password}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  )
  chmodSync(propertiesPath, 0o600)
  console.log(`Android 릴리스 서명 키를 생성했습니다: ${keystorePath}`)
  console.log('이 폴더를 백업해야 앞으로 같은 서명으로 앱을 업데이트할 수 있습니다.')
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 실행에 실패했습니다.`)
}

function androidBuildTool(name) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  if (!sdk) return name
  const buildTools = join(sdk, 'build-tools')
  if (!existsSync(buildTools)) return name
  const versions = readdirSync(buildTools).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const latest = versions.at(-1)
  return latest ? join(buildTools, latest, name) : name
}

ensureSigning()
run('npm', ['run', 'mobile:sync'], root)
run(process.platform === 'win32' ? 'gradlew.bat' : './gradlew', ['assembleRelease'], join(root, 'android'))

const builtApk = join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
if (!existsSync(builtApk)) throw new Error(`서명된 릴리스 APK를 찾지 못했습니다: ${builtApk}`)

const outputDir = join(root, 'release', 'mobile')
const outputApk = join(outputDir, `KIVO-${version}-android.apk`)
mkdirSync(outputDir, { recursive: true })
copyFileSync(builtApk, outputApk)
console.log(`서명된 Android APK: ${outputApk}`)
execFileSync(androidBuildTool('apksigner'), ['verify', '--verbose', '--print-certs', outputApk], {
  stdio: 'inherit',
})
