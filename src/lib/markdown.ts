import { findMarkdownCodeRegions } from './markdown-code-regions'
import { normalizeFences } from './markdown-fences'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import cssGrammar from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdownGrammar from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { Marked, type RendererObject, type Token, type Tokens } from 'marked'

const escapeHtml = (str: string) => str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const grammars = { bash, c, cpp, css: cssGrammar, diff, go, java, javascript, json, markdown: markdownGrammar, python, rust, sql, typescript, xml, yaml }
const aliases = [
  [['sh', 'shell', 'zsh'], 'bash'],
  [['js', 'jsx'], 'javascript'],
  [['ts', 'tsx'], 'typescript'],
  [['html', 'svelte'], 'xml'],
  [['yml'], 'yaml'],
  [['py'], 'python'],
  [['jsonc'], 'json'],
] as const

for (const [name, grammar] of Object.entries(grammars)) {
  hljs.registerLanguage(name, grammar)
}
for (const [names, languageName] of aliases) {
  hljs.registerAliases([...names], { languageName })
}

const DANGEROUS_PROTOCOL = /^\s*(javascript|vbscript|data):/i

const marked = new Marked()

const EXTERNAL_HREF = /^(https?:)?\/\//i

const isCode = (token: Token): token is Tokens.Code => token.type === 'code' && typeof token.text === 'string'

const codeBlock = ({ text, lang }: Tokens.Code, streaming = false) => {
  const language = escapeHtml(lang ?? '')
  const escaped = escapeHtml(text)
  let codeHtml = escaped
  let gutter = ''
  if (!streaming) {
    const highlighted = language && hljs.getLanguage(language) ? hljs.highlight(text, { language }).value : escaped
    const lines = highlighted.split('\n')
    const numbers = lines.map((_, n) => `<span class="code-line-number">${n + 1}</span>`).join('')
    gutter = `<div class="code-line-numbers">${numbers}</div>`
    codeHtml = lines.map(line => `<span class="code-line">${line || ' '}</span>`).join('')
  }
  return `<div class="code-block"><div class="code-header"><span class="code-lang">${language}</span><button class="code-copy" data-code="${escaped}"><span>Copy</span></button></div><div class="code-content">${gutter}<pre><code class="hljs language-${language}">${codeHtml}</code></pre></div></div>`
}

const renderer = {
  link({ href, title, tokens }: Tokens.Link) {
    const external = EXTERNAL_HREF.test(href)
    const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : ''
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
    return `<a href="${escapeHtml(href)}"${titleAttr}${attrs}>${this.parser.parseInline(tokens)}</a>`
  },
  code: codeBlock,
  html({ text }: Tokens.HTML | Tokens.Tag) {
    return escapeHtml(text)
  },
} satisfies RendererObject

const sanitizeTokenUrls = (token: Token) => {
  if (token.type === 'link' && DANGEROUS_PROTOCOL.test(token.href)) {
    token.href = ''
  }
  if (token.type === 'image' && DANGEROUS_PROTOCOL.test(token.href)) {
    token.href = ''
  }
}

marked.use({ renderer, walkTokens: sanitizeTokenUrls })
marked.setOptions({ gfm: true, breaks: true })

const PH_OPEN = 'KATEX_PH'
const PH_CLOSE = 'KATEX_END'
const PH_RE = /KATEX_PH(\d+)KATEX_END/g

let katexModule: typeof import('katex').default | null = null
let katexLoading: Promise<void> | null = null

const loadKatex = async (): Promise<void> => {
  if (typeof document !== 'undefined') {
    await import('katex/dist/katex.min.css')
  }
  katexModule = (await import('katex')).default
}

export const whenKatexReady = (): Promise<void> | null => katexLoading

