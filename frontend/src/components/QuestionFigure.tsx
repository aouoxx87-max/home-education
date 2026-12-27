import { useEffectEvent, useLayoutEffect, useRef } from 'react'

type ImageProps = { svg: string; hidden: boolean; onResult: (url: string | null) => void }

/** 每个图片节点独占 Blob URL，显示时直接复用已经加载好的节点。 */
export function QuestionFigure({ svg, hidden, onResult }: ImageProps) {
  const ref = useRef<HTMLImageElement>(null)
  const report = useEffectEvent(onResult)
  useLayoutEffect(() => {
    const image = ref.current!
    // 独立 XML 图片需要 SVG 命名空间；仅为缺省的历史裸图补上声明。
    const source = svg.replace(/^<svg(?=\s|>)(?![^>]*\sxmlns\s*=)/, '<svg xmlns="http://www.w3.org/2000/svg"')
    let url: string | undefined
    /** 同一节点仅接收首次加载结果，显示期间不再监听旧事件。 */
    function settle(result: string | null) {
      image.onload = image.onerror = null
      report(result)
    }
    try {
      url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }))
      image.onload = () => settle(image.src)
      image.onerror = () => settle(null)
      image.src = url
    } catch {
      settle(null)
    }
    return () => {
      image.onload = image.onerror = null
      image.removeAttribute('src')
      if (url) URL.revokeObjectURL(url)
    }
  }, [svg])
  return <img ref={ref} className="review-figure" alt="题目配图" hidden={hidden} />
}
