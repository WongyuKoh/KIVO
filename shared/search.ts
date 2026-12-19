import type { Note } from './model.ts'

// Rank locally. Candidates are never sent to a model until explicitly selected.
function tokens(query: string) {
  return [
    ...new Set(
      (
        query
          .toLowerCase()
          .normalize()
          .match(/[\p{L}\p{N}]+/gu) ?? []
      )
        .map((w) =>
          w.replace(
            /(?<=.{2})(에서는|에서|으로|에게|하고|하는|하려면|하려고|하기|인가요|하나요|해줘|이란|을|를|은|는|이|가|에|와|과|의|도|로)$/u,
            '',
          ),
        )
        .filter(
          (w) =>
            w.length > 1 &&
            !['알려', '주세요', '어떻게', '설명해', '해줘', '무엇', '정리해'].includes(w),
        ),
    ),
  ]
}

export function related(query: string, notes: Note[]) {
  const words = tokens(query)
  if (!words.length) return []
  const match = (s: string) => words.filter((w) => s.toLowerCase().normalize().includes(w)).length
  return notes
    .filter((n) => !n.trashed)
    .map((note) => {
      const lines = note.body.split('\n').filter((s) => s.trim())
      let score = 0,
        excerpt = ''
      for (const line of lines) {
        const weight = match(line)
        if (weight > score) {
          score = weight
          excerpt = line
        }
      }
      return {
        note,
        score: score * 2 + match(note.title) * 4 + match([note.folder, ...note.tags].join(' ')) * 2,
        excerpt: (excerpt || lines[0] || '')
          .replace(/^[#>\s-]+/, '')
          .replace(/[\[\]*]/g, '')
          .slice(0, 110),
      }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
}
