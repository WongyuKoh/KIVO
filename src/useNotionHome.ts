import { useEffect, useState } from 'react'
import type { NotionPage, NotionSpace } from '../shared/notion'
import { request } from './api'

function titleKey(title: string) {
  return title.normalize().trim().toLowerCase()
}

// Search is ranked by Notion. Never turn a partial title match into a landing page.
export function useNotionHome(space: NotionSpace, path: string, remoteSearch: boolean) {
  const key = 'kivo:notion-home:' + space.id
  const [home, setHome] = useState<NotionPage>()
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let ignore = false
    async function find() {
      try {
        const saved = sessionStorage.getItem(key)
        if (saved) {
          const item = JSON.parse(saved) as NotionPage | null
          if (!item) return
          if (
            typeof item.id === 'string' &&
            typeof item.title === 'string' &&
            /^https:\/\/(?:[a-z0-9-]+\.)*notion\.(com|so)\//i.test(item.url)
          ) {
            setHome(item)
            return
          }
        }
      } catch {
        /* Browsers can disable storage. */
      }
      if (!remoteSearch || !space.name.trim() || space.name === 'Notion') return
      const { pages, homeId } = await request<{ pages: NotionPage[]; homeId?: string }>(
        path + '?query=' + encodeURIComponent(space.name.trim()),
      )
      const matches = pages.filter((p) => titleKey(p.title) === titleKey(space.name))
      if (!ignore)
        setHome(matches.find((p) => p.id === homeId) ?? matches.find((p) => !p.parentId) ?? matches[0])
    }
    find()
      .catch(() => {})
      .finally(() => {
        if (!ignore) setLoading(false)
      })
    return () => {
      ignore = true
    }
  }, [space.name, path, remoteSearch, key])
  function choose(page?: NotionPage) {
    setHome(page)
    try {
      sessionStorage.setItem(key, JSON.stringify(page ?? null))
    } catch {
      /* Still works in this view. */
    }
  }
  return { home, loading, choose }
}
