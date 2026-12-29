import { InputRule, Node, type JSONContent, type Editor } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import type { Node as Block } from '@tiptap/pm/model'
import { Paragraph } from '@tiptap/extension-paragraph'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import { createLowlight, common } from 'lowlight'

// Inline images remain valid even when they are the only item in a paragraph.
export const TextBlock = Paragraph.extend({
  parseMarkdown: (token, h) => h.createNode('paragraph', {}, h.parseInline(token.tokens ?? [])),
})

export const CodeBlock = CodeBlockLowlight.extend({
  renderMarkdown(node, h) {
    const code = h.renderChildren(node.content ?? [])
    const longest = Math.max(2, ...Array.from(code.matchAll(/^`+/gm), (m) => m[0].length))
    const fence = '`'.repeat(longest + 1)
    return [fence + (node.attrs?.language ?? ''), code, fence].join('\n')
  },
}).configure({ lowlight: createLowlight(common), enableTabIndentation: true })

export const WikiLink = Node.create({
  name: 'wikiLink',
  inline: true,
  group: 'inline',
  atom: true,
  addAttributes: () => ({ target: { default: '' } }),
  renderHTML({ node }) {
    const [path, alias] = node.attrs.target.split('|')
    return ['span', { class: 'wiki-link', title: path }, alias || path]
  },
  renderText: ({ node }) => '[[' + node.attrs.target + ']]',
  addInputRules() {
    return [
      new InputRule({
        find: /(!?)\[\[([^\[\]\n]+)\]\]$/,
        handler: ({ state, range, match }) => {
          const target = match[2]
          const [src, alt] = target.split('|')
          const node = match[1]
            ? state.schema.nodes.image.create({ src: src.trim(), alt, wiki: target })
            : this.type.create({ target })
          state.tr.replaceWith(range.from, range.to, node)
        },
      }),
    ]
  },
  markdownTokenizer: {
    name: 'wikiLink',
    level: 'inline',
    start: (src) => src.search(/!?\[\[/),
    tokenize(src) {
      const m = /^(!?)\[\[([^\[\]\n]+)\]\]/.exec(src)
      if (m) return { type: 'wikiLink', raw: m[0], text: m[2], embed: !!m[1] }
    },
  },
  parseMarkdown(token, h) {
    const target = token.text ?? ''
    const [path, alt] = target.split('|')
    return token.embed
      ? h.createNode('image', { src: path.trim(), alt, wiki: target })
      : h.createNode('wikiLink', { target })
  },
  renderMarkdown: (node) => '[[' + node.attrs?.target + ']]',
})

// Unsupported Markdown stays editable as literal source, never as executable HTML.
export const SourceBlock = Node.create({
  name: 'sourceBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  renderHTML: () => ['pre', { class: 'source-block', title: '마크다운 원문' }, 0],
  renderMarkdown: (node, h) => h.renderChildren(node.content ?? []),
})

export function mediaMarkdown(node: JSONContent) {
  if (node.attrs?.wiki) return '![[' + node.attrs.wiki + ']]'
  const alt = String(node.attrs?.alt ?? '')
    .replace(/[\\[\]]/g, '\\$&')
    .replace(/[\r\n]/g, ' ')
  const src = String(node.attrs?.src ?? '').replace(
    /[\s()<>]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'),
  )
  const title = String(node.attrs?.title ?? '').replace(/["\\]/g, '\\$&')
  return '![' + alt + '](' + src + (title ? ' "' + title + '"' : '') + ')'
}

// ProseMirror preserves the identity of unchanged blocks. Keep their original
// Markdown instead of regenerating list markers, fences, aliases and spacing.
export function loadBlocks(editor: Editor, text: string) {
  const md = new MarkdownManager({ extensions: editor.extensionManager.baseExtensions })
  const blocks: JSONContent[] = []
  const original: string[] = []
  const cache = new WeakMap<Block, string>()
  const raw = (value: string) => {
    original.push(value)
    blocks.push({ type: 'sourceBlock', content: value ? [{ type: 'text', text: value }] : [] })
  }
  try {
    const source = text.replace(/\r\n?/g, '\n')
    const tokens = md.instance.lexer(source)
    if (tokens.map((t) => t.raw).join('') !== source) throw new Error('Incomplete Markdown')
    for (const token of tokens) {
      if (token.type === 'space') continue
      const value = token.raw.replace(/^\n+|\n+$/g, '')
      if (!value) continue
      if (
        token.type === 'html' ||
        token.type === 'def' ||
        (token.type !== 'code' && /<\/?[a-z][^>]*[\s/>]/i.test(value))
      ) {
        raw(value)
        continue
      }
      const content = md.parse(value).content ?? []
      if (!content.length) {
        raw(value)
        continue
      }
      const node = editor.schema.nodeFromJSON({ type: 'doc', content })
      node.check()
      for (const child of content) {
        blocks.push(child)
        original.push(content.length === 1 ? value : md.serialize(child))
      }
    }
  } catch {
    blocks.length = original.length = 0
    raw(text)
  }
  const doc = editor.schema.nodeFromJSON({
    type: 'doc',
    content: blocks.length ? blocks : [{ type: 'paragraph' }],
  })
  const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, doc.content)
  editor.view.dispatch(tr.setMeta('preventUpdate', true).setMeta('addToHistory', false))
  const initial = editor.state.doc
  initial.forEach((block, _, i) => cache.set(block, original[i] ?? ''))
  return (doc: Block) => {
    if (doc.eq(initial)) return text
    const parts: string[] = []
    doc.forEach((block) => {
      let source = cache.get(block)
      if (source === undefined) {
        source = md.serialize(block.toJSON())
        cache.set(block, source)
      }
      parts.push(source)
    })
    return parts.join('\n\n')
  }
}
