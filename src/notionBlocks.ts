export type NotionMediaKind = 'image' | 'video' | 'audio' | 'file' | 'pdf'
export type NotionBlock =
  | { type: 'markdown'; text: string }
  | { type: 'columns'; columns: { ratio: number; blocks: NotionBlock[] }[] }
  | { type: 'callout'; icon?: string; color?: string; blocks: NotionBlock[] }
  | { type: 'quote'; color?: string; blocks: NotionBlock[] }
  | {
      type: 'toggle'
      heading?: 'h1' | 'h2' | 'h3' | 'h4'
      color?: string
      title: string
      blocks: NotionBlock[]
    }
  | { type: 'tabs'; tabs: { icon?: string; title: string; blocks: NotionBlock[] }[] }
  | {
      type: 'table'
      fitPageWidth: boolean
      headerRow: boolean
      headerColumn: boolean
      columns: { width?: number; color?: string }[]
      rows: { color?: string; cells: { header: boolean; color?: string; text: string }[] }[]
    }
  | { type: 'toc'; color?: string }
  | { type: 'media'; kind: NotionMediaKind; source: string; caption: string; color?: string }
  | { type: 'bookmark'; url: string; label: string }
  | { type: 'unavailable'; reason: 'synced' }
  | {
      type: 'page' | 'database' | 'alias' | 'folder'
      title: string
      url: string
      icon?: string
      source?: string
      external?: boolean
      color?: string
    }

type Attributes = Record<string, string>
type Tag = { name: string; attrs: Attributes; children: Part[] }
type Part = string | Tag
type InlineStyle = { color?: string; underline?: boolean; mention?: boolean }

const colors = new Set([
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
  'gray_background',
  'brown_background',
  'orange_background',
  'yellow_background',
  'green_background',
  'blue_background',
  'purple_background',
  'pink_background',
  'red_background',
  'gray_bg',
  'brown_bg',
  'orange_bg',
  'yellow_bg',
  'green_bg',
  'blue_bg',
  'purple_bg',
  'pink_bg',
  'red_bg',
])

// Only interpret the Notion vocabulary. The Markdown reader handles ordinary
// Markdown (including autolinks) with raw HTML disabled.
const syntax =
  /\\[\\`$<]|`+|\$+|<(\/?)(columns?|callout|page|folder|database|mention|mention-page|mention-database|mention-data-source|mention-user|mention-agent|mention-date|unknown|p|br|b|strong|i|em|s|del|u|span|code|date|h[1-6]|quote|toggle|details|summary|tabs|tab|todo|equation|table-of-contents|table_of_contents|table|colgroup|col|tr|th|td|hr|ul|ol|li|image|video|audio|file|pdf|bookmark|embed|link-preview|synced-block|synced-block-reference|meeting-notes|meeting-notes-section-notes|meeting-notes-section-summary|meeting-notes-section-transcript|external_object_instance|custom-block|mail|empty-block|empty_block|blank-page|script|style|iframe|img|a)(?=[\s/>])([^<>]*)>/gi
const maxDepth = 32
const hidden = new Set(['script', 'style', 'iframe'])
const entities: Attributes = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }
const markers: Attributes = { b: '**', strong: '**', i: '*', em: '*', s: '~~', del: '~~' }
const styleOpen = '\uE000'
const styleMid = '\uE001'
const styleClose = '\uE002'

function decode(text: string) {
  return text.replace(/&(amp|quot|apos|lt|gt);/g, (_, name) => entities[name])
}

