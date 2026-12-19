import type { Note } from './model.ts'

const key = (path: string) => path.normalize().toLowerCase()
export const fullName = (note: Note) => [note.folder, note.title].filter(Boolean).join('/')

function resolvePath(value: string) {
  const parts: string[] = []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

export function linkIndex(notes: Note[]) {
  const byPath = new Map<string, Note>()
  const byName = new Map<string, Note>()
  for (const n of notes) {
    if (n.trashed) continue
    byPath.set(key(fullName(n)), n)
    if (!byName.has(key(n.title))) byName.set(key(n.title), n)
  }
  return (target: string, folder: string) => {
    const path = key(target.split(/[|#]/)[0].trim().replace(/\.md$/i, ''))
    const relative = byPath.get(resolvePath(key(folder) + '/' + path))
    const exact = byPath.get(resolvePath(path))
    if (path.startsWith('/')) return exact
    if (path.includes('/')) return path.startsWith('.') ? relative : (exact ?? relative)
    return relative ?? byName.get(path)
  }
}

export function findNote(notes: Note[], target: string, folder: string) {
  return linkIndex(notes)(target, folder)
}

function prose(body: string) {
  return body
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[\t ]*$/gm, '')
    .replace(/`[^`\n]*`/g, '')
}

export function headings(body: string) {
  return [...prose(body).matchAll(/^ {0,3}(#{1,3})[ \t]+(.+)/gm)].map((m) => ({
    level: m[1].length,
    text: m[2].replace(/[*_\[\]]/g, '').trim(),
  }))
}

export function connections(notes: Note[]) {
  const find = linkIndex(notes)
  const edges: [string, string][] = []
  for (const note of notes) {
    if (note.trashed) continue
    const seen = new Set<string>()
    for (const m of prose(note.body).matchAll(
      /\[\[([^\]\n]+)\]\]|\[[^\]]*\]\(([^)\n]+\.md(?:#[^)]*)?)\)/gi,
    )) {
      let target = m[1] || m[2]
      try {
        target = decodeURIComponent(target)
      } catch {
        /* Keep literal percent signs. */
      }
      const other = find(target, note.folder)
      if (other && note.id !== other.id && !seen.has(other.id)) {
        edges.push([note.id, other.id])
        seen.add(other.id)
      }
    }
  }
  return edges
}
