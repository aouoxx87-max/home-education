import { useEffect, useRef, useState } from 'react'
import type { Geometry } from '../../api/math'

// Orthogonal legs meet at (a²/c, ±ab/c). Do not substitute the diagonals for the legs.
export function KiteFigure({
  g,
  split = false,
  interactive = false,
}: {
  g: Geometry
  split?: boolean
  interactive?: boolean
}) {
  const host = useRef<HTMLDivElement>(null),
    [webgl, setWebgl] = useState(false)
  const c = Math.hypot(g.legA, g.legB),
    left = 90,
    right = 430,
    x = left + 340 * (g.legA / c) ** 2,
    h = (340 * g.legA * g.legB) / (c * c),
    mid = 210,
    gap = split ? 13 : 0
  useEffect(() => {
    if (!interactive || !host.current) return
    const el = host.current
    let disposed = false,
      destroy = () => {}
    import('three')
      .then((T) => {
        if (disposed) return
        const renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
        renderer.setSize(520, 420, false)
        el.append(renderer.domElement)
        const scene = new T.Scene(),
          cam = new T.OrthographicCamera(0, 520, 420, 0, 0.1, 10)
        cam.position.z = 1
        const meshes = [-1, 1].map((s) => {
          const shape = new T.Shape()
          shape.moveTo(left, 420 - mid - s * gap)
          shape.lineTo(right, 420 - mid - s * gap)
          shape.lineTo(x, 420 - mid - s * (gap + h))
          shape.closePath()
          const mesh = new T.Mesh(
            new T.ShapeGeometry(shape),
            new T.MeshBasicMaterial({ color: s < 0 ? 0xaecbff : 0x96e2d3, side: T.DoubleSide }),
          )
          scene.add(mesh)
          return mesh
        })
        renderer.render(scene, cam)
        setWebgl(true)
        const lost = (e: Event) => {
          e.preventDefault()
          setWebgl(false)
        }
        renderer.domElement.addEventListener('webglcontextlost', lost)
        destroy = () => {
          renderer.domElement.removeEventListener('webglcontextlost', lost)
          meshes.forEach((m) => {
            m.geometry.dispose()
            m.material.dispose()
          })
          renderer.dispose()
          renderer.forceContextLoss()
          renderer.domElement.remove()
        }
      })
      .catch(() => setWebgl(false))
    return () => {
      disposed = true
      destroy()
    }
  }, [interactive, x, h, gap])
  return (
    <>
      <div className="kite-diagram">
        <div ref={host} aria-hidden="true" />
        <svg
          viewBox="0 0 520 420"
          role="img"
          aria-label={`两个全等直角三角形，各有 ${g.legA} ${g.unit} 和 ${g.legB} ${g.unit} 的直角边`}
        >
          {[-1, 1].map((s) => {
            const base = mid + s * gap,
              y = base + s * h,
              u = [-g.legA / c, (-s * g.legB) / c],
              v = [g.legB / c, (-s * g.legA) / c]
            return (
              <g key={s}>
                <polygon
                  points={`${left},${base} ${x},${y} ${right},${base}`}
                  fill={interactive && webgl ? 'none' : s < 0 ? '#b7d3ff' : '#a2e5d5'}
                  stroke={s < 0 ? '#2d60ac' : '#168574'}
                  strokeWidth="3"
                />
                <polyline
                  fill="none"
                  stroke="#245987"
                  strokeWidth="2"
                  points={`${x + 12 * u[0]},${y + 12 * u[1]} ${x + 12 * (u[0] + v[0])},${y + 12 * (u[1] + v[1])} ${x + 12 * v[0]},${y + 12 * v[1]}`}
                />
                <text x={(left + x) / 2} y={(base + y) / 2 + s * 18} textAnchor="middle">
                  {g.legA} {g.unit}
                </text>
                <text x={(right + x) / 2 + 16} y={(base + y) / 2 + s * 12}>
                  {g.legB} {g.unit}
                </text>
              </g>
            )
          })}
          {interactive && !split && (
            <>
              <path d={`M${left} ${mid}H${right}`} className="cut-line" />
              <path d={`M${x} ${mid - h}v${2 * h}`} className="cut-line alt" />
            </>
          )}
        </svg>
      </div>
      {interactive && !webgl && <small>平面分步示意 · 可继续拆题</small>}
    </>
  )
}

export function Kite({ g, focus }: { g: Geometry; focus: () => void }) {
  const [step, setStep] = useState(1),
    [hint, setHint] = useState(''),
    [answer, setAnswer] = useState('')
  const half = Number(((g.legA * g.legB) / 2).toFixed(8))
  return (
    <section className="m-panel kite">
      <div className="m-line">
        <h2>拆一拆风筝</h2>
        <span aria-label={`第 ${step} 步`} className="pips">
          {[1, 2, 3].map((v) => (
            <i key={v} data-on={v <= step} />
          ))}
        </span>
      </div>
      <p>
        <b>第 {step} 步　</b>
        {
          [
            '沿哪条线剪开，可以得到两个直角三角形？',
            '算一算：一个直角三角形的面积是多少？',
            '两个三角形一样大。算出总面积，填回原题。',
          ][step - 1]
        }
      </p>
      <div className="mat">
        <KiteFigure g={g} split={step > 1} interactive />
        <div className="pick">
          {step === 1 ? (
            <>
              <button onClick={() => setHint('再观察两个直角：剪开后，每一块都要保留一个完整的直角。')}>
                连接上下顶点
              </button>
              <button
                onClick={() => {
                  setStep(2)
                  setHint('')
                }}
              >
                连接左右顶点
              </button>
            </>
          ) : step === 2 ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (answer.trim() && Number(answer) === half) {
                  setStep(3)
                  setHint(`${g.legA} × ${g.legB} ÷ 2 = ${half} ${g.unit}²`)
                } else setHint('直角边相乘后，还要除以 2。')
              }}
            >
              <input
                className="blank"
                aria-label="每块面积"
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />{' '}
              {g.unit}²　<button>核对每块面积</button>
            </form>
          ) : (
            <button onClick={focus}>回到填空处 ↑</button>
          )}
        </div>
      </div>
      <div className="m-line">
        <small role="status">{hint || '观察图形，试着动手拆一拆'}</small>
        <button
          onClick={() => {
            setStep(1)
            setHint('')
            setAnswer('')
          }}
        >
          ↻ 重来
        </button>
      </div>
    </section>
  )
}
