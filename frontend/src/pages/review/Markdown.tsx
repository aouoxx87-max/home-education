import { memo } from 'react'
import MarkdownIt, { type StateInline } from 'markdown-it'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import './markdown.css'

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: false })
  .disable(['link', 'image', 'autolink', 'reference'])

markdown.inline.ruler.before('escape', 'formula', formula)
markdown.renderer.rules.formula = (tokens, index) => {
  const { markup, content, info } = tokens[index]
  try {
    if (!info || !content.trim()) throw new Error()
    return katex.renderToString(content, {
      displayMode: markup === '$$',
      throwOnError: true,
      strict: 'ignore',
      trust: false,
      maxExpand: 500,
      maxSize: 20,
    })
  } catch {
    return '<mark class="formula-error" title="公式有误，请检查原文">' +
      markdown.utils.escapeHtml(markup + content + info) + '</mark>'
  }
}

/** 在 Markdown 转义、强调和换行之前保留公式内的反斜杠。 */
function formula(state: StateInline, silent: boolean) {
  const { src, pos, posMax } = state
  if (src[pos] !== '$') return false
  const delimiter = src[pos + 1] === '$' ? '$$' : '$'
  const start = pos + delimiter.length
  let end = start
  let closing = ''
  while (end < posMax) {
    if (src[end] === '\\' && end + 1 < posMax) {
      end += 2
      continue
    }
    if (src.startsWith(delimiter, end)) {
      closing = delimiter
      break
    }
    if (delimiter === '$' && src[end] === '\n') break
    end++
  }
  if (!silent) {
    const token = state.push('formula', '', 0)
    token.markup = delimiter
    token.info = closing
    token.content = src.slice(start, end)
  }
  state.pos = end + closing.length
  return true
}

/** 仅将禁用 HTML 和资源加载的 Markdown 及受限 KaTeX 输出交给浏览器。 */
export const Markdown = memo(function Markdown({ source }: { source: string }) {
  if (!source) return <p className="review-muted">暂无内容</p>
  return <div className="rich-text" dangerouslySetInnerHTML={{ __html: markdown.render(source) }} />
})

/** 使用 Markdown 自身的块边界分步，子列表、表格和跨行公式仍由同一个解析器整体渲染。 */
export const Analysis = memo(function Analysis({ source }: { source: string }) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks = markdown.parse(source, {})
  const starts = new Set<number>([0])
  for (const { type, level, map } of blocks) {
    if (!map) continue
    const [start, end] = map
    if (level === 0 && ['heading_open', 'paragraph_open', 'ordered_list_open'].includes(type) &&
        !lines[start].trimStart().startsWith('$$') && !/^#{1,6}\s/.test(lines[start - 2] ?? '')) {
      starts.add(start)
    }
    if (type === 'list_item_open' && level === 1) starts.add(start)
    if (type !== 'paragraph_open' || level !== 0) continue
    let display = false
    for (let i = start; i < end; i++) {
      if (!display && /^\s*(?:[（(]\d+[）)]|\d+[、．]|第.{1,4}步|[①-⑳])/.test(lines[i])) starts.add(i)
      if ((lines[i].match(/\$\$/g)?.length ?? 0) % 2) display = !display
    }
  }
  const indices = [...starts].sort((a, b) => a - b)
  const sections = indices.map((line, i) => lines.slice(line, indices[i + 1]).join('\n')).filter(s => s.trim())
  return <div className="solved">{sections.map((section, i) => <div className="step" key={i}>
    <span className="index">{i + 1}</span><Markdown source={section} />
  </div>)}</div>
})
