import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const image = /^data:image\/(?:svg\+xml|webp|png);base64,[a-zA-Z0-9+/]+=*$/

function artwork(value: unknown) {
  return typeof value === 'string' && image.test(value) ? value : undefined
}

// Local presentation is optional. Never include it in a Markdown copy or
// return it before Notion has authorized the corresponding page read.
export async function notionAppearance(directory: string | undefined, pageId: string) {
  if (!directory || !uuid.test(pageId)) return
  try {
    const file = await open(
      join(directory, 'notion-appearance', pageId.toLowerCase() + '.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 1024 * 1024) return
      const value = JSON.parse(await file.readFile('utf8'))
      if (!value || typeof value !== 'object') return
      const links: Record<string, { label?: string; icon?: string }> = {}
      for (const [key, info] of Object.entries(value.links ?? {})) {
        if (!uuid.test(key) && !/^[a-f0-9]{32}$/i.test(key)) continue
        if (!info || typeof info !== 'object') continue
        const label =
          'label' in info && typeof info.label === 'string' ? info.label.slice(0, 200) : undefined
        const icon = 'icon' in info && typeof info.icon === 'string' ? info.icon.slice(0, 32) : undefined
        links[key] = { label, icon }
      }
      return { cover: artwork(value.cover), icon: artwork(value.icon), links }
    } finally {
      await file.close()
    }
  } catch {
    return
  }
}
