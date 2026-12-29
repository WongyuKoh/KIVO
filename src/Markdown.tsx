import type { Element, ElementContent, Root } from 'hast'
import {
  Bold,
  Check,
  Code,
  Copy,
  Heading2,
  Italic,
  Lightbulb,
  Link2,
  List,
  Quote,
  SquareCheck,
  Table2,
  X,
} from 'lucide-react'
import { createContext, memo, use, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { SKIP, visit } from 'unist-util-visit'
import { NoteMedia } from './NoteMedia'
import { copyText } from './ui'
import 'katex/dist/katex.min.css'
import './Markdown.css'

interface MarkdownProps {
  body: string
  editing: boolean
  onChange: (body: string) => void
  onLink: (target: string) => void
  titles: string[]
  folder?: string
  hasLink?: (target: string) => boolean
}

const wikiLink = /(!?)\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]*))?\]\]/
const spacedLink = /(!?)\[([^\[\]\r\n]*)\]\(((?:[^()\r\n]|\([^()\r\n]*\))+)\)/
const linkSyntax = new RegExp(`${wikiLink.source}|${spacedLink.source}`, 'g')

// GFM can split ![[https://…]] into text, an automatic link, and text again.
function joinMediaLinks(children: ElementContent[]) {
  for (let i = 1; i < children.length - 1; i++) {
    const left = children[i - 1]
    const link = children[i]
    const right = children[i + 1]
    if (left.type !== 'text' || right.type !== 'text' || link.type !== 'element' || link.tagName !== 'a')
      continue
    const wiki = left.value.endsWith('![[') && right.value.includes(']]')
    const image = /!\[[^\[\]\r\n]*\]\($/.test(left.value) && right.value.includes(')')
    if (!wiki && !image) continue
    const text = link.children[0]
    if (text?.type !== 'text' || !/^https?:\/\//i.test(text.value)) continue
    left.value += text.value + right.value
    children.splice(i, 2)
    i--
  }
}

// CommonMark leaves unescaped spaces in local destinations as plain text.
// Convert only text nodes so that task offsets, math and code remain untouched.
function noteLinks(child: ElementContent): ElementContent[] {
  if (child.type !== 'text' || !child.value.includes('[')) return [child]
  const parts: ElementContent[] = []
  let start = 0
  for (const match of child.value.matchAll(linkSyntax)) {
    const [, embed, wiki, alias, image, label, path] = match
    const titled = path && /^(.*) (["'])([^"']*)\2$/.exec(path)
    const target = (wiki ?? titled?.[1] ?? path).trim()
    if (!target) continue
    if (!wiki && (!target.includes(' ') || (!image && !/\.md$/i.test(target)))) continue
    if (match.index > start) parts.push({ type: 'text', value: child.value.slice(start, match.index) })
    if (embed || image) {
      parts.push({
        type: 'element',
        tagName: 'img',
        properties: {
          src: target,
          title: titled?.[3],
          alt: label ?? (alias?.trim() || (/^https:/i.test(target) ? '' : target.split('/').pop())),
        },
        children: [],
      })
    } else {
      parts.push({
        type: 'element',
        tagName: 'a',
        properties: { href: wiki ? `./${encodeURIComponent(target.replace(/\.md$/i, ''))}.md` : target },
        children: [{ type: 'text', value: label ?? (alias?.trim() || target) }],
      })
    }
    start = match.index + match[0].length
  }
  if (start < child.value.length) parts.push({ type: 'text', value: child.value.slice(start) })
  return parts
}

const styleOpen = '\uE000'
const styleMid = '\uE001'
const styleClose = '\uE002'

// Notion's inline colors, underline and mention pills are emitted by the block
// parser as private-use markers. Turn them into safe spans before KaTeX and
// syntax highlighting see the tree; raw HTML stays disabled.
function notionStyles(tree: Root) {
  function transform(children: ElementContent[]): ElementContent[] {
    const result: ElementContent[] = []
    const stack: { children: ElementContent[] }[] = [{ children: result }]
    for (const child of children) {
      if (child.type === 'text') {
        let value = child.value
        while (value) {
          const open = value.indexOf(styleOpen)
          const close = value.indexOf(styleClose)
          const opening = open >= 0 && (close < 0 || open < close)
          const position = opening ? open : close
          if (position < 0) {
            stack.at(-1)!.children.push({ type: 'text', value })
            break
          }
          if (position > 0)
            stack.at(-1)!.children.push({ type: 'text', value: value.slice(0, position) })
          if (opening) {
            const middle = value.indexOf(styleMid, open + 1)
            if (middle < 0) {
              stack.at(-1)!.children.push({ type: 'text', value: value.slice(position) })
              break
            }
            const classes = ['nt-inline']
            for (const item of value.slice(open + 1, middle).split(';')) {
              const [key, setting] = item.split('=')
              if (key === 'c' && /^[a-z_]+$/.test(setting)) classes.push('nt-color-' + setting)
              if (key === 'u' && setting === '1') classes.push('nt-underline')
              if (key === 'm' && setting === '1') classes.push('nt-mention')
            }
            const span: Element = {
              type: 'element',
              tagName: 'span',
              properties: { className: classes },
              children: [],
            }
            stack.at(-1)!.children.push(span)
            stack.push(span)
            value = value.slice(middle + 1)
          } else {
            if (stack.length > 1) stack.pop()
            value = value.slice(close + 1)
          }
        }
      } else {
        if (child.type === 'element') child.children = transform(child.children)
        stack.at(-1)!.children.push(child)
      }
    }
    return result
  }
  tree.children = transform(
    tree.children.filter((child): child is ElementContent => child.type !== 'doctype'),
  )
}

function noteMarkup(body: string) {
  return (tree: Root) => {
    notionStyles(tree)
    let section = 0
    visit(tree, 'element', (node) => {
      // remark-math parses a single-line $$…$$ as inline math.
      if (
        node.properties.className?.includes('math-inline') &&
        body.startsWith('$$', node.position?.start.offset)
      ) {
        node.properties.className = ['language-math', 'math-display']
      }
      if (['code', 'pre', 'a'].includes(node.tagName)) return SKIP
      if (/^h[1-3]$/.test(node.tagName) && node.position) {
        node.properties.id = `section-${section++}`
      }
      if (node.tagName === 'li') {
        // GFM wraps the checkbox in a paragraph in loose lists.
        const first = node.children.find((child) => child.type === 'element')
        const input = first?.tagName === 'p' ? first.children[0] : first
        if (input?.type === 'element' && input.tagName === 'input') {
          input.properties['data-start'] = node.position?.start.offset
        }
      }
      joinMediaLinks(node.children)
      node.children = node.children.flatMap(noteLinks)
    })
  }
}

function linkedTitle(href: string) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return
  const path = href.split(/[?#]/, 1)[0]
  if (!/\.md$/i.test(path)) return
  const name = path.slice(0, -3).replace(/^\.\//, '')
  try {
    return decodeURIComponent(name).normalize()
  } catch {
    return name
  }
}

const ReaderContext = createContext<{
  body: string
  folder: string
  known: (target: string) => boolean
  onLink: MarkdownProps['onLink']
  onChange: MarkdownProps['onChange']
} | null>(null)

// Keep component identities stable while a document saves or a task changes.
const components: Components = {
  a: function NoteLink({ href, title, children }) {
    const { known, onLink } = use(ReaderContext)!
    if (!href || href.startsWith('//')) return <>{children}</>
    const target = linkedTitle(href)
    if (!target) {
      return (
        <a
          href={href}
          title={title}
          target={href.startsWith('#') ? undefined : '_blank'}
          rel="noopener noreferrer"
        >
          {children}
        </a>
      )
    }
    const missing = !known(target)
    return (
      <a
        href={href}
        className={missing ? 'md-missing' : undefined}
        title={missing ? `${target} (없는 문서)` : target}
        onClick={(event) => {
          if (event.defaultPrevented) return
          event.preventDefault()
          onLink(target)
        }}
      >
        {children}
      </a>
    )
  },
  input: function TaskCheckbox({ node, checked }) {
    const { body, onChange } = use(ReaderContext)!
    const start = node?.properties['data-start']
    if (typeof start !== 'number') return null
    const marker = body.indexOf('[', start) + 1
    const label = body
      .slice(marker + 2)
      .split('\n', 1)[0]
      .trim()
    return (
      <label className="md-task">
        <input
          type="checkbox"
          checked={checked}
          aria-label={label || '할 일'}
          onChange={(event) => {
            const mark = event.target.checked ? 'x' : ' '
            onChange(body.slice(0, marker) + mark + body.slice(marker + 1))
          }}
        />
      </label>
    )
  },
  blockquote: ({ children }) => (
    <blockquote>
      <Lightbulb size={20} aria-hidden="true" />
      <div>{children}</div>
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
  img: function Media({ src, alt, title }) {
    const { folder } = use(ReaderContext)!
    return <NoteMedia src={src ?? ''} alt={alt} title={title} folder={folder} />
  },
  pre: function CodeBlock({ node, children }) {
    const pre = useRef<HTMLPreElement>(null)
    const [feedback, setFeedback] = useState('')
    const code = node?.children[0]
    const language =
      code?.type === 'element'
        ? code.properties.className?.find((name) => name.startsWith('language-'))?.slice(9)
        : undefined

    useEffect(() => {
      if (!feedback) return
      const timer = window.setTimeout(() => setFeedback(''), 2500)
      return () => window.clearTimeout(timer)
    }, [feedback])

    async function copy() {
      if (!pre.current) return
      try {
        await copyText(pre.current.textContent.replace(/\n$/, ''))
        setFeedback('복사됨')
      } catch {
        if (!pre.current) return
        window.getSelection()?.selectAllChildren(pre.current)
        setFeedback('직접 복사해 주세요')
      }
    }

    return (
      <div className="md-code">
        <div className="md-code-tools">
          <span>{language || '코드'}</span>
          <button type="button" onClick={copy} aria-live="polite">
            {feedback === '복사됨' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {feedback || '코드 복사'}
          </button>
        </div>
        <pre ref={pre}>{children}</pre>
      </div>
    )
  },
}

const ReaderBody = memo(function ReaderBody({ body }: { body: string }) {
  return (
    <ReactMarkdown
      skipHtml
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[noteMarkup, body], [rehypeKatex, { trust: false, maxSize: 20 }], rehypeHighlight]}
      components={components}
    >
      {body}
    </ReactMarkdown>
  )
})

export function Markdown(props: MarkdownProps) {
  if (props.editing) return <Editor {...props} />
  const { body, titles, folder = '', onChange, onLink } = props
  const known = new Set(titles.map((title) => title.normalize()))
  return (
    <div className="md-reader">
      <ReaderContext
        value={{ body, folder, known: props.hasLink ?? ((t: string) => known.has(t)), onChange, onLink }}
      >
        <ReaderBody body={body} />
      </ReaderContext>
    </div>
  )
}

const tools = [
  { label: '제목', Icon: Heading2, prefix: '## ' },
  { label: '굵게', Icon: Bold, wrap: '**', sample: '강조', key: 'b' },
  { label: '기울임꼴', Icon: Italic, wrap: '*', sample: '강조', key: 'i' },
  { label: '체크박스', Icon: SquareCheck, prefix: '- [ ] ' },
  { label: '내부 링크', Icon: Link2, wrap: '[[', sample: '', key: 'k' },
  { label: '표 삽입', Icon: Table2 },
  { label: '목록', Icon: List, prefix: '- ' },
  { label: '인용구', Icon: Quote, prefix: '> ' },
  { label: '인라인 코드', Icon: Code, wrap: '`', sample: '코드' },
] as const

function Editor({ body, titles, onChange }: MarkdownProps) {
  const field = useRef<HTMLTextAreaElement>(null)
  const listId = useId()
  const [caret, setCaret] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const query = caret === null ? undefined : /\[\[([^\[\]|\n]*)$/.exec(body.slice(0, caret))?.[1]
  const search = query?.normalize().toLowerCase()
  const matches =
    search === undefined
      ? []
      : titles.filter((title) => title.normalize().toLowerCase().includes(search)).slice(0, 6)
  const selected = active < matches.length ? active : 0

  function trackSelection(input: HTMLTextAreaElement) {
    setCaret(input.selectionStart === input.selectionEnd ? input.selectionStart : null)
    setActive(0)
  }

  function replace(start: number, end: number, text: string, offset = text.length, length = 0) {
    const input = field.current!
    input.focus({ preventScroll: true })
    input.setRangeText(text, start, end, 'end')
    input.setSelectionRange(start + offset, start + offset + length)
    trackSelection(input)
    onChange(input.value)
  }

  function complete(title: string) {
    if (caret === null || query === undefined) return
    const end = body.startsWith(']]', caret) ? caret + 2 : caret
    replace(caret - query.length, end, title + ']]')
  }

  function format(tool: (typeof tools)[number]) {
    const { value, selectionStart: start, selectionEnd: end } = field.current!
    const selection = value.slice(start, end)
    if ('prefix' in tool) {
      const from = value.slice(0, start).lastIndexOf('\n') + 1
      const newline = value.indexOf('\n', selection.endsWith('\n') ? end - 1 : end)
      const to = newline < 0 ? value.length : newline
      const lines = value.slice(from, to).split('\n')
      const remove = lines.every((line) => line.startsWith(tool.prefix))
      const text = lines
        .map((line) => (remove ? line.slice(tool.prefix.length) : tool.prefix + line))
        .join('\n')
      const shift = remove ? -tool.prefix.length : tool.prefix.length
      if (selection) replace(from, to, text, 0, text.length)
      else replace(from, to, text, Math.max(0, start - from + shift))
    } else if ('wrap' in tool) {
      const left = tool.wrap
      const right = left === '[[' ? ']]' : left
      const text = selection || tool.sample
      if (value.slice(0, start).endsWith(left) && value.startsWith(right, end)) {
        replace(start - left.length, end + right.length, selection, 0, selection.length)
      } else {
        replace(start, end, left + text + right, left.length, text.length)
      }
    } else {
      const before = start && value[start - 1] !== '\n' ? '\n\n' : ''
      const rows = selection
        .split('\n')
        .map((line) => `| ${line.replaceAll('|', '\\|')} |  |`)
        .join('\n')
      const table = `| 항목 | 내용 |\n| --- | --- |\n${rows}\n\n`
      replace(start, end, before + table, before.length + 2, 2)
    }
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.metaKey || event.ctrlKey) {
      const tool = tools.find((item) => 'key' in item && item.key === event.key.toLowerCase())
      if (tool) {
        event.preventDefault()
        format(tool)
      }
    } else if (matches.length && !event.shiftKey) {
      if (event.key === 'Escape') setCaret(null)
      else if (event.key === 'Enter') complete(matches[selected])
      else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const delta = event.key === 'ArrowUp' ? -1 : 1
        const next = (selected + delta + matches.length) % matches.length
        setActive(next)
        document
          .getElementById(`${listId}-${next}`)
          ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      } else return
      event.preventDefault()
    }
  }

  return (
    <div className="md-editor">
      <div className="md-toolbar" onMouseDown={(event) => event.preventDefault()}>
        {matches.length ? (
          <>
            <div className="md-options" role="listbox" id={listId} aria-label="문서 제목 추천">
              {matches.map((title, index) => (
                <button
                  key={index}
                  type="button"
                  role="option"
                  id={`${listId}-${index}`}
                  aria-selected={index === selected}
                  tabIndex={-1}
                  onClick={() => complete(title)}
                >
                  {title}
                </button>
              ))}
            </div>
            <button type="button" aria-label="추천 닫기" onClick={() => setCaret(null)}>
              <X size={18} aria-hidden="true" />
            </button>
          </>
        ) : (
          <div className="md-tools" role="group" aria-label="마크다운 서식">
            {tools.map((tool) => (
              <button
                key={tool.label}
                type="button"
                aria-label={tool.label}
                title={tool.label}
                onClick={() => format(tool)}
              >
                <tool.Icon size={18} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </div>
      <textarea
        ref={field}
        aria-label="마크다운 본문"
        aria-autocomplete="list"
        aria-controls={matches.length ? listId : undefined}
        aria-activedescendant={matches.length ? `${listId}-${selected}` : undefined}
        placeholder="본문을 입력하세요. [[를 입력하면 문서를 연결할 수 있어요."
        value={body}
        spellCheck={false}
        onKeyDown={handleKey}
        onSelect={(event) => {
          const { selectionStart, selectionEnd } = event.currentTarget
          setCaret((current) =>
            current === selectionStart && current === selectionEnd ? current : null,
          )
        }}
        onChange={(event) => {
          trackSelection(event.currentTarget)
          onChange(event.currentTarget.value)
        }}
      />
    </div>
  )
}
