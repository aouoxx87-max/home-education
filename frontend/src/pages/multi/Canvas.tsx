import { useLayoutEffect, useRef } from 'react'
import type { Cut, Region } from '../../api/multi'

const whole: Region[] = [{ x: 0, y: 0, w: 1000, h: 1000 }]

/** 只从方向修正后的原图取像素，各区域依次纵向贴在白底上。 */
function render(canvas: HTMLCanvasElement, image: ImageBitmap, regions: Region[], max: number) {
  const parts = regions.map(r => {
    const x = Math.floor(r.x * image.width / 1000)
    const y = Math.floor(r.y * image.height / 1000)
    const w = Math.ceil((r.x + r.w) * image.width / 1000) - x
    const h = Math.ceil((r.y + r.h) * image.height / 1000) - y
    return { x, y, w, h }
  })
  const width = Math.max(...parts.map(p => p.w))
  const height = parts.reduce((total, p) => total + p.h, 0)
  const scale = Math.min(1, max / Math.max(width, height))
  if (width * height * scale * scale > 24_000_000) throw new Error('裁切图超过 2400 万像素，请调整题框')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('浏览器无法创建画布，请缩小题框')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  let top = 0
  for (const { x, y, w, h } of parts) {
    context.drawImage(image, x, y, w, h, 0, top * scale, w * scale, h * scale)
    top += h
  }
}

/** 左侧和缩略预览均复用相同坐标换算，不按屏幕尺寸反推裁切像素。 */
export function Preview({ image, regions = whole, small = false }: {
  image: ImageBitmap; regions?: Region[]; small?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    render(ref.current!, image, regions, small ? 720 : 4096)
  }, [image, regions, small])
  return <canvas ref={ref} />
}

/** 超出上传限制时改用 JPEG，并以最终文件本身供用户确认。 */
export async function crop(image: ImageBitmap, position: number, attempt: number, regions: Region[]): Promise<Cut> {
  const canvas = document.createElement('canvas')
  render(canvas, image, regions, Infinity)
  const encode = (type: string) => new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('裁切失败，请缩小题框')), type, 0.94)
  })
  const limit = 16 * 1024 * 1024
  let file = await encode('image/png')
  if (file.size > limit) file = await encode('image/jpeg')
  canvas.width = canvas.height = 0
  if (file.size > limit) throw new Error('裁切图超过 16 MiB，请缩小题框')
  return { position, attempt, regions, file }
}

/** 展示即将提交的 Blob，离开预览立即释放 URL。 */
export function ConfirmImage({ cut }: { cut: Cut }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const url = URL.createObjectURL(cut.file)
    ref.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [cut])
  return <img ref={ref} alt={`第 ${cut.position + 1} 题裁切预览`} />
}