function attributes(text: string) {
  const attrs: Attributes = Object.create(null)
  // Consume the entire attribute list so comparisons like x<b && y>z stay text.
  const body = text.replace(/\/$/, '').trimEnd()
  const attribute = /\s+([\w-]+)\s*=\s*(["'])([^"']*)\2/y
  while (attribute.lastIndex < body.length) {
    const match = attribute.exec(body)
    if (!match) return
    attrs[match[1].toLowerCase()] = decode(match[3])
  }
  return attrs
}

function* tags(markdown: string) {
  let fence = ''
  let inlineCode = false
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
      if (inlineCode) {
        if (closing && name?.toLowerCase() === 'code') {
          inlineCode = false
          yield { start: index + token.index, raw, closing, name: 'code', rest }
        }
        continue
      }
      if (delimiter) {
        if (raw === delimiter) delimiter = ''
      } else if (name) {
        const normalized = name.toLowerCase()
        yield { start: index + token.index, raw, closing, name: normalized, rest }
        if (!closing && normalized === 'code' && !rest.endsWith('/')) inlineCode = true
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

function externalUrl(value?: string) {
  if (!value || !/^https:\/\//i.test(value) || /[\s\\]/.test(value) || !URL.canParse(value)) return
  const url = new URL(value)
  if (url.username || url.password || url.port) return
  return url.href
}

const emoji = new RegExp('^\\p{RGI_Emoji}$', 'v')

function iconOf({ icon }: Attributes) {
  return icon && (emoji.test(icon) || /^\/icons\/[\w-]+\.svg$/.test(icon)) ? { icon } : {}
}

function colorOf({ color }: Attributes) {
  return color && colors.has(color) ? { color } : {}
}

function plainText(parts: Part[]): string {
  return parts.map((part) => (typeof part === 'string' ? part : plainText(part.children))).join('')
}

function styleMark(text: string, style?: InlineStyle) {
  if (!text || (!style?.color && !style?.underline && !style?.mention)) return text
  const values = [
    ...(style.color ? ['c=' + style.color] : []),
    ...(style.underline ? ['u=1'] : []),
    ...(style.mention ? ['m=1'] : []),
  ]
  return styleOpen + values.join(';') + styleMid + text + styleClose
}

function withStyle(style: InlineStyle | undefined, extra: InlineStyle): InlineStyle {
  return { ...style, ...extra }
}

function codeSpan(text: string) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length))
  const fence = '`'.repeat(longest + 1)
  const pad = text.startsWith('`') || text.endsWith('`') || /^ | $/.test(text) ? ' ' : ''
  return fence + pad + text + pad + fence
}

function dateText(attrs: Attributes) {
  const start = attrs.start
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return ''
  const date = (value: string) => {
    const parsed = new Date(value + 'T00:00:00Z')
    if (!Number.isFinite(parsed.getTime())) return value
    return new Intl.DateTimeFormat('ko-KR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(parsed)
  }
  const time = attrs['start-time'] ?? attrs.startTime ?? attrs['start_time']
  const end = attrs.end && /^\d{4}-\d{2}-\d{2}$/.test(attrs.end) && attrs.end !== start ? attrs.end : ''
  const endTime = attrs['end-time'] ?? attrs.endTime ?? attrs['end_time']
  return [
    date(start) + (time ? ' ' + time : ''),
    ...(end ? ['– ' + date(end) + (endTime ? ' ' + endTime : '')] : []),
  ].join(' ')
}

function mailLink(attrs: Attributes, title: string) {
  const to = attrs.to?.trim()
  if (!to || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(to)) return title
  const query = new URLSearchParams()
  for (const name of ['cc', 'bcc', 'subject'] as const) if (attrs[name]) query.set(name, attrs[name])
  const suffix = query.size ? '?' + query.toString() : ''
  return '[' + (title || to).replace(/[\\[\]<>`*_|~$]/g, '\\$&') + '](mailto:' + to + suffix + ')'
}

function reference(tag: Tag) {
  const { name, attrs } = tag
  const type =
    name === 'page' || name.startsWith('mention-')
      ? 'page'
      : name === 'mention'
        ? 'page'
        : name === 'unknown' && attrs.alt === 'alias'
          ? 'alias'
          : name === 'database' || name === 'folder'
            ? name
            : undefined
  if (!type) return
  const url = notionUrl(attrs.url)
  if (!url) return
  const title = decode(plainText(tag.children).trim())
  const source = attrs['data-source-url']
  return {
    type,
    url,
    title,
    ...iconOf(attrs),
    ...colorOf(attrs),
    ...(name === 'mention' && attrs.type === 'database' && { external: true }),
    ...(source && /^collection:\/\/[\w-]+$/.test(source) && { source }),
  } as const
}

function listPrefix(name: string, attrs: Attributes, number: number) {
  if (name === 'ul') return '- '
  if (attrs.type === 'a') return String.fromCharCode(97 + ((number - 1) % 26)) + '. '
  if (attrs.type === 'i') {
    const values: [number, string][] = [
      [1000, 'm'],
      [900, 'cm'],
      [500, 'd'],
      [400, 'cd'],
      [100, 'c'],
      [90, 'xc'],
      [50, 'l'],
      [40, 'xl'],
      [10, 'x'],
      [9, 'ix'],
      [5, 'v'],
      [4, 'iv'],
      [1, 'i'],
    ]
    let rest = number
    let out = ''
    for (const [value, roman] of values)
      while (rest >= value) {
        out += roman
        rest -= value
      }
    return out + '. '
  }
  return number + '. '
}

function inline(part: Part, index: number, items: Part[], style?: InlineStyle): string {
  if (typeof part === 'string') return styleMark(part, style)
  const { name, attrs, children } = part
  if (name === 'span' || name === 'u') {
    const extra: InlineStyle = {
      ...colorOf(attrs),
      ...(name === 'u' && { underline: true }),
    }
    return children.map((child, i) => inline(child, i, children, withStyle(style, extra))).join('')
  }
  if (name === 'date' || name === 'mention-date')
    return styleMark(dateText(attrs), withStyle(style, { mention: true }))
  if (name === 'br') return '  \n'
  if (name === 'code') return styleMark(codeSpan(plainText(children)), style)
  if (name === 'mail') return styleMark(mailLink(attrs, plainText(children).trim()), style)
  const link = reference(part)
  if (link) {
    const title = (link.title || link.url).replace(/[\\[\]<>`*_|~$]/g, '\\$&').replace(/[\r\n]+/g, ' ')
    const url = link.url.replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
    const prev = items[index - 1]
    const space = typeof prev === 'string' && prev.endsWith('!') ? ' ' : ''
    return styleMark(space + '[' + title + '](' + url + ')', style)
  }
  if (name === 'mention' || name.startsWith('mention-')) {
    const text = children.map((child, i) => inline(child, i, children, style)).join('')
    const internal = /^(?:user|group|agent|collection):\/\//.test(attrs.url ?? '')
    return text && internal ? styleMark(text, withStyle(style, { mention: true })) : text
  }
  if (name === 'ul' || name === 'ol') {
    let number = 0
    const lines = children.map((child, i) => {
      if (typeof child === 'string' || child.name !== 'li')
        return inline(child, i, children, style).trim()
      const prefix = listPrefix(name, attrs, ++number)
      const liStyle = withStyle(style, colorOf(child.attrs))
      return (
        prefix +
        child.children
          .map((part, j) => inline(part, j, child.children, liStyle))
          .join('')
          .trim()
          .replaceAll('\n', '\n' + ' '.repeat(prefix.length))
      )
    })
    return '\n\n' + lines.filter(Boolean).join('\n') + '\n\n'
  }
  if (name === 'p') {
    const text = children
      .map((child, i) => inline(child, i, children, style))
      .join('')
      .trim()
    return text ? '\n\n' + text + '\n\n' : ''
  }
  if (name === 'li') {
    const text = children
      .map((child, i) => inline(child, i, children, withStyle(style, colorOf(attrs))))
      .join('')
      .trim()
    return '\n- ' + text + '\n'
  }
  if (name === 'link-preview') {
    const url = externalUrl(attrs.source) ?? externalUrl(attrs.url)
    if (!url) return ''
    const label = new URL(url).hostname.replace(/^www\./, '')
    return styleMark('[' + label + '](' + url + ')', style)
  }
  const marker = markers[name]
  const text = children.map((child, i) => inline(child, i, children, style)).join('')
  if (marker && text.trim()) return text.replace(text.trim(), (value) => marker + value + marker)
  return text
}

function inlineParts(parts: Part[], style?: InlineStyle) {
  return parts.map((part, i) => inline(part, i, parts, style)).join('')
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

function splitTitle(children: Part[], attrs: Attributes = {}) {
  const titleParts: Part[] = []
  const bodyParts: Part[] = []
  let split = false
  const blocksFirst = new Set([
    'link-preview',
    'image',
    'video',
    'audio',
    'file',
    'pdf',
    'bookmark',
    'embed',
    'database',
    'table',
    'columns',
    'tabs',
    'toggle',
    'callout',
    'quote',
    'synced-block',
  ])
  for (const part of children) {
    if (split) {
      bodyParts.push(part)
      continue
    }
    if (typeof part === 'string') {
      const match = /\r?\n[ \t]*\r?\n/.exec(part)
      if (match) {
        if (part.slice(0, match.index)) titleParts.push(part.slice(0, match.index))
        const after = part.slice(match.index + match[0].length)
        if (after) bodyParts.push(after)
        split = true
      } else titleParts.push(part)
    } else if (
      blocksFirst.has(part.name) &&
      titleParts.every((item) => typeof item === 'string' && !item.trim())
    ) {
      split = true
      bodyParts.push(part)
    } else titleParts.push(part)
  }
  return {
    title: inlineParts(titleParts).replace(/\s+/g, ' ').trim(),
    body: bodyParts,
    ...(attrs.heading &&
      /^h[1-4]$/.test(attrs.heading) && { heading: attrs.heading as 'h1' | 'h2' | 'h3' | 'h4' }),
  }
}

function tableBlock(tag: Tag): Extract<NotionBlock, { type: 'table' }> {
  const columns: { width?: number; color?: string }[] = []
  const rows: Extract<NotionBlock, { type: 'table' }>['rows'] = []
  const boolean = (name: string) => tag.attrs[name] === 'true'
  function visit(parts: Part[]) {
    for (const part of parts) {
      if (typeof part === 'string') continue
      if (part.name === 'colgroup') visit(part.children)
      else if (part.name === 'col') {
        const width = Number(part.attrs.width)
        columns.push({
          ...(Number.isFinite(width) && width > 0 && width <= 5000 && { width }),
          ...colorOf(part.attrs),
        })
      } else if (part.name === 'tr') {
        const cells = part.children
          .filter(
            (cell): cell is Tag =>
              typeof cell !== 'string' && (cell.name === 'th' || cell.name === 'td'),
          )
          .map((cell) => ({
            header: cell.name === 'th',
            ...colorOf(cell.attrs),
            text: inlineParts(cell.children)
              .replace(/\s*\n\s*/g, ' ')
              .trim(),
          }))
        rows.push({ ...colorOf(part.attrs), cells })
      }
    }
  }
  visit(tag.children)
  return {
    type: 'table',
    fitPageWidth: boolean('fit-page-width'),
    headerRow: boolean('header-row'),
    headerColumn: boolean('header-column'),
    columns,
    rows,
  }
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
        result.push({ type: 'callout', ...iconOf(attrs), ...colorOf(attrs), blocks: blocks(children) })
      } else if (name === 'quote') {
        flush()
        result.push({ type: 'quote', ...colorOf(attrs), blocks: blocks(children) })
      } else if (name === 'toggle' || name === 'details') {
        flush()
        let title = ''
        let body: Part[] = []
        let heading: 'h1' | 'h2' | 'h3' | 'h4' | undefined
        if (name === 'toggle') {
          const split = splitTitle(children, attrs)
          title = split.title
          body = split.body
          heading = split.heading
        } else {
          const summary = children.find(
            (part): part is Tag => typeof part !== 'string' && part.name === 'summary',
          )
          title = summary ? inlineParts(summary.children).replace(/\s+/g, ' ').trim() : ''
          body = children.filter((part) => part !== summary)
        }
        result.push({
          type: 'toggle',
          ...(heading && { heading }),
          ...(name === 'toggle' && colorOf(attrs)),
          title,
          blocks: blocks(body),
        })
      } else if (name === 'tabs') {
        flush()
        const tabs = children
          .filter((part): part is Tag => typeof part !== 'string' && part.name === 'tab')
          .map((tab) => {
            const split = splitTitle(tab.children, tab.attrs)
            return { ...iconOf(tab.attrs), title: split.title, blocks: blocks(split.body) }
          })
        if (tabs.length) result.push({ type: 'tabs', tabs })
      } else if (name === 'table') {
        flush()
        result.push(tableBlock(item))
      } else if (name === 'equation') {
        flush()
        const text = plainText(children).trim()
        if (text) result.push({ type: 'markdown', text: '$$\n' + text + '\n$$' })
      } else if (name === 'table-of-contents' || name === 'table_of_contents') {
        flush()
        result.push({ type: 'toc', ...colorOf(attrs) })
      } else if (
        name === 'image' ||
        name === 'video' ||
        name === 'audio' ||
        name === 'file' ||
        name === 'pdf'
      ) {
        flush()
        const source = (attrs.source ?? attrs.src ?? '').trim()
        if (source && source.length <= 8192) {
          result.push({
            type: 'media',
            kind: name,
            source,
            caption: inlineParts(children).trim(),
            ...colorOf(attrs),
          })
        }
      } else if (name === 'bookmark' || name === 'embed') {
        flush()
        const url = externalUrl(attrs.url ?? attrs.source ?? attrs.src)
        if (url)
          result.push({ type: 'bookmark', url, label: new URL(url).hostname.replace(/^www\./, '') })
      } else if (name === 'link-preview') {
        flush()
        const url = externalUrl(attrs.source) ?? externalUrl(attrs.url)
        if (url)
          result.push({ type: 'bookmark', url, label: new URL(url).hostname.replace(/^www\./, '') })
      } else if (name === 'synced-block' || name === 'synced-block-reference') {
        flush()
        if (plainText(children).trim() || children.some((part) => typeof part !== 'string'))
          write(children)
        else if (name === 'synced-block-reference')
          result.push({ type: 'unavailable', reason: 'synced' })
      } else if (name === 'h1' || name === 'h2' || name === 'h3' || name === 'h4') {
        flush()
        const text = inlineParts(children, colorOf(attrs)).trim()
        if (text) result.push({ type: 'markdown', text: '#'.repeat(Number(name[1])) + ' ' + text })
      } else if (name === 'hr') {
        flush()
        result.push({ type: 'markdown', text: '---' })
      } else if (name === 'empty-block' || name === 'empty_block' || name === 'blank-page') {
        continue
      } else if (name === 'p' && colorOf(attrs).color) {
        flush()
        const text = inlineParts(children, colorOf(attrs)).trim()
        if (text) result.push({ type: 'markdown', text })
      } else if (
        name === 'p' ||
        name === 'column' ||
        name === 'summary' ||
        name === 'meeting-notes-section-notes' ||
        name === 'meeting-notes-section-summary' ||
        name === 'meeting-notes-section-transcript' ||
        !name
      ) {
        flush()
        write(children)
        flush()
      } else if (name === 'meeting-notes') {
        flush()
        result.push({ type: 'callout', blocks: blocks(children) })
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
