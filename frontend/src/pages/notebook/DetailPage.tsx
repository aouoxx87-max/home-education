import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronDown, ChevronUp, Expand, Pencil, Save, Trash2 } from 'lucide-react'
import { detail, DetailError, saveRecord, saveStem, type Detail } from '../../api/notebook'
import { publishUpdate } from '../../api/notebookEvents'
import { Dialog } from '../../components/dialog'
import { QuestionFigure } from '../../components/QuestionFigure'
import { Analysis, Markdown } from '../review/Markdown'
import { LoadState, Mark, Pill, Stars, Tags } from './Questions'
import { useResource, type Actions } from './useNotebook'
import { Lesson } from './Lesson'
import './detail.css'

/** 详情链接只接受一对完整编号，直达页面无需列表缓存。 */
export function DetailPage({ params, actions }: { params: URLSearchParams; actions: Actions }) {
  const id = params.get('id') ?? ''
  const origin = params.get('origin_id') ?? ''
  if (params.size !== 2 || ![id, origin].every(raw => /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(+raw))) {
    return <section className="empty">题目编号无效<br /><a className="link" href="#mistakes">返回我的错题本</a></section>
  }
  return <Reader id={+id} origin={+origin} actions={actions} />
}

/** 返回来源条目，直接打开或新窗口无历史来源时回总览。 */
function back() {
  if (history.state?.source?.startsWith('#mistakes') && history.length > 1) history.back()
  else location.replace('#mistakes')
}

/** 仅展示题号与来源均吻合的结果，缺题或删除时立即卸载播放器。 */
function Reader({ id, origin, actions }: { id: number; origin: number; actions: Actions }) {
  const { data, loading, error, missing } = useResource('detail:' + id, actions,
    signal => detail(id, origin, signal))
  const removed = actions.removed.has(id)
  useLayoutEffect(() => {
    if (removed) back()
  }, [removed])
  if (removed) return null
  if (!data) return <div className="detail">
    <div className="hero"><button className="control" onClick={back}><ArrowLeft size={16} />返回错题本</button></div>
    {missing ? <div className="empty">这道题已删除或已重新识别</div> :
      <LoadState error={error} retry={actions.refresh} />}
  </div>
  return <Content item={data} actions={actions} loading={loading} error={error} />
}

/** 一次打开中只在主动展开或首次实际播放时推进一次复习状态。 */
function Content({ item, actions, loading, error }: {
  item: Detail; actions: Actions; loading: boolean; error?: string
}) {
  const [folded, fold] = useState(false)
  const [confirming, confirm] = useState(false)
  const [editing, edit] = useState(false)
  const [invalidated, invalidate] = useState<string>()
  const engaged = useRef(false)
  useLayoutEffect(() => {
    if (invalidated !== item.content_version) invalidate(undefined)
  }, [item.content_version, invalidated])
  const deleting = actions.deleting.has(item.id)

  /** 手动再复习、撤销或重播后不会自动再次推进。 */
  function engage() {
    if (engaged.current) return
    engaged.current = true
    if (item.review_status === 'pending') {
      void actions.change({ id: item.id, review_revision: item.review_revision, from_status: 'pending', to_status: 'reviewing' })
    }
  }

  return <div className="detail">
    <div className="hero">
      <div className="row">
        <button className="back" aria-label="返回错题列表" title="返回错题列表" onClick={back}><ArrowLeft size={18} /></button>
        <h1>错题详情</h1><span className="idtag">题目 ID　{item.id}</span><Stars value={item.difficulty_stars} />
      </div>
      <div className="row">
        <Pill status={item.review_status} />
        <Mark item={item} actions={actions} loading={loading || !!error} full />
        <button className="danger" disabled={deleting} onClick={() => confirm(true)}><Trash2 size={17} />删除</button>
      </div>
    </div>
    {error && <p role="alert">未能同步最新题目，已保留草稿。<button className="link" onClick={actions.refresh}>重试</button></p>}
    <div className="cols">
      <section className="box">
        <div className="between"><h2>题目</h2>
          <button disabled={deleting} onClick={() => edit(true)}><Pencil />编辑</button>
        </div>
        <div className="qtext"><Markdown source={item.question_text} /></div>
        {item.svg && <Art key={item.svg} svg={item.svg} />}
        <div className="knowledge">知识点
          <Tags tags={item.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean)} />
        </div>
      </section>
      <section className="box">
        <div className="between"><h2>题目解析</h2>
          {!folded && <button onClick={() => fold(true)}><ChevronUp />收起解析</button>}
        </div>
        {folded ? <div className="fold">先试着自己解答，再对照解题步骤。
          <button className="control" disabled={deleting || loading || actions.busy || !!error}
            onClick={() => { fold(false); engage() }}><ChevronDown size={16} />查看解析</button>
        </div> : <>
          {item.analysis.trim() ? <Analysis source={item.analysis} /> : <p className="solved subtle">暂无解析</p>}
          <div className="final"><span>正确答案</span>
            {item.answer_text.trim() ? <Markdown source={item.answer_text} /> : '暂无答案'}
          </div>
        </>}
      </section>
    </div>
    {invalidated === item.content_version ? <section className="box wide">题干已保存，正在同步讲解素材…</section> :
      <Lesson key={item.content_version} item={item} onPlay={engage} refresh={actions.refresh}
      blocked={!!error || editing || confirming || deleting} loading={loading || actions.busy} />}
    <Editor item={item} field="record_text" refresh={actions.refresh} />
    {editing && <Editor item={item} field="question_text" close={nextVersion => {
      if (nextVersion && nextVersion !== item.content_version) invalidate(item.content_version)
      edit(false)
    }} refresh={actions.refresh} />}
    {confirming && <Dialog title="删除这道错题？" onClose={() => confirm(false)} locked={deleting}>
      <p>将移除题目 #{item.id}、配图、答案及相关记录。上传原图保留。</p>
      <div className="actions">
        <button className="control" disabled={deleting} onClick={() => confirm(false)}>取消</button>
        <button className="primary red" disabled={deleting} onClick={() => {
          confirm(false)
          void actions.discard(item.id)
        }}><Trash2 size={16} />删除</button>
      </div>
    </Dialog>}
  </div>
}