const renderKatex = (latex: string, displayMode: boolean): string => {
  if (!katexModule) {
    if (typeof document !== 'undefined') {
      katexLoading ??= loadKatex()
    }
    return `<span class="math-pending">${escapeHtml(latex)}</span>`
  }
  try {
    return katexModule.renderToString(latex, { displayMode, throwOnError: false, strict: false })
  } catch {
    return escapeHtml(latex)
  }
}

const DISPLAY_MATH = [/\$\$([\s\S]+?)\$\$/g, /\\\[([\s\S]+?)\\\]/g]
const INLINE_MATH = [/(?<![\\$\w])\$(?!\s)(?!\d)([^\n$]+?)(?<!\s)\$(?!\d)(?![$\w])/g, /\\\(([^\n]+?)\\\)/g]
const MATH_DELIMITER = /\$|\\\(|\\\[/

const extractMathInSegment = (text: string, mathBlocks: string[]): string => {
  const placeholder = (latex: string, displayMode: boolean) => {
    const index = mathBlocks.length
    mathBlocks.push(renderKatex(latex, displayMode))
    return `${PH_OPEN}${index}${PH_CLOSE}`
  }
  let result = text
  for (const pattern of DISPLAY_MATH) {
    result = result.replace(pattern, (_, math: string) => placeholder(math.trim(), true))
  }
  for (const pattern of INLINE_MATH) {
    result = result.replace(pattern, (_, math: string) => placeholder(math, false))
  }
  return result
}

const extractMath = (text: string): { text: string; mathBlocks: string[] } => {
  const mathBlocks: string[] = []
  const regions = findMarkdownCodeRegions(text)
  if (regions.length === 0) {
    return { text: extractMathInSegment(text, mathBlocks), mathBlocks }
  }
  let out = ''
  let cursor = 0
  for (const [start, end] of regions) {
    out += extractMathInSegment(text.slice(cursor, start), mathBlocks)
    out += text.slice(start, end)
    cursor = end
  }
  out += extractMathInSegment(text.slice(cursor), mathBlocks)
  return { text: out, mathBlocks }
}

const restoreMath = (html: string, mathBlocks: string[]): string => html.replace(PH_RE, (_, index) => mathBlocks[Number(index)])

export const renderMarkdown = (text: string): string => {
  const { text: textWithoutMath, mathBlocks } = extractMath(normalizeFences(text))
  const html = marked.parse(textWithoutMath) as string
  return restoreMath(html, mathBlocks)
}

const BLOCK_CACHE_MAX = 1000
const blockCache = new Map<string, string>()

const renderBlockCached = (raw: string, mathBlocks: string[]): string => {
  const key = restoreMath(raw, mathBlocks)
  const hit = blockCache.get(key)
  if (hit !== undefined) {
    return hit
  }
  const html = restoreMath(marked.parse(raw, { async: false }), mathBlocks)
  if (blockCache.size >= BLOCK_CACHE_MAX) {
    const oldest = blockCache.keys().next().value
    if (oldest !== undefined) {
      blockCache.delete(oldest)
    }
  }
  if (!html.includes('math-pending')) {
    blockCache.set(key, html)
  }
  return html
}

// Streaming appends to the tail of a message: rendering per top-level block
// with a content-keyed cache means only the block being extended pays the
// marked + hljs + katex cost on each delta, and unchanged blocks keep their
// DOM when patched via one {@html} per block.
export const renderMarkdownBlocks = (text: string, streaming = false): string[] => {
  const normalized = normalizeFences(text)
  const { text: textWithoutMath, mathBlocks } = MATH_DELIMITER.test(normalized) ? extractMath(normalized) : { text: normalized, mathBlocks: [] }
  const tokens = marked.lexer(textWithoutMath)
  return tokens.map((token, n) => {
    if (streaming && n === tokens.length - 1) {
      if (isCode(token)) {
        return codeBlock(token, true)
      }
      return restoreMath(marked.parse(token.raw, { async: false }), mathBlocks)
    }
    return renderBlockCached(token.raw, mathBlocks)
  })
}
