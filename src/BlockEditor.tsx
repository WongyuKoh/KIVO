import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type Editor,
  type NodeViewProps,
} from '@tiptap/react'
import DragHandle from '@tiptap/extension-drag-handle-react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import { InlineMath, BlockMath } from '@tiptap/extension-mathematics'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import {
  Bold,
  Braces,
  CheckSquare,
  Code,
  FileText,
  FunctionSquare,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Plus,
  Quote,
  Sigma,
  Strikethrough,
  Table2,
  Type,
  Video,
  type LucideIcon,
} from 'lucide-react'
import { CodeBlock, SourceBlock, TextBlock, WikiLink, loadBlocks, mediaMarkdown } from './blockMarkdown'
import { NoteMedia } from './NoteMedia'
import { Dialog, IconButton } from './ui'
import { apiUrl, errorText } from './api'
import 'katex/dist/katex.min.css'
import './BlockEditor.css'

type Props = {
  body: string
  folder: string
  titles: string[]
  onChange: (text: string) => void
  source: () => void
  uploading: (busy: boolean) => void
}

type Insert = 'link' | 'inlineMath' | 'blockMath' | 'media'
const names = {
  link: '하이퍼링크',
  inlineMath: '인라인 수식',
  blockMath: '수식 블록',
  media: '이미지·영상',
}
type Panel = { kind: Insert; value?: string; pos?: number }
type Action = { label: string; icon: LucideIcon; run: () => void; selected?: boolean }
type Menu = {
  from: number
  to: number
  filter: string
  wiki: boolean
  left: number
  top: number
  above: boolean
}

function media(folder: string) {
  function Preview({ node }: NodeViewProps) {
    return (
      <NodeViewWrapper as="span" className="editor-media" contentEditable={false} data-drag-handle="">
        <NoteMedia folder={folder} src={node.attrs.src} alt={node.attrs.alt} title={node.attrs.title} />
      </NodeViewWrapper>
    )
  }
  return Image.extend({
    addAttributes() {
      return { ...this.parent?.(), wiki: { default: null } }
    },
    renderMarkdown: mediaMarkdown,
    addNodeView: () => ReactNodeViewRenderer(Preview, { as: 'span' }),
  }).configure({ inline: true })
}

const allowedFile = /\.(?:png|jpg|jpeg|webp|gif|avif|mp4|m4v|mov|webm|ogv)$/i
const accepted = '.png,.jpg,.jpeg,.webp,.gif,.avif,.mp4,.m4v,.mov,.webm,.ogv'
const wrap = (url: string) =>
  url.replace(/[\s()<>]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))

