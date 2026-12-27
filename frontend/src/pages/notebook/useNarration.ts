import { useLayoutEffect, useRef, useState } from 'react'
import type { Cue } from './animation'

/** 优先本机普通话，其次本机其他中文，最后才考虑联网音色。 */
function chineseVoice(engine: SpeechSynthesis) {
  try {
    const voices = engine.getVoices()
    const chinese = voices.filter(v => /^(zh|cmn|yue)([-_]|$)/i.test(v.lang))
    const local = chinese.filter(v => v.localService)
    const mandarin = (v: SpeechSynthesisVoice) => /^(zh|cmn)[-_](hans[-_])?cn\b/i.test(v.lang)
    return local.find(mandarin) ?? local[0] ?? chinese.find(mandarin) ?? chinese[0]
  } catch {
    return undefined
  }
}

type Reading = { utterance: SpeechSynthesisUtterance; paused: boolean }

/** 语音只跟随外部 SVG 时钟选中的步骤，不通过朗读结束事件推进动画。 */
export function useNarration(cue: Cue | undefined, playing: boolean, elapsed: number) {
  const engine = typeof window.SpeechSynthesisUtterance === 'function' ? window.speechSynthesis : undefined
  const [voice, setVoice] = useState<SpeechSynthesisVoice>()
  const [enabled, setEnabled] = useState(true)
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState<number>()
  const active = useRef<Reading | null>(null)
  const spoken = useRef<Cue | undefined>(undefined)

  /** 队列由页面共享。只在仍持有本播放器的请求时取消，并先解绑迟到回调。 */
  function stop() {
    const reading = active.current
    active.current = null
    if (!engine || !reading) return
    reading.utterance.onstart = reading.utterance.onend = reading.utterance.onerror = null
    engine.cancel()
    if (reading.paused && engine.paused) engine.resume()
  }

  /** 显式跳转开启新一轮，即使重播时仍处于第一步。 */
  function reset() {
    stop()
    spoken.current = undefined
    setWaiting(undefined)
    setError('')
  }

  useLayoutEffect(() => {
    if (!engine) return
    /** 设备音色可能在页面加载后才可用。 */
    function refresh() {
      setVoice(chineseVoice(engine!))
    }
    window.addEventListener('pagehide', stop)
    engine.addEventListener?.('voiceschanged', refresh)
    refresh()
    return () => {
      window.removeEventListener('pagehide', stop)
      engine.removeEventListener?.('voiceschanged', refresh)
      stop()
    }
  }, [engine])

  /** 从播放、重播和开启语音的用户手势直接发声，切步时也走同一去重入口。 */
  function speak(next: Cue | undefined, time: number) {
    if (!engine || !next || document.hidden) return
    if (spoken.current === next) {
      if (active.current?.paused) {
        active.current.paused = false
        engine.resume()
      }
      return
    }
    stop()
    setWaiting(undefined)
    const selected = voice ?? chineseVoice(engine)
    if (!selected) return
    if (!voice) setVoice(selected)
    spoken.current = next
    if (engine.speaking || engine.pending || engine.paused) {
      setError('其他朗读正在使用语音')
      return
    }
    setError('')
    try {
      const utterance = new SpeechSynthesisUtterance(next.text)
      utterance.voice = selected
      utterance.lang = selected.lang
      active.current = { utterance, paused: false }
      setWaiting(time)
      utterance.onstart = () => {
        if (active.current?.utterance === utterance) setWaiting(undefined)
      }
      /** 旧语音结束或失败的迟到事件不能清除新步骤的状态。 */
      const finish = (event: Event) => {
        if (active.current?.utterance !== utterance) return
        const paused = active.current.paused
        active.current = null
        if (paused && engine.paused) engine.resume()
        setWaiting(undefined)
        if (event.type === 'error') setError('浏览器未能朗读')
      }
      utterance.onend = finish
      utterance.onerror = finish
      engine.speak(utterance)
    } catch {
      active.current = null
      setWaiting(undefined)
      setError('浏览器未能朗读')
    }
  }

  useLayoutEffect(() => {
    if (!enabled || !cue) reset()
    else if (playing) speak(cue, elapsed)
    else if (engine && active.current && !active.current.paused) {
      active.current.paused = true
      engine.pause()
    }
  }, [cue, playing, enabled, voice])

  /** 只有当前动画正在播放时才立即朗读。 */
  function enable() {
    reset()
    setEnabled(true)
    if (playing) speak(cue, elapsed)
  }

  const hint = !engine ? '此浏览器不支持语音朗读' : !voice ? '暂未找到中文音色' :
    !voice.localService ? '浏览器可能联网朗读本步讲稿' : ''
  const retry = error || (waiting !== undefined && elapsed - waiting >= 1.5 ? '语音尚未启动' : '')

  return { enabled, hint, retry, enable, reset, speak, disable: () => setEnabled(false) }
}
