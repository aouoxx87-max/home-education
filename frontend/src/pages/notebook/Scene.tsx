import { createElement, useMemo, useState } from 'react'
import type { Detail, Step } from '../../api/notebook'
import { QuestionFigure } from '../../components/QuestionFigure'
import { Markdown } from '../review/Markdown'

const geometry = {
  path: ['d'], line: ['x1', 'y1', 'x2', 'y2'], polyline: ['points'], polygon: ['points'],
  circle: ['cx', 'cy', 'r'], rect: ['x', 'y', 'width', 'height', 'rx', 'ry'], ellipse: ['cx', 'cy', 'rx', 'ry'],
}
type Shape = { tag: keyof typeof geometry; attrs: Record<string, string>; transform: string }

/** 标记只索引保存过的图元。底图由隔离图片承载，叠层不复制源节点、样式、事件或资源。 */
function readDiagram(svg: string) {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
  const bounds = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
  if (!bounds || bounds.length !== 4 || !bounds.every(Number.isFinite) || bounds[2] <= 0 || bounds[3] <= 0) return
  const shapes = new Map<string, Shape>()
  let index = 0
  for (const element of root.querySelectorAll('path,line,polyline,polygon,circle,rect,ellipse,text')) {
    if (element.closest('defs,marker')) continue
    const ref = 'g:' + ++index
    const shape = geometryOf(element)
    if (shape) shapes.set(ref, shape)
  }
  root.setAttribute('width', String(bounds[2]))
  root.setAttribute('height', String(bounds[3]))
  return { shapes, viewBox: bounds.join(' '), source: new XMLSerializer().serializeToString(root) }
}

/** 保留祖先变换，无法确定文字位置或几何范围时改用原文讲解。 */
function geometryOf(node: Element): Shape | undefined {
  const transforms = []
  for (let parent: Element | null = node; parent; parent = parent.parentElement) {
    const value = parent.getAttribute('transform')
    if (value) {
      if (!/^(?:(?:translate|scale|rotate|matrix|skewX|skewY)\s*\([\d.,eE+\s-]+\)[,\s]*)+$/.test(value)) return
      transforms.unshift(value)
    }
  }
  const transform = transforms.join(' ')
  if (node.localName === 'text') {
    if (!node.hasAttribute('x') || !node.hasAttribute('y') || node.children.length) return
    const x = Number(node.getAttribute('x'))
    const y = Number(node.getAttribute('y'))
    const size = Number(node.closest('[font-size]')?.getAttribute('font-size') ?? 16)
    if (![x, y, size].every(Number.isFinite) || size <= 0) return
    const anchor = node.closest('[text-anchor]')?.getAttribute('text-anchor')
    const width = Array.from(node.textContent ?? '').reduce((a, c) => a + (c.charCodeAt(0) < 128 ? .6 : 1) * size, 0)
    const left = x - (anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0)
    return { tag: 'rect', transform, attrs: {
      x: String(left - 3), y: String(y - size), width: String(width + 6), height: String(size * 1.35), rx: '3',
    } }
  }
  const tag = node.localName as keyof typeof geometry
  const attrs: Record<string, string> = {}
  for (const name of geometry[tag]) {
    const value = node.getAttribute(name)
    if (value === null) continue
    if (!/^[MmZzLlHhVvCcSsQqTtAaEe0-9.,+\s-]+$/.test(value)) return
    attrs[name] = value
  }
  return { tag, attrs, transform }
}

/** 图元可定位时动态描边，否则按该步引用的真实条件、公式与关键量依次突出。 */
export function Scene({ item, step, progress }: { item: Detail; step: Step; progress: number }) {
  const diagram = useMemo(() => item.svg ? readDiagram(item.svg) : undefined, [item.svg])
  const [failed, fail] = useState(false)
  const targets = step.highlights.flatMap(ref => diagram?.shapes.get(ref) ?? [])
  const amount = Math.min(1, .08 + progress * 1.65)
  if (diagram && !failed && targets.length) return <div className="scene">
    <QuestionFigure svg={diagram.source} hidden={false} onResult={url => fail(!url)} />
    <svg aria-hidden="true" viewBox={diagram.viewBox} preserveAspectRatio="xMidYMid meet">
      {targets.map(({ tag, attrs, transform }, i) => createElement(tag, {
        key: i, ...attrs, transform, pathLength: 1, strokeDasharray: '1 1',
        strokeDashoffset: 1 - Math.min(1, Math.max(0, amount * targets.length - i)),
        stroke: '#3854dc', strokeWidth: 3, strokeLinecap: 'round', vectorEffect: 'non-scaling-stroke',
        fill: 'none',
      }))}
    </svg>
  </div>
  return <Conditions item={item} step={step} amount={amount} />
}

/** 无图时按来源段落逐个展示关键量，不构造不存在的几何关系。 */
function Conditions({ item, step, amount }: { item: Detail; step: Step; amount: number }) {
  const { source, terms } = useMemo(() => {
    const [field, index] = step.source_ref.split(':')
    const text = item[field as 'analysis' | 'answer_text' | 'question_text']
    const source = text.replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n+/)[Number(index)]
    const selected = step.highlights.filter(value => !value.startsWith('g:') && source.includes(value))
    const terms = selected.length ? selected : [...new Set(source.match(/\d+(?:\.\d+)?%?/g))].slice(0, 8)
    return { source, terms }
  }, [item, step])
  return <div className="conditions">
    <div className="source" style={{ backgroundSize: amount * 100 + '% 100%' }}><Markdown source={source} /></div>
    <div className="quantities">{terms.map((word, i) => {
      const reveal = Math.min(1, Math.max(0, amount * terms.length - i))
      return <span key={i} style={{ opacity: .25 + reveal * .75, transform: 'translateY(' + (1 - reveal) * 7 + 'px)' }}>
        <Markdown source={word} />
      </span>
    })}</div>
  </div>
}
