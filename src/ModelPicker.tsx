import { useSyncExternalStore } from 'react'
import { aiModels, defaultSelection, parseSelection, type ModelSelection } from '../shared/model'
import './ModelPicker.css'

const effortLabels = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
}

const storageKey = 'kivo.aiSelection'
let temporary: string | undefined

function readSelection() {
  if (temporary) return temporary
  try {
    return localStorage.getItem(storageKey)
  } catch {
    return null
  }
}

function saveSelection(selection: ModelSelection) {
  const value = JSON.stringify(selection)
  try {
    localStorage.setItem(storageKey, value)
    temporary = undefined
  } catch {
    temporary = value
  }
  // Browsers only fire 'storage' in other tabs.
  window.dispatchEvent(new Event(storageKey))
}

function subscribe(refresh: () => void) {
  window.addEventListener(storageKey, refresh)
  window.addEventListener('storage', refresh)
  return () => {
    window.removeEventListener(storageKey, refresh)
    window.removeEventListener('storage', refresh)
  }
}

export function useModelSelection(): ModelSelection {
  const value = useSyncExternalStore(subscribe, readSelection)
  try {
    return (value && parseSelection(JSON.parse(value))) || defaultSelection
  } catch {
    return defaultSelection
  }
}

export function selectionLabel({ model, effort }: ModelSelection) {
  return aiModels.find((item) => item.id === model)!.name + ' · ' + effortLabels[effort]
}

export function ModelPicker() {
  const { model, effort } = useModelSelection()
  const current = aiModels.find((item) => item.id === model)!
  return (
    <>
      <div className="model-picker">
        <label>
          AI 모델
          <select
            value={model}
            onChange={(event) => {
              const next = aiModels.find((item) => item.id === event.target.value)
              if (!next) return
              saveSelection({
                model: next.id,
                effort: next.efforts.find((item) => item === effort) ?? next.efforts.at(-1)!,
              })
            }}
          >
            {aiModels.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          추론 강도
          <select
            value={effort}
            onChange={(event) => {
              const next = parseSelection({ model, effort: event.target.value })
              if (next) saveSelection(next)
            }}
          >
            {current.efforts.map((item) => (
              <option key={item} value={item}>
                {effortLabels[item]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p>
        {temporary
          ? '브라우저에 저장할 수 없어 이 탭을 새로고침할 때까지 적용됩니다.'
          : '선택은 이 브라우저에 저장되며 다음 질문부터 모든 문서에 적용됩니다.'}{' '}
        계정에 따라 사용할 수 있는 모델과 추론 강도가 다릅니다.
      </p>
    </>
  )
}
