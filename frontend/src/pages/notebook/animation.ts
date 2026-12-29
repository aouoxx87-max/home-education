export type Cue = { begin: number; text: string }
export type Movie = { root: SVGSVGElement; cues: Cue[]; duration: number }

const namespace = 'http://www.w3.org/2000/svg'
const shapes = new Set('svg line polyline polygon rect circle ellipse path text tspan g defs marker metadata'.split(' '))
const effects = new Set(['animate', 'set', 'animateTransform', 'animateMotion'])
const targets = new Set(('x y x1 x2 y1 y2 cx cy r rx ry dx dy width height opacity fill-opacity stroke-opacity ' +
  'stroke-width stroke-dashoffset stroke-dasharray font-size points fill stroke color d visibility display').split(' '))

/** 后端只允许秒或毫秒偏移，不解释事件或脚本。 */
function seconds(time: string | null) {
  const match = time?.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(ms|s)?$/)
  if (!match) return undefined
  const value = Number(match[1]) / (match[2] === 'ms' ? 1000 : 1)
  return Number.isFinite(value) ? value : undefined
}

/** 缺少或损坏的讲稿不影响已通过安全筛选的动画和图内字幕。 */
function readCues(source: SVGSVGElement): Cue[] {
  const data = source.querySelector('metadata#narration')?.textContent
  if (!data) return []
  try {
    const cues = JSON.parse(data)
    if (!Array.isArray(cues) || !cues.every((cue, i) =>
      Number.isFinite(cue?.begin) && cue.begin >= 0 && cue.begin < 40 &&
      (!i || cue.begin > cues[i - 1].begin) && typeof cue.text === 'string' && cue.text.trim()
    )) return []
    return cues
  } catch {
    return []
  }
}

/** 在独立 XML 文档中检查图元、资源和动画目标，再将 SVG 导入禁用脚本的沙箱。 */
export function loadAnimation(frame: HTMLIFrameElement, svg: string): Movie {
  const doc = frame.contentDocument!
  const xml = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const source = xml.querySelector('svg')
  if (xml.doctype || !source || source.parentNode !== xml) throw new Error()
  let end = 0
  for (const node of [source, ...source.querySelectorAll('*')]) {
    const tag = node.localName
    if (node.namespaceURI !== namespace || !(shapes.has(tag) || effects.has(tag))) throw new Error()
    for (const attr of node.attributes) {
      if (attr.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue
      if (attr.namespaceURI || /^(on|href|src|style)/i.test(attr.name)) throw new Error()
      if (/^marker-(start|mid|end)$/.test(attr.name) && /^url\(\s*#[\p{L}\p{N}_.-]+\s*\)$/u.test(attr.value.trim())) continue
      if (/url\s*\(|\\|\/\*|@|:/i.test(attr.value)) throw new Error()
    }
    if (!effects.has(tag)) continue
    const target = node.getAttribute('attributeName')
    if (tag === 'animateMotion' ? target !== null : tag === 'animateTransform'
      ? target !== 'transform' : !targets.has(target ?? '')) throw new Error()
    const begin = seconds(node.getAttribute('begin') ?? '0')
    if (begin === undefined || begin < 0 || begin >= 40) continue
    const finish = seconds(node.getAttribute('end'))
    const raw = node.getAttribute('dur')
    const dur = seconds(raw)
    // 持久 set 没有自然终点，不让 indefinite 污染其他效果和旁白时钟。
    if (finish !== undefined && finish > begin && finish <= 40) end = Math.max(end, finish)
    else if (tag === 'set' && (raw === null || raw === 'indefinite')) end = Math.max(end, begin)
    else if (dur !== undefined && dur > 0 && Number.isFinite(begin + dur)) end = Math.max(end, begin + dur)
  }

  const cues = readCues(source)
  const last = cues.at(-1)?.begin ?? 0
  // 旁白只给出起点，最后一步按上一段的节奏停留，不能截短尚未结束的动画。
  const hold = cues.length > 1 ? Math.max(4, Math.min(6, last - cues[cues.length - 2].begin)) : 4
  const duration = Math.min(40, Math.max(end, cues.length ? last + hold : 0))
  if (!(duration > 0)) throw new Error()
  const root = doc.importNode(source, true)
  root.setAttribute('width', '100%')
  root.setAttribute('height', '100%')
  doc.body.replaceChildren(root)
  root.pauseAnimations()
  root.setCurrentTime(0)
  return { root, cues, duration }
}
