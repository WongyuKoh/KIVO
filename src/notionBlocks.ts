export type NotionBlock =
  | { type: 'markdown'; text: string }
  | { type: 'columns'; columns: { ratio: number; blocks: NotionBlock[] }[] }
  | { type: 'callout'; icon?: string; color?: string; blocks: NotionBlock[] }
  | {
      type: 'page' | 'database' | 'alias'
      title: string
      url: string
      icon?: string
      source?: string
      external?: boolean
    }

type Attributes = Record<string, string>
type Tag = { name: string; attrs: Attributes; children: Part[] }
type Part = string | Tag

// Only interpret the Notion vocabulary. The Markdown reader handles ordinary
// Markdown (including autolinks) with raw HTML disabled.
const syntax =
  /\\[\\`$<]|`+|\$+|<(\/?)(columns?|callout|page|database|mention|unknown|p|br|b|strong|i|em|s|del|ul|ol|li|script|style|iframe|img|a)(?=[\s/>])([^<>]*)>/gi
const maxDepth = 32
const hidden = new Set(['script', 'style', 'iframe'])
const entities: Attributes = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }
const markers: Attributes = { b: '**', strong: '**', i: '*', em: '*', s: '~~', del: '~~' }

function decode(text: string) {
  return text.replace(/&(amp|quot|apos|lt|gt);/g, (_, name) => entities[name])
}

function attributes(text: string) {
  const attrs: Attributes = Object.create(null)
  // Consume the entire attribute list so comparisons like x<b && y>z stay text.
  const body = text.replace(/\/$/, '').trimEnd()
  const attribute = /\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y
  while (attribute.lastIndex < body.length) {
    const match = attribute.exec(body)
    if (!match) return
    attrs[match[1].toLowerCase()] = decode(match[2] ?? match[3])
  }
  return attrs
}

function* tags(markdown: string) {
  let fence = ''
  for (const { 0: line, index } of markdown.matchAll(/[^\r\n]+/g)) {
    const mark = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,}|[$]{2,})(.*)$/.exec(line)
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = ''
      continue
    }
    if (mark && (mark[1][0] === '~' || !mark[2].includes(mark[1][0]))) {
      fence = mark[1]
      continue
    }
    if (!line.includes('<')) continue

    // Only paired delimiters protect inline code and math. A stray dollar
    // sign or backtick must not hide the rest of the line.
    const last = new Map<string, number>()
    if (/[`$]/.test(line)) {
      for (const token of line.matchAll(syntax)) {
        if (token[0][0] === '`' || token[0][0] === '$') last.set(token[0], token.index)
      }
    }
    let delimiter = ''
    for (const token of line.matchAll(syntax)) {
      const [raw, closing, name, rest] = token
      if (delimiter) {
        if (raw === delimiter) delimiter = ''
      } else if (name) {
        yield { start: index + token.index, raw, closing, name: name.toLowerCase(), rest }
      } else if ((last.get(raw) ?? -1) > token.index) delimiter = raw
    }
  }
}

function readParts(markdown: string): Part[] {
  const root: Tag = { name: '', attrs: {}, children: [] }
  const stack = [root]
  let cursor = 0
  for (const { start, raw, closing, name, rest } of tags(markdown)) {
    const parent = stack.at(-1)!
    // An HTML block can swallow text after its closing tag in CommonMark.
    // Discard its contents without interpreting any embedded layout.
    if (hidden.has(parent.name)) {
      if (closing && parent.name === name) {
        stack.pop()
        cursor = start + raw.length
      }
      continue
    }
    if (closing && parent.name !== name) continue
    const attrs = attributes(rest)
    if (!attrs) continue
    if (start > cursor) parent.children.push(markdown.slice(cursor, start))
    cursor = start + raw.length
    if (closing) {
      stack.pop()
      continue
    }
    const tag: Tag = { name, attrs, children: [] }
    parent.children.push(tag)
    if (name !== 'br' && name !== 'img' && !rest.endsWith('/')) {
      if (stack.length > maxDepth) return [markdown]
      stack.push(tag)
    }
  }
  const last = stack.at(-1)!
  if (cursor < markdown.length && !hidden.has(last.name)) last.children.push(markdown.slice(cursor))
  // A truncated response can end in the middle of a layout. Keep all text
  // and completed children without manufacturing a link or column.
  for (const open of stack) open.name = ''
  return root.children
}

function notionUrl(value?: string) {
  if (!value || !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(value)) return
  if (/[\s\\]/.test(value) || !URL.canParse(value)) return
  const url = new URL(value)
  if (
    !url.username &&
    !url.password &&
    !url.port &&
    /^(?:[a-z0-9-]+\.)*notion\.(so|com)$/.test(url.hostname)
  ) {
    return url.href
  }
}

const emoji = new RegExp('^\\p{RGI_Emoji}$', 'v')

function iconOf({ icon }: Attributes) {
  return icon && (emoji.test(icon) || /^\/icons\/[\w-]+\.svg$/.test(icon)) ? { icon } : {}
}

function plainText(parts: Part[]): string {
  return parts.map((part) => (typeof part === 'string' ? part : plainText(part.children))).join('')
}

