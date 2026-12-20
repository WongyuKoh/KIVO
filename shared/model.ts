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

const throughMax = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const throughUltra = [...throughMax, 'ultra'] as const
export const aiModels = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', efforts: [...throughUltra, 'persistent'] },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', efforts: throughUltra },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', efforts: throughUltra },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', efforts: throughUltra },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', efforts: throughUltra },
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', efforts: throughUltra },
  { id: 'gpt-6-sol', name: 'GPT-6 Sol', efforts: throughUltra },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', efforts: throughMax },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', efforts: throughMax },
] as const

type AiModel = (typeof aiModels)[number]
export type ModelSelection = { model: AiModel['id']; effort: AiModel['efforts'][number] }
export const defaultSelection = {
  model: 'gpt-6.3-astra',
  effort: 'ultra',
} as const satisfies ModelSelection

// Only return values from the catalog, whether the source is browser storage or an API request.
export function parseSelection(value: unknown): ModelSelection | undefined {
  if (!value || typeof value !== 'object' || !('model' in value) || !('effort' in value)) return
  const model = aiModels.find((item) => item.id === value.model)
  const effort = model?.efforts.find((item) => item === value.effort)
  if (model && effort) return { model: model.id, effort }
}

export type CliStatus = 'ready' | 'missing' | 'signed-out' | 'unavailable' | 'disabled'
export interface CliInfo extends ModelSelection {
  configured: boolean
  provider: 'codex'
  status: CliStatus
}

export interface Workspace {
  version: string
  notes: Note[]
  ai: CliInfo
  protected: boolean
  folder: string
  canPick: boolean
  mounts?: string[]
}
export type AskRequest = {
  question: string
  ids: string[]
  versions?: string[]
  selection?: ModelSelection
}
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
