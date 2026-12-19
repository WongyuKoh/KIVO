import type { Note } from './model.ts'

export function findNote(notes: Note[], target: string, folder: string) {
  const path = target.split(/[|#]/)[0].trim().replace(/\.md$/i, '').normalize('NFC').toLowerCase()
  const match = (value: string) => value.normalize('NFC').toLowerCase() === path
  const candidates = notes.filter(
    (n) => !n.trashed && (match(n.title) || match(n.folder + '/' + n.title)),
  )
  return candidates.find((n) => n.folder === folder) ?? candidates[0]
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
      const other = findNote(notes, target, note.folder)
      if (other && note.id !== other.id && !seen.has(other.id)) {
        edges.push([note.id, other.id])
        seen.add(other.id)
      }
    }
  }
  return edges
}