/** 配图和放大弹窗均只使用隔离图片，加载失败时折叠图位。 */
function Art({ svg }: { svg: string }) {
  const [zoom, enlarge] = useState(false)
  const [failed, fail] = useState(false)
  if (failed) return null
  return <div className="art">
    <QuestionFigure svg={svg} hidden={false} onResult={url => fail(!url)} />
    <button className="expand" aria-label="放大配图" title="放大配图" onClick={() => enlarge(true)}><Expand size={16} /></button>
    {zoom && <Dialog title="题目配图" onClose={() => enlarge(false)}>
      <QuestionFigure svg={svg} hidden={false} onResult={url => fail(!url)} />
    </Dialog>}
  </div>
}

/** 记录与题干各自维护草稿。编辑中后台刷新不替换草稿或原始写入版本。 */
function Editor({ item, field, close, refresh }: {
  item: Detail; field: 'record_text' | 'question_text'; close?: (nextVersion?: string) => void; refresh: () => void
}) {
  const stem = field === 'question_text'
  const [draft, setDraft] = useState<string | null>(() => stem || !item.record_text ? item[field] : null)
  const [version] = useState(item.content_version)
  const [saving, setSaving] = useState(false)
  const [error, fail] = useState('')
  const [saved, setSaved] = useState<string>()
  const [success, showSuccess] = useState(false)
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => active.current?.abort(), [])
  useLayoutEffect(() => {
    if (saved === item[field]) setSaved(undefined)
  }, [item, saved, field])

  /** 保存所选的一项，冲突时只重读并显示变化，不以新版本自动重发。 */
  async function save() {
    if (draft === null || active.current) return
    const controller = new AbortController()
    active.current = controller
    setSaving(true)
    fail('')
    try {
      const next = stem ? await saveStem(item.id, draft, version, controller.signal) : undefined
      if (!stem) await saveRecord(item.id, draft, controller.signal)
      if (controller.signal.aborted) return
      publishUpdate({ type: stem ? 'content' : 'record', id: item.id })
      setSaved(draft)
      setDraft(null)
      showSuccess(true)
      close?.(next)
    } catch (reason) {
      if (controller.signal.aborted) return
      fail(reason instanceof DetailError ? reason.message : '未收到保存回执，请核对后再试')
      if (reason instanceof DetailError && [404, 409].includes(reason.status)) refresh()
    } finally {
      active.current = null
      setSaving(false)
    }
  }

  const input = <>
    <textarea rows={stem ? 6 : 3} aria-label={stem ? '题干' : '错题记录'} value={draft ?? ''}
      readOnly={saving} onChange={event => setDraft(event.target.value)}
      placeholder={stem ? '请输入题干' : '写下当时的答案、出错的原因，或下次解题要注意的地方…'} />
    {error && <p role="alert">{error}</p>}
    {stem && item.content_version !== version && <p role="alert">内容已变更，请保留需要的文字，取消后核对最新题目。</p>}
    <div className={stem ? 'actions' : 'row'}>
      <button className="primary" disabled={saving || (stem && (!draft?.trim() || item.content_version !== version))}
        onClick={save}><Save size={15} />{saving ? '保存中…' : '保存'}</button>
      <button className="control" disabled={saving} onClick={() => {
        setDraft(null)
        fail('')
        close?.()
      }}>取消</button>
    </div>
  </>
  if (stem) return <Dialog title="编辑题目" locked={saving} onClose={close!}>{input}</Dialog>
  const text = saved ?? item.record_text
  return <section className="box note wide">
    <div className="between">
      <div className="row"><h2>错题记录</h2>{success && <span className="record" role="status">已保存</span>}</div>
      {draft === null && <button onClick={() => { showSuccess(false); setDraft(text) }}><Pencil />编辑</button>}
    </div>
    {draft !== null ? input : <div className="written">{text || '还没有记录，点击编辑写下自己的思路。'}</div>}
  </section>
}
