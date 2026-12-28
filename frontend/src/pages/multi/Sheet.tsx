import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Crop, Expand, Image, Info, Minus, Plus } from 'lucide-react'
import type { Item, Region } from '../../api/multi'
import { Preview } from './Canvas'

type Drag = { start: Region; index: number; edge: string; x: number; y: number; pointer: number }
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

/** 用归一化坐标进行平移、四角缩放及补框，边界包含最后一个像素。 */
function move({ start, edge, x, y }: Drag, u: number, v: number): Region {
  const dx = u - x, dy = v - y
  const r = start.x + start.w, b = start.y + start.h
  if (edge === 'draw') return {
    x: Math.min(x, u, 999), y: Math.min(y, v, 999),
    w: Math.max(1, Math.abs(dx)), h: Math.max(1, Math.abs(dy)),
  }
  if (!edge) return {
    ...start, x: clamp(start.x + dx, 0, 1000 - start.w), y: clamp(start.y + dy, 0, 1000 - start.h),
  }
  const left = edge.includes('w') ? clamp(start.x + dx, 0, r - 1) : start.x
  const top = edge.includes('n') ? clamp(start.y + dy, 0, b - 1) : start.y
  return {
    x: left, y: top,
    w: (edge.includes('e') ? clamp(r + dx, left + 1, 1000) : r) - left,
    h: (edge.includes('s') ? clamp(b + dy, top + 1, 1000) : b) - top,
  }
}

type Props = {
  parent: number; image: ImageBitmap; rows: Item[]; current: number; selected: number[]
  editing: boolean; locked: boolean; focus: (position: number) => void
  change: (regions: Region[]) => void; edit: () => void; stop: (save: boolean) => void
  expand: () => void
}

/** 题框与原图共用定位容器，滚动、缩放均不改变题框的归一化数值。 */
export function Sheet({ parent, image, rows, current, selected, editing, locked,
  focus, change, edit, stop, expand }: Props) {
  const [zoom, setZoom] = useState(100)
  const [part, setPart] = useState(0)
  const [adding, add] = useState(false)
  const sheet = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const regions = rows[current]?.regions ?? []
  const drawing = editing && (adding || !regions.length)

  useEffect(() => {
    setPart(0)
    add(false)
    drag.current = null
  }, [current, editing])

  useEffect(() => {
    const area = sheet.current?.parentElement
    const box = sheet.current?.querySelector<HTMLElement>('.active')
    if (!area || !box) return
    area.scrollTo({
      left: box.offsetLeft + box.offsetWidth / 2 - area.clientWidth / 2 + 17,
      top: box.offsetTop + box.offsetHeight / 2 - area.clientHeight / 2 + 22,
    })
  }, [current, zoom])

  /** 每次都相对实际显示区域换算，避免滚动期间指针偏移。 */
  function point(e: PointerEvent) {
    const b = sheet.current!.getBoundingClientRect()
    return {
      x: clamp(Math.round((e.clientX - b.left) * 1000 / b.width), 0, 1000),
      y: clamp(Math.round((e.clientY - b.top) * 1000 / b.height), 0, 1000),
    }
  }

  function start(e: PointerEvent<HTMLDivElement>) {
    if (!editing || drag.current || e.button !== 0) return
    const target = e.target as HTMLElement
    const box = target.closest<HTMLElement>('.active')
    if (!drawing && !box) return
    const index = drawing ? regions.length : Number(box!.dataset.index)
    if (drawing) add(true)
    const edge = drawing ? 'draw' : target.dataset.edge ?? ''
    const { x, y } = point(e)
    drag.current = { start: regions[index], index, edge, x, y, pointer: e.pointerId }
    e.currentTarget.setPointerCapture(e.pointerId)
    setPart(index)
    e.preventDefault()
  }

  function update(e: PointerEvent) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    const { x, y } = point(e)
    const next = regions.slice()
    next[d.index] = move(d, x, y)
    change(next)
  }

  function release(e: PointerEvent) {
    if (drag.current?.pointer !== e.pointerId) return
    drag.current = null
    add(false)
    setPart(Math.max(0, Math.min(part, regions.length - 1)))
  }

  return <section className="pane">
    <div className="between phead">
      <div className="inline"><Image size={19} /><h2>原图预览</h2><span className="info">#{parent}</span></div>
      <div className="inline zoom">
        <button className="tool" aria-label="缩小" disabled={zoom <= 75} onClick={() => setZoom(zoom - 25)}><Minus size={17} /></button>
        <button title="还原比例" onClick={() => setZoom(100)}>{zoom}%</button>
        <button className="tool" aria-label="放大" disabled={zoom >= 200} onClick={() => setZoom(zoom + 25)}><Plus size={17} /></button>
        <span className="sep" /><button className="tool" aria-label="查看完整原图" onClick={expand}><Expand size={17} /></button>
      </div>
    </div>
    <div className="viewport">
      <div ref={sheet} className={'sheet' + (drawing ? ' drawing' : '')} style={{ width: zoom + '%' }}
        onPointerDown={start} onPointerMove={update} onLostPointerCapture={release}
        onPointerUp={release} onPointerCancel={release}>
        <Preview image={image} />
        {rows.map((row, i) => !row.removed && row.regions.map((r, j) =>
          <button key={i + '-' + j} data-index={j}
            aria-label={`定位第 ${i + 1} 题第 ${j + 1} 个区域`}
            onClick={() => { if (!editing) focus(i) }}
            className={['region', current === i && 'active', row.hasMistakeMark && 'mistake',
              !selected.includes(i) && 'off', editing && current === i && 'resize'].filter(Boolean).join(' ')}
            style={{ left: r.x / 10 + '%', top: r.y / 10 + '%', width: r.w / 10 + '%', height: r.h / 10 + '%' }}>
            <i style={{ left: r.x < 45 ? 0 : -21 }}>{i + 1}{row.regions.length > 1 && '.' + (j + 1)}</i>
            {editing && i === current && ['nw','ne','sw','se'].map(edge =>
              <span className={'handle ' + edge} data-edge={edge} key={edge} />)}
          </button>))}
      </div>
    </div>
    <div className="between pfoot">
      {editing ? <>
        <span>{drawing ? '在原图上拖出题框' : '拖动选框或四角调整范围'}</span>
        <div className="inline">
          {regions.length > 0 && <button onClick={() => { change(regions.filter((_, j) => j !== part)); setPart(0) }}>删除框 {part + 1}</button>}
          {regions.length > 0 && regions.length < 4 && <button onClick={() => add(!adding)}>{adding ? '停止补框' : '补框'}</button>}
          <button onClick={() => stop(false)}>取消</button>
          <button className="link" onClick={() => stop(true)}>完成调整</button>
        </div>
      </> : <>
        <span className="inline"><Info size={16} />点击题框，定位右侧题目</span>
        {rows[current] && !rows[current].removed && <button className="link" disabled={locked} onClick={edit}><Crop size={16} />{regions.length ? '调整题框' : '手动补框'}</button>}
      </>}
    </div>
  </section>
}