function reference(tag: Tag) {
  const { name, attrs } = tag
  const type = name === 'mention' ? 'page' : name === 'unknown' && attrs.alt === 'alias' ? 'alias' : name
  if (type !== 'page' && type !== 'database' && type !== 'alias') return
  const url = notionUrl(attrs.url)
  if (!url) return
  const title = decode(plainText(tag.children).trim())
  const source = attrs['data-source-url']
  return {
    type,
    url,
    title,
    ...iconOf(attrs),
    ...(name === 'mention' && attrs.type === 'database' && { external: true }),
    ...(source && /^collection:\/\/[\w-]+$/.test(source) && { source }),
  } as const
}

function inline(part: Part, index: number, items: Part[]): string {
  if (typeof part === 'string') return part
  const { name, children } = part
  const link = reference(part)
  if (link) {
    const title = (link.title || link.url).replace(/[\\[\]<>`*_|~$]/g, '\\$&').replace(/[\r\n]+/g, ' ')
    const url = link.url.replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
    // A preceding exclamation mark would turn the link into an image.
    const prev = items[index - 1]
    const space = typeof prev === 'string' && prev.endsWith('!') ? ' ' : ''
    return space + '[' + title + '](' + url + ')'
  }
  if (name === 'br') return '  \n'
  if (name === 'ul' || name === 'ol') {
    let number = 0
    const lines = children.map((child, i) => {
      if (typeof child === 'string' || child.name !== 'li') return inline(child, i, children).trim()
      const prefix = name === 'ol' ? ++number + '. ' : '- '
      return (
        prefix +
        child.children
          .map(inline)
          .join('')
          .trim()
          .replaceAll('\n', '\n' + ' '.repeat(prefix.length))
      )
    })
    return '\n\n' + lines.filter(Boolean).join('\n') + '\n\n'
  }
  const text = children.map(inline).join('')
  if (name === 'p') return '\n\n' + text.trim() + '\n\n'
  if (name === 'li') return '\n- ' + text.trim() + '\n'
  const marker = markers[name]
  if (marker && text.trim()) return text.replace(text.trim(), (value) => marker + value + marker)
  return text
}

function columns(parts: Part[]) {
  const cells = parts.filter((part) => typeof part !== 'string' || part.trim())
  if (!cells.length) return
  if (!cells.every((cell): cell is Tag => typeof cell !== 'string' && cell.name === 'column')) return
  const weights = cells.map(({ attrs }) => {
    const ratio = Number(attrs.ratio)
    return ratio > 0 && ratio <= 100 ? ratio : 0
  })
  const specified = weights.reduce((sum, ratio) => sum + ratio, 0)
  const missing = weights.filter((ratio) => !ratio).length
  const share = specified < 100 && missing ? (100 - specified) / missing : 100 / cells.length
  const total = specified + missing * share
  return cells.map((cell, i) => ({
    ratio: ((weights[i] || share) * 100) / total,
    blocks: blocks(cell.children),
  }))
}

function standalone(items: Part[], i: number) {
  const prev = items[i - 1]
  const next = items[i + 1]
  if (prev !== undefined) {
    if (typeof prev !== 'string') return false
    const newline = prev.lastIndexOf('\n')
    if ((newline < 0 && i > 1) || prev.slice(newline + 1).trim()) return false
  }
  if (next === undefined) return true
  return (
    typeof next === 'string' && (/^[ \t]*[\r\n]/.test(next) || (i === items.length - 2 && !next.trim()))
  )
}

function blocks(parts: Part[]): NotionBlock[] {
  const result: NotionBlock[] = []
  let buffer = ''
  function flush() {
    // Drop only the blank lines separating blocks. Keep Markdown indentation
    // and hard line breaks, even in a nested callout.
    const first = buffer.search(/\S/)
    if (first >= 0) {
      const start = buffer.lastIndexOf('\n', first) + 1
      const end = buffer.indexOf('\n', buffer.trimEnd().length)
      const text = buffer.slice(start, end < 0 ? undefined : end).replace(/\r$/, '')
      const prev = result.at(-1)
      if (prev?.type === 'markdown') prev.text += '\n\n' + text
      else result.push({ type: 'markdown', text })
    }
    buffer = ''
  }
  function write(items: Part[]) {
    for (const [i, item] of items.entries()) {
      if (typeof item === 'string') {
        buffer += item
        continue
      }
      const { name, attrs, children } = item
      if (name === 'columns') {
        const layout = columns(children)
        if (layout) {
          flush()
          result.push({ type: 'columns', columns: layout })
        } else write(children)
      } else if (name === 'callout') {
        flush()
        const color = attrs.color
        result.push({
          type: 'callout',
          ...iconOf(attrs),
          ...(color && /^[a-z_-]+$/.test(color) && { color }),
          blocks: blocks(children),
        })
      } else if (name === 'p' || name === 'column' || !name) {
        flush()
        write(children)
        flush()
      } else {
        const link = name !== 'mention' || standalone(items, i) ? reference(item) : undefined
        if (link) {
          flush()
          result.push(link)
        } else buffer += inline(item, i, items)
      }
    }
  }
  write(parts)
  flush()
  return result
}

export function parseNotionBlocks(markdown: string): NotionBlock[] {
  if (!markdown.trim()) return []
  const parts = readParts(markdown)
  if (parts.length === 1 && typeof parts[0] === 'string') return [{ type: 'markdown', text: markdown }]
  return blocks(parts)
}
