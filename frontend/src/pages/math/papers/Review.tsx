import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CloudCheck,
  Crop,
  GripVertical,
  Plus,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import {
  asset, figureAsset,
  message,
  pending,
  request,
  type Block,
  type Box,
  type Paper,
  type Writing,
} from '../../../api/papers'
import { Preview } from './Preview'
import { blankIds } from '../../../api/math'
import { QuestionRenderer } from '../QuestionRenderer'

interface Props {
  paper: Paper
  initial: number
  close: (paper: Paper) => void
  onExpired: () => void
}

export function Review({ paper, initial, close, onExpired }: Props) {
  const [latest, setLatest] = useState(paper)
  const [q, edit] = useState(paper.questions[initial])
  const [reviewed, setReviewed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ratio, setRatio] = useState(1)
  const [crop, setCrop] = useState<{ index: number; box: Box }>()
  const list = useRef<HTMLDivElement>(null)
  const dirty = latest.questions[q.position] !== q
  const remaining = pending(latest)
  const uncertain = q.blocks.some((b) => b.kind !== 'figure' && b.uncertain.length)

  useEffect(() => {
    list.current?.scrollTo(0, 0)
    document
      .querySelector('.steps [aria-current=true]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [q.position])

  async function save(action: 'draft' | 'confirm' | 'back' | number) {
    if (busy) return
    try {
      setError('')
      setBusy(true)
      let data = latest
      if (dirty || action === 'confirm') {
        data = await request<Paper>('/' + latest.id + '/questions/' + q.position, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...q, reviewed, confirm: action === 'confirm' }),
        })
        setLatest(data)
      }
      if (action === 'back' || action === 'confirm') return close(data)
      setReviewed(false)
      edit(data.questions[typeof action === 'number' ? action : q.position])
    } catch (e) {
      setError(message(e, onExpired))
    } finally {
      setBusy(false)
    }
  }

  function replace(i: number, block: Block) {
    const blocks = q.blocks.slice()
    blocks[i] = block
    edit({ ...q, blocks })
  }

  function reorder(from: number, to: number) {
    const blocks = q.blocks.slice()
    blocks.splice(to, 0, ...blocks.splice(from, 1))
    edit({ ...q, blocks })
  }

  function add(kind: Writing['kind']) {
    replace(q.blocks.length, { kind, text: '', uncertain: [] })
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLTextAreaElement>('article:last-child textarea')?.focus(),
    )
  }

  return (
    <>
      <section className="paper sheet summary">
        <div className="bar">
          <div>
            <h1>逐题校对</h1>
            <p>{paper.name}</p>
          </div>
          <button disabled={busy || !!crop} onClick={() => save('back')}>
            <ArrowLeft />
            返回识别结果
          </button>
        </div>
        <div className="steps paper-tabs">
          <strong>
            已校对 {latest.questions.length - remaining.length} / {latest.questions.length} 题
          </strong>
          {latest.questions.map((item, i) => (
            <button
              key={i}
              aria-current={i === q.position}
              disabled={busy || !!crop}
              className={item.confirmed ? 'complete' : ''}
              onClick={() => save(i)}
            >
              {item.confirmed && <Check />}
              {String(item.number).padStart(2, '0')}
            </button>
          ))}
        </div>
      </section>
      <div className="split">
        <Preview
          paper={latest}
          current={q}
          crop={crop?.box}
          select={crop || busy ? undefined : save}
          adjust={busy ? undefined : (box) => (crop ? setCrop({ ...crop, box }) : edit({ ...q, box }))}
        />
        <section className="paper sheet editor">
          <div className="bar">
            <h2>
              第{' '}
              <input
                aria-label="题号"
                value={q.number}
                maxLength={32}
                disabled={busy || !!crop}
                style={{ width: Math.max(1.3, q.number.length * 0.72) + 'em' }}
                onChange={(e) => edit({ ...q, number: e.target.value })}
              />{' '}
              题
            </h2>
            <small className={q.confirmed && !dirty ? 'saved' : 'warn'}>
              {q.confirmed && !dirty ? '已校对' : '待校对'}
            </small>
            <select
              aria-label="题型"
              disabled={busy || !!crop}
              value={q.category}
              onChange={(e) => edit({ ...q, category: e.target.value })}
            >
              {['填空题', '选择题', '计算题', '判断题', '应用题', '其他'].map((kind) => (
                <option key={kind}>{kind}</option>
              ))}
            </select>
          </div>
          {error && <p role="alert">{error}</p>}
          {crop ? (
            <>
              <p className="notice">拖动原图中的选框和四角，框选需要的配图。</p>
              <div className="crop-view">
                <div
                  style={{ aspectRatio: (ratio * (crop.box[2] - crop.box[0])) / (crop.box[3] - crop.box[1]) }}
                >
                  <img
                    alt="裁剪预览"
                    onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
                    src={asset(paper.id)}
                    style={{
                      width: 100 / (crop.box[2] - crop.box[0]) + '%',
                      transform: 'translate(' + -crop.box[0] * 100 + '%, ' + -crop.box[1] * 100 + '%)',
                    }}
                  />
                </div>
              </div>
              <footer className="bar end">
                <button className="outlined" onClick={() => setCrop(undefined)}>
                  取消
                </button>
                <button
                  className="primary"
                  onClick={() => {
                    replace(crop.index, { kind: 'figure', box: crop.box, file: '' })
                    setCrop(undefined)
                  }}
                >
                  应用裁剪
                </button>
              </footer>
            </>
          ) : (
            <>
              {(dirty || q.needsReview || !!q.warnings?.length) && <label className="notice caution"><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />已对照原图核对疑点：{q.warnings?.join('；') || '题意与配图'}</label>}
              {uncertain && (
                <div className="notice caution">
                  <TriangleAlert />
                  请对照原图核对高亮内容
                </div>
              )}
              <div className="bar tools">
                <h3>题目描述</h3>
                <button disabled={busy} onClick={() => add('text')}>
                  <Plus />
                  文字
                </button>
                <button disabled={busy} onClick={() => add('formula')}>
                  ƒx 公式
                </button>
                <button disabled={busy} onClick={() => add('subquestion')}>
                  子题
                </button>
                <button disabled={busy} onClick={() => add('option')}>
                  <Plus />
                  选项
                </button>
                <button disabled={busy} onClick={() => setCrop({ index: q.blocks.length, box: q.box })}>
                  <Plus />
                  配图
                </button>
              </div>
              <div className="scroll-list" ref={list}>
                {q.blocks.map((block, i) => (
                  <article
                    key={i}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault()
                      const source = e.dataTransfer.getData('application/x-block')
                      if (source && q.blocks[Number(source)] && !busy) reorder(Number(source), i)
                    }}
                  >
                    <span
                      draggable={!busy}
                      onDragStart={(e) => e.dataTransfer.setData('application/x-block', String(i))}
                    >
                      <GripVertical size={19} />
                    </span>
                    {block.kind === 'figure' ? (
                      <div className="illustration">
                        {block.assetId || block.file ? (
                          <img src={block.assetId ? figureAsset(block.assetId) : asset(paper.id, block.file)} alt="题目配图" />
                        ) : (
                          <p>已调整配图，保存后更新</p>
                        )}
                        <button disabled={busy} onClick={() => setCrop({ index: i, box: block.box })}>
                          <Crop size={16} />
                          重新裁剪
                        </button>
                      </div>
                    ) : (
                      <TextBlock block={block} disabled={busy} change={(b) => replace(i, b)} />
                    )}
                    <div className="commands">
                      {i > 0 && (
                        <button disabled={busy} aria-label="上移" onClick={() => reorder(i, i - 1)}>
                          <ArrowUp />
                        </button>
                      )}
                      {i < q.blocks.length - 1 && (
                        <button disabled={busy} aria-label="下移" onClick={() => reorder(i, i + 1)}>
                          <ArrowDown />
                        </button>
                      )}
                      <button
                        disabled={busy}
                        aria-label="移除内容"
                        onClick={() => edit({ ...q, blocks: q.blocks.filter((_, j) => i !== j) })}
                      >
                        <Trash2 />
                      </button>
                    </div>
                  </article>
                ))}
              </div>
              <details className="verify-meta">
                <summary>知识点、可信答案与几何条件</summary>
                <p>请对照原图输入。文字中可用 $公式$、[blank:空位英文标识]；调整空位后先保存草稿。</p>
                <label>
                  知识点
                  <input value={q.topic || ''} onChange={(e) => edit({ ...q, topic: e.target.value })} />
                </label>
                {blankIds(q.document).map((k, i) => (
                  <label key={k}>
                    可信答案 {i + 1}
                    <input
                      value={q.answers?.[k] || ''}
                      onChange={(e) => {
                        const a = { ...q.answers }
                        if (e.target.value) a[k] = e.target.value
                        else delete a[k]
                        edit({ ...q, answers: a })
                      }}
                    />
                  </label>
                ))}
                <label>
                  核对讲解
                  <textarea
                    value={q.explanation || ''}
                    onChange={(e) => edit({ ...q, explanation: e.target.value })}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={!!q.geometry}
                    onChange={(e) =>
                      edit({
                        ...q,
                        geometry: e.target.checked
                          ? {
                              kind: 'right-kite',
                              rightAngles: 2,
                              congruent: true,
                              legA: 0,
                              legB: 0,
                              unit: 'dm',
                            }
                          : null,
                      })
                    }
                  />
                  已核对：风筝由两个全等直角三角形组成，求总面积
                </label>
                {q.geometry && (
                  <>
                    <p>上下各有一个直角，两组三角形的对应直角边相等。</p>
                    {(['legA', 'legB'] as const).map((k, i) => (
                      <label key={k}>
                        直角边 {i + 1}
                        <input
                          type="number"
                          min="0.001"
                          step="any"
                          value={q.geometry?.[k] || ''}
                          onChange={(e) =>
                            edit({ ...q, geometry: { ...q.geometry!, [k]: Number(e.target.value) } })
                          }
                        />
                      </label>
                    ))}
                    <label>
                      长度单位
                      <select
                        value={q.geometry.unit}
                        onChange={(e) =>
                          edit({ ...q, geometry: { ...q.geometry!, unit: e.target.value as 'dm' } })
                        }
                      >
                        {['mm', 'cm', 'dm', 'm'].map((u) => (
                          <option key={u}>{u}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
              </details>
              <details>
                <summary>已保存的排版预览</summary>
                <QuestionRenderer doc={q.document} />
              </details>
              <footer className="bar">
                <button
                  className={dirty ? 'outlined' : 'saved'}
                  disabled={busy || !dirty}
                  onClick={() => save('draft')}
                >
                  <CloudCheck />
                  {busy ? '保存中' : dirty ? '保存草稿' : q.confirmed ? '已保存' : '草稿已保存'}
                </button>
                <button
                  disabled={busy || !q.position}
                  className="outlined"
                  onClick={() => save(q.position - 1)}
                >
                  上一题
                </button>
                <button disabled={busy} className="primary" onClick={() => save('confirm')}>
                  确认校对
                  <ArrowRight />
                </button>
              </footer>
            </>
          )}
        </section>
      </div>
    </>
  )
}

function TextBlock({
  block,
  change,
  disabled,
}: {
  block: Writing
  change: (value: Writing) => void
  disabled: boolean
}) {
  const label = { text: '题干', formula: '公式', option: '选项', subquestion: '子题' }[block.kind]
  return (
    <label className={'editable ' + block.kind}>
      {block.kind !== 'text' && <small>{label}</small>}
      <span aria-hidden="true">
        {Array.from(block.text).map((c, i) =>
          block.uncertain.includes(i) ? <mark key={i}>{c}</mark> : c,
        )}{' '}
      </span>
      <textarea
        rows={1}
        disabled={disabled}
        aria-label={label}
        placeholder={'输入' + label}
        value={block.text}
        maxLength={8000}
        onChange={(e) => {
          const text = e.target.value
          const delta = text.length - block.text.length
          const end = e.target.selectionStart
          const uncertain = block.uncertain
            .map((i) => (i >= end - delta ? i + delta : i))
            .filter((i) => text[i] === block.text[i >= end ? i - delta : i])
          change({ ...block, text, uncertain })
        }}
      />
    </label>
  )
}
