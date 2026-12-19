/** Stable identity is independent of a note's human-readable filename. */
export interface Draft {
  title: string
  folder: string
  tags: string[]
  favorite: boolean
  body: string
  cover: string
}
export interface Note extends Draft {
  id: string
  version: string
  updated: string
  trashed: boolean
}
export interface Workspace {
  version: string
  notes: Note[]
  ai: { configured: boolean; model: string; host: string }
  protected: boolean
  folder: string
  canPick: boolean
}
export type AskRequest = { question: string; ids: string[]; versions?: string[] }
export type AskResponse = { answer: string; sources: string[] }

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export function asDraft(note: Draft): Draft {
  const { title, folder, tags, favorite, body, cover } = note
  return { title, folder, tags, favorite, body, cover }
}
