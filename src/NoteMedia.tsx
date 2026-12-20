import { Image, Video } from 'lucide-react'
import { useEffect, useState } from 'react'
import './Markdown.css'
import { apiUrl } from './api'

interface MediaSource {
  url: string
  kind: 'image' | 'video' | 'youtube'
  host?: string
}

const videoFile = /\.(?:mp4|webm|mov|m4v|ogv)$/i
const imageFile = /\.(?:png|jpe?g|gif|webp|avif)$/i

function externalMedia(url: URL): MediaSource | undefined {
  if (url.protocol !== 'https:' || url.username || url.password) return
  const host = url.hostname
  const short = host === 'youtu.be'
  if (short || /^(?:www\.|m\.)?youtube(?:-nocookie)?\.com$/.test(host)) {
    const id = short
      ? url.pathname.slice(1)
      : url.pathname === '/watch'
        ? url.searchParams.get('v')
        : /^\/(?:embed|shorts|live)\/([^/]+)$/.exec(url.pathname)?.[1]
    if (!id || !/^[\w-]{11}$/.test(id)) return
    return { kind: 'youtube', url: `https://www.youtube-nocookie.com/embed/${id}`, host: 'YouTube' }
  }
  return { kind: videoFile.test(url.pathname) ? 'video' : 'image', url: url.href, host: url.host }
}

function mediaSource(src: string, folder: string): MediaSource | undefined {
  if (/^https:\/\//i.test(src) && URL.canParse(src)) return externalMedia(new URL(src))

  // Markdown URLs can already contain percent escapes. Decode only the path, exactly once.
  let path = src.split(/[?#]/, 1)[0]
  try {
    path = decodeURIComponent(path)
  } catch {
    // Obsidian also accepts literal percent signs in file names.
  }
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)|[\\\x00-\x1f]/i.test(path)) return
  const video = videoFile.test(path)
  if (!video && !imageFile.test(path)) return
  const parts = path.startsWith('/') || !folder ? [] : folder.split('/')
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.pop()) return
    } else parts.push(part)
  }
  const query = new URLSearchParams({ path: parts.join('/') })
  return { kind: video ? 'video' : 'image', url: apiUrl('media?' + query) }
}

interface MediaProps {
  src: string
  alt?: string
  title?: string
  folder: string
}

type MediaState = 'blocked' | 'loading' | 'ready' | 'slow' | 'failed'

export function NoteMedia({ src, alt, title, folder }: MediaProps) {
  const source = mediaSource(src.trim(), folder)
  if (!source) return <span className="md-media-message">{alt || '지원하지 않는 미디어입니다.'}</span>
  // Consent and playback state belong to a single URL, even when a node view changes in place.
  return <MediaPlayer key={source.url} source={source} alt={alt} title={title} />
}

function MediaPlayer({
  source: { kind, url, host },
  alt,
  title,
}: Pick<MediaProps, 'alt' | 'title'> & { source: MediaSource }) {
  const [state, setState] = useState<MediaState>(host ? 'blocked' : 'loading')
  const [attempt, setAttempt] = useState(0)
  const image = kind === 'image'
  const type = image ? '이미지' : '동영상'
  const label = alt || title || type
  const ready = () => setState('ready')
  const failed = () => setState('failed')

  useEffect(() => {
    if (state !== 'loading') return
    // Some mobile browsers defer video metadata until playback. Keep the controls available.
    const timer = window.setTimeout(() => setState('slow'), 8000)
    return () => window.clearTimeout(timer)
  }, [state])

  if (state === 'blocked') {
    const Icon = image ? Image : Video
    return (
      <button
        type="button"
        className="md-media-load"
        title={title}
        onClick={(event) => {
          event.preventDefault()
          setState('loading')
        }}
      >
        <Icon size={18} aria-hidden="true" />
        <span>
          {(alt || title) && <span>{label}</span>}
          <span>
            {host} {type} 불러오기
          </span>
        </span>
      </button>
    )
  }

  const media = { src: url, title, onError: failed }
  return (
    <span className={image ? 'md-media' : 'md-media md-video'}>
      {state !== 'failed' &&
        (image ? (
          <img
            key={attempt}
            {...media}
            alt={alt ?? ''}
            loading="lazy"
            referrerPolicy="no-referrer"
            onLoad={ready}
          />
        ) : kind === 'youtube' ? (
          <iframe
            key={attempt}
            {...media}
            title={label}
            referrerPolicy="strict-origin"
            allowFullScreen
            onLoad={ready}
          />
        ) : (
          <video
            key={attempt}
            {...media}
            aria-label={label}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={ready}
            onWaiting={() => setState('loading')}
            onCanPlay={ready}
            onPlaying={ready}
          />
        ))}
      {(state === 'failed' || state === 'slow') && (
        <span className="md-media-message" role="status">
          <span>
            {label} · {state === 'failed' ? '불러오지 못했습니다.' : '불러오는 중…'}
          </span>
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault()
              setAttempt((n) => n + 1)
              setState('loading')
            }}
          >
            다시 시도
          </button>
        </span>
      )}
    </span>
  )
}