export default function BlockEditor({ body, folder, titles, onChange, source, uploading }: Props) {
  const [panel, setPanel] = useState<Panel>()
  const [menu, setMenu] = useState<Menu>()
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const popup = useRef<HTMLDivElement>(null)
  const loaded = useRef<Editor>(undefined)
  const last = useRef<string>(undefined)
  const toMarkdown = useRef<ReturnType<typeof loadBlocks>>(undefined)
  const abort = useRef<AbortController>(undefined)
  const openMath =
    (kind: 'blockMath' | 'inlineMath') => (node: { attrs: Record<string, string> }, pos: number) =>
      setPanel({ kind, pos, value: node.attrs.latex })

  function showMenu(ed: Editor, manual = false) {
    const { $from, empty, from } = ed.state.selection
    const before = $from.parent.textBetween(0, $from.parentOffset, '', '\uFFFC')
    const match = /(?:^\/([^/\n]*)|\[\[([^\[\]\n]*))$/.exec(before)
    if (!manual && (!empty || !match || $from.parent.type.spec.code || ed.isActive('code'))) {
      setMenu(undefined)
      return
    }
    const at = ed.view.coordsAtPos(from)
    const above = at.bottom > window.innerHeight - 320 && at.top > window.innerHeight / 2
    setMenu({
      from: from - (match?.[0].length ?? 0),
      to: from,
      filter: match?.[1] ?? match?.[2] ?? '',
      wiki: match?.[2] !== undefined,
      left: Math.max(8, Math.min(at.left, innerWidth - 264)),
      top: above ? innerHeight - at.top + 5 : at.bottom + 5,
      above,
    })
    setIndex(0)
  }

  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions: [
        StarterKit.configure({
          paragraph: false,
          codeBlock: false,
          underline: false,
          trailingNode: false,
          link: { openOnClick: false, defaultProtocol: 'https', markdownLinks: true },
        }),
        TextBlock,
        SourceBlock,
        WikiLink,
        media(folder),
        CodeBlock,
        TaskList,
        TaskItem.configure({
          nested: true,
          a11y: { checkboxLabel: (node) => node.textContent || '할 일' },
        }),
        TableKit,
        Placeholder.configure({
          placeholder: '내용을 입력하거나 / 로 블록을 추가하세요',
          showOnlyCurrent: true,
        }),
        InlineMath.configure({
          onClick: openMath('inlineMath'),
          katexOptions: { throwOnError: false, maxSize: 20 },
        }),
        BlockMath.configure({
          onClick: openMath('blockMath'),
          katexOptions: { displayMode: true, throwOnError: false, maxSize: 20 },
        }),
      ],
      shouldRerenderOnTransaction: true,
      editorProps: {
        attributes: {
          class: 'kivo-editor',
          role: 'textbox',
          'aria-label': '블록 본문',
          'aria-multiline': 'true',
          spellcheck: 'false',
        },
        handlePaste(_view, event) {
          const file = event.clipboardData?.files[0]
          if (!file) return false
          void attach(file)
          return true
        },
        handleDrop(view, event, _slice, moved) {
          const file = event.dataTransfer?.files[0]
          if (moved || !file) return false
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
          if (at) editor?.commands.setTextSelection(at.pos)
          void attach(file)
          return true
        },
      },
      onUpdate({ editor: ed }) {
        if (!toMarkdown.current) return
        const text = toMarkdown.current(ed.state.doc)
        if (text !== last.current) {
          last.current = text
          onChange(text)
        }
        showMenu(ed)
      },
      onSelectionUpdate() {
        setMenu(undefined)
      },
      onBlur() {
        setMenu(undefined)
      },
    },
    [folder],
  )

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || (loaded.current === editor && last.current === body)) return
    loaded.current = editor
    toMarkdown.current = loadBlocks(editor, body)
    last.current = body
    if (!body) editor.commands.focus('start')
  }, [editor, body])
  useEffect(
    () => () => {
      if (abort.current) {
        abort.current.abort()
        uploading(false)
      }
    },
    [],
  )
  useEffect(() => {
    if (!menu || !editor) return
    // ProseMirror can scroll the caret into view just after the menu opens.
    const reposition = (e: Event) => {
      if (editor.isDestroyed || popup.current?.contains(e.target as Node)) return
      const at = editor.view.coordsAtPos(editor.state.selection.from)
      if (at.top < 0 || at.bottom > innerHeight) return setMenu(undefined)
      const above = at.bottom > innerHeight - 320 && at.top > innerHeight / 2
      setMenu(
        (current) =>
          current && {
            ...current,
            above,
            left: Math.max(8, Math.min(at.left, innerWidth - 264)),
            top: above ? innerHeight - at.top + 5 : at.bottom + 5,
          },
      )
    }
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    return () => {
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
    }
  }, [menu, editor])
  useEffect(() => {
    popup.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index])

  async function attach(file: File, alt = '') {
    if (!editor || abort.current) return
    setPanel(undefined)
    setError('')
    if (!allowedFile.test(file.name) || file.size > 100 * 1024 * 1024) {
      setError('지원하는 이미지 또는 영상 파일을 100MB 이하로 선택하세요.')
      return
    }
    const controller = new AbortController()
    abort.current = controller
    setBusy(true)
    uploading(true)
    editor.setEditable(false, false)
    try {
      const result = await fetch(apiUrl('media?' + new URLSearchParams({ name: file.name, folder })), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Kivo-Upload': '1' },
        body: file,
        signal: controller.signal,
      })
      const data = await result.json()
      if (!result.ok) throw new Error(data.error || '파일을 첨부하지 못했습니다.')
      if (!editor.isDestroyed) {
        const src = data.relative
        editor
          .chain()
          .focus()
          .setImage({ src, alt: alt || file.name })
          .run()
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(errorText(e))
    } finally {
      abort.current = undefined
      if (!editor.isDestroyed) editor.setEditable(true, false)
      uploading(false)
      setBusy(false)
    }
  }
  if (!editor) return null
  const chain = () => editor.chain().focus()
  const link = () => {
    if (editor.isActive('link')) editor.commands.extendMarkRange('link')
    setPanel({ kind: 'link', value: editor.getAttributes('link').href })
  }
  const actions: Action[] = [
    { label: '본문', icon: Type, run: () => chain().clearNodes().run() },
    { label: '제목 1', icon: Heading1, run: () => chain().toggleHeading({ level: 1 }).run() },
    { label: '제목 2', icon: Heading2, run: () => chain().toggleHeading({ level: 2 }).run() },
    { label: '제목 3', icon: Heading3, run: () => chain().toggleHeading({ level: 3 }).run() },
    { label: '할 일', icon: CheckSquare, run: () => chain().toggleTaskList().run() },
    { label: '글머리 목록', icon: List, run: () => chain().toggleBulletList().run() },
    { label: '번호 목록', icon: ListOrdered, run: () => chain().toggleOrderedList().run() },
    { label: '인용구', icon: Quote, run: () => chain().toggleBlockquote().run() },
    { label: '코드 블록', icon: Braces, run: () => chain().toggleCodeBlock().run() },
    {
      label: '표',
      icon: Table2,
      run: () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
    { label: '구분선', icon: Minus, run: () => chain().setHorizontalRule().run() },
    { label: '이미지', icon: ImagePlus, run: () => setPanel({ kind: 'media' }) },
    { label: '영상', icon: Video, run: () => setPanel({ kind: 'media' }) },
    { label: '수식 블록', icon: Sigma, run: () => setPanel({ kind: 'blockMath' }) },
    { label: '인라인 수식', icon: FunctionSquare, run: () => setPanel({ kind: 'inlineMath' }) },
    { label: '하이퍼링크', icon: Link2, run: link },
    { label: '문서 연결', icon: FileText, run: () => chain().insertContent('[[').run() },
  ]
  const format: Action[] = [
    {
      label: '굵게',
      icon: Bold,
      run: () => chain().toggleBold().run(),
      selected: editor.isActive('bold'),
    },
    {
      label: '기울임꼴',
      icon: Italic,
      run: () => chain().toggleItalic().run(),
      selected: editor.isActive('italic'),
    },
    {
      label: '취소선',
      icon: Strikethrough,
      run: () => chain().toggleStrike().run(),
      selected: editor.isActive('strike'),
    },
    {
      label: '인라인 코드',
      icon: Code,
      run: () => chain().toggleCode().run(),
      selected: editor.isActive('code'),
    },
    { label: '하이퍼링크', icon: Link2, run: link, selected: editor.isActive('link') },
    { label: '인라인 수식', icon: FunctionSquare, run: () => setPanel({ kind: 'inlineMath' }) },
    { label: '이미지·영상', icon: ImagePlus, run: () => setPanel({ kind: 'media' }) },
  ]
  const filter = menu?.filter.trim().normalize().toLowerCase() ?? ''
  const matches: Action[] = !menu
    ? []
    : menu.wiki
      ? titles
          .filter((t) => t.normalize().toLowerCase().includes(filter))
          .slice(0, 12)
          .map((title) => ({
            label: title,
            icon: FileText,
            run: () =>
              chain()
                .insertContent({ type: 'wikiLink', attrs: { target: title } })
                .run(),
          }))
      : actions.filter((item) => item.label.includes(filter))
  function pick(action: Action) {
    if (!menu) return
    if (menu.to > menu.from) chain().deleteRange({ from: menu.from, to: menu.to }).run()
    setMenu(undefined)
    action.run()
  }
  function key(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      e.stopPropagation()
      link()
      return
    }
    if (!menu || !matches.length) return
    if (!['Escape', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') setMenu(undefined)
    else if (e.key === 'Enter') pick(matches[index] ?? matches[0])
    else setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
  }
  return (
    <div className="blocks" onKeyDownCapture={key}>
      <div
        className="block-bar"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) e.preventDefault()
        }}
      >
        <div className="block-actions" role="group" aria-label="블록 서식">
          <button
            type="button"
            disabled={busy}
            className="insert-block"
            onClick={() => {
              editor.commands.focus()
              if (menu) setMenu(undefined)
              else showMenu(editor, true)
            }}
            aria-expanded={!!menu}
            aria-label="블록 추가"
          >
            <Plus />
            블록
          </button>
          {format.map(({ icon: Icon, label, selected, run }) => (
            <IconButton key={label} label={label} disabled={busy} aria-pressed={selected} onClick={run}>
              <Icon />
            </IconButton>
          ))}
        </div>
        <button
          type="button"
          disabled={busy}
          className="edit-source"
          aria-label="마크다운 원문"
          onClick={source}
        >
          원문
        </button>
      </div>
      {busy && <p role="status">첨부파일을 저장하고 있습니다…</p>}
      {error && <p role="alert">{error}</p>}
      {editor.isActive('codeBlock') && (
        <label className="block-language">
          코드 언어{' '}
          <input
            list="code-languages"
            placeholder="예: python"
            value={editor.getAttributes('codeBlock').language ?? ''}
            onChange={(e) =>
              editor.commands.updateAttributes('codeBlock', {
                language: e.target.value.replace(/[^.\w+#-]/g, ''),
              })
            }
          />
          <datalist id="code-languages">
            {[
              'javascript',
              'typescript',
              'python',
              'html',
              'css',
              'java',
              'cpp',
              'rust',
              'go',
              'json',
              'sql',
              'bash',
            ].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </datalist>
        </label>
      )}
      {editor.isActive('table') && (
        <div className="table-actions" onMouseDown={(e) => e.preventDefault()}>
          <button onClick={() => chain().addColumnAfter().run()}>열 추가</button>
          <button onClick={() => chain().addRowAfter().run()}>행 추가</button>
          <button onClick={() => chain().deleteColumn().run()}>열 삭제</button>
          <button onClick={() => chain().deleteRow().run()}>행 삭제</button>
        </div>
      )}
      <DragHandle editor={editor}>
        <GripVertical aria-label="블록 이동" size={18} />
      </DragHandle>
      <EditorContent editor={editor} />
      {menu && matches.length > 0 && (
        <div
          role="listbox"
          aria-label={menu.wiki ? '문서 제목 추천' : '블록 선택'}
          className="block-menu"
          ref={popup}
          style={{ left: menu.left, [menu.above ? 'bottom' : 'top']: menu.top }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {matches.map((item, i) => (
            <button
              key={item.label}
              role="option"
              aria-selected={index === i}
              onClick={() => pick(item)}
            >
              <item.icon />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
      {panel && (
        <InsertDialog
          editor={editor}
          panel={panel}
          close={() => {
            setPanel(undefined)
            editor.commands.focus()
          }}
          attach={attach}
        />
      )}
    </div>
  )
}

function InsertDialog({
  editor,
  panel,
  close,
  attach,
}: {
  editor: Editor
  panel: Panel
  close: () => void
  attach: (file: File, alt: string) => void
}) {
  const { kind, pos } = panel
  const { from, to } = editor.state.selection
  const math = kind === 'inlineMath' || kind === 'blockMath'
  const [value, setValue] = useState(panel.value ?? (math ? editor.state.doc.textBetween(from, to) : ''))
  const [caption, setCaption] = useState(kind === 'link' ? editor.state.doc.textBetween(from, to) : '')
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)

  function apply() {
    const input = value.trim()
    if (!input) return
    const run = editor.chain().focus()
    if (math) {
      if (pos !== undefined)
        run
          .command(({ tr }) => {
            tr.setNodeMarkup(pos, undefined, { latex: input })
            return true
          })
          .run()
      else run.insertContent({ type: kind, attrs: { latex: input } }).run()
    } else if (kind === 'link') {
      if (
        !/^(?:https?:\/\/|mailto:|tel:|#)/i.test(input) &&
        !/^(?![a-z][\w+.-]*:|\/\/).+\.md(?:#.*)?$/i.test(input)
      ) {
        setError('웹 주소는 https://로 시작하세요. 문서 링크는 .md 경로를 입력하세요.')
        return
      }
      const href = wrap(input)
      if (from !== to && caption === editor.state.doc.textBetween(from, to)) run.setLink({ href }).run()
      else
        run
          .insertContent({
            type: 'text',
            text: caption || input,
            marks: [{ type: 'link', attrs: { href } }],
          })
          .command(({ tr, state }) => {
            tr.removeStoredMark(state.schema.marks.link)
            return true
          })
          .setMeta('preventAutolink', true)
          .run()
    } else {
      if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(input) && !/^https:\/\//i.test(input)) {
        setError('문서함 안의 경로나 HTTPS 주소를 입력하세요.')
        return
      }
      run.setImage({ src: wrap(input), alt: caption }).run()
    }
    close()
  }
  return (
    <Dialog title={names[kind]} close={close}>
      <form
        className="fields block-insert"
        onSubmit={(e) => {
          e.preventDefault()
          apply()
        }}
      >
        {math ? (
          <label>
            LaTeX 수식
            <textarea
              data-focus
              rows={3}
              required
              placeholder="E = mc^2"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        ) : (
          <>
            {kind === 'media' && (
              <>
                <input
                  hidden
                  type="file"
                  aria-label="첨부파일"
                  ref={file}
                  accept={accepted}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void attach(f, caption)
                  }}
                />
                <button className="outline" type="button" onClick={() => file.current?.click()}>
                  <ImagePlus />
                  파일 선택
                </button>
              </>
            )}
            <label>
              {kind === 'link' ? '링크 주소' : '경로 또는 HTTPS 주소'}
              <input
                data-focus
                required
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={kind === 'link' ? 'https://example.com' : '사진/이미지.png'}
              />
            </label>
            <label>
              {kind === 'link' ? '표시할 글자' : '설명'}
              <input value={caption} onChange={(e) => setCaption(e.target.value)} />
            </label>
          </>
        )}
        {error && <span role="alert">{error}</span>}
        <div className="actions">
          {kind === 'link' && panel.value && (
            <button
              type="button"
              className="link"
              onClick={() => {
                editor.chain().focus().unsetLink().run()
                close()
              }}
            >
              링크 해제
            </button>
          )}
          <button type="button" className="outline" onClick={close}>
            취소
          </button>
          <button type="submit" className="primary" disabled={!value.trim()}>
            {panel.value ? '수정' : '삽입'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
