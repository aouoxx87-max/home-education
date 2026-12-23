import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Download, ZoomIn, ZoomOut } from 'lucide-react'
import { asset, type Box, type Paper, type Question } from '../../../api/papers'

interface Props {
  paper: Paper
  current?: Question
  crop?: Box
  select?: (index: number) => void
  adjust?: (box: Box) => void
}

export function Preview({ paper, current, crop, select, adjust }: Props) {
  const [zoom, setZoom] = useState(100)
  const scroll = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number, y: number, box: Box, handle: string } | null>(null)
  const active = current?.position

  function locate() {
    const viewport = scroll.current
    const image = page.current
    const target = crop ?? current?.box
    if (!viewport || !image || !target) return
    viewport.scrollTop = (target[1] + target[3]) / 2 * image.clientHeight - viewport.clientHeight / 2
    viewport.scrollLeft = (target[0] + target[2]) / 2 * image.clientWidth - viewport.clientWidth / 2
  }

  useEffect(locate, [zoom, active, !!crop])

  function begin(e: PointerEvent<HTMLDivElement>) {
    if (!current || !adjust) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const handle = (e.target as HTMLElement).dataset.handle ?? ''
    drag.current = { x: e.clientX, y: e.clientY, handle, box: crop ?? current.box }
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    if (!drag.current || !adjust || !page.current) return
    const { box: [l, t, r, b], x, y, handle } = drag.current
    const dx = (e.clientX - x) / page.current.clientWidth
    const dy = (e.clientY - y) / page.current.clientHeight
    const bound = (value: number, min = 0, max = 1) => Math.max(min, Math.min(value, max))
    if (!handle) {
      const a = bound(dx, -l, 1 - r), c = bound(dy, -t, 1 - b)
      adjust([l + a, t + c, r + a, b + c])
    } else {
      adjust([handle.includes('w') ? bound(l + dx, 0, r - .02) : l,
        handle.includes('n') ? bound(t + dy, 0, b - .02) : t,
        handle.includes('e') ? bound(r + dx, l + .02) : r,
        handle.includes('s') ? bound(b + dy, t + .02) : b])
    }
  }

  const done = paper.stage === 'ready'
  return <section className="paper sheet preview">
    <div className="bar">
      <h2>{crop ? '调整配图' : current ? '试卷原图 · 第 1 页' : '分题预览'}</h2>
      <a href={asset(paper.id, 'original')} title="下载原卷"><Download size={17} /></a>
      <button className="outlined" aria-label="缩小" onClick={() => setZoom(Math.max(50, zoom - 25))}><ZoomOut /></button>
      <button className="pill" aria-label="还原缩放" onClick={() => setZoom(100)}>{zoom}%</button>
      <button className="outlined" aria-label="放大" onClick={() => setZoom(Math.min(300, zoom + 25))}><ZoomIn /></button>
    </div>
    <div className="viewport" ref={scroll}>
      {paper.stage === 'correct' ? <p className="waiting">正在校正照片…</p> :
        <div className="page-image" ref={page} style={{ width: zoom + '%' }}>
          <img src={asset(paper.id)} alt="校正后的试卷" onLoad={locate} draggable={false} />
          {!crop && current?.blocks.map((b,i) => b.kind === 'figure' && <div key={'figure'+i} aria-label="模型或人工图框" style={{position:'absolute',pointerEvents:'none',border:'2px dashed #cb6028',left:b.box[0]*100+'%',top:b.box[1]*100+'%',width:(b.box[2]-b.box[0])*100+'%',height:(b.box[3]-b.box[1])*100+'%',zIndex:2}} />)}
          {paper.boxes.map((original, i) => {
            const q = paper.questions[i]
            const editing = active === i
            const [l, t, r, b] = editing ? crop ?? current!.box : q?.box ?? original
            const uncertain = q?.blocks.some(block => block.kind !== 'figure' && block.uncertain.length)
            const state = editing ? 'editing' : current ? 'muted' : !done
              ? q ? 'finished' : i === paper.questions.length ? 'scanning' : 'muted'
              : q.confirmed ? 'finished' : uncertain ? 'check' : ''
            return <div key={i} className={'frame ' + state}
              style={{ left: l * 100 + '%', top: t * 100 + '%', width: (r - l) * 100 + '%', height: (b - t) * 100 + '%' }}
              onClick={() => !editing && select?.(i)}
              onPointerDown={editing ? begin : undefined} onPointerMove={editing ? move : undefined}
              onLostPointerCapture={() => { drag.current = null }}>
              <b>{editing && crop ? '配图' : q?.number ?? i + 1}</b>
              {editing && ['nw', 'ne', 'se', 'sw'].map(h => <i key={h} data-handle={h} />)}
            </div>
          })}
        </div>}
    </div>
  </section>
}
