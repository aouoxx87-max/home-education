import { buf as crc32 } from 'crc-32'
import type { JpegResult } from './jpeg.worker'

const damaged = () => new Error('图片损坏，无法预览。')
const resource = () => new Error('校验图片的可用内存不足，请关闭其他页面或选择较小的图片。')

export async function validate(file: File, signal: AbortSignal) {
  if (!file.size) throw new Error('图片为空，请重新选择。')
  if (file.size > 16 * 1024 * 1024) throw new Error('图片不能超过 16 MiB。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)
  if (!png && !(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)) {
    throw new Error('请选择 JPG 或 PNG 图片。')
  }
  if (png) validatePng(bytes)
  else checkJpegEnd(bytes)
  const bitmap = await createImageBitmap(file).catch((error: Error) => {
    if (error.name === 'QuotaExceededError' || /out of memory|allocation failed/i.test(error.message))
      throw resource()
    throw damaged()
  })
  const pixels = bitmap.width * bitmap.height
  bitmap.close()
  signal.throwIfAborted()
  if (pixels > 24_000_000) throw new Error('图片不能超过 2400 万像素。')
  if (!png) await validateJpeg(bytes.buffer, pixels, signal)
}

// 浏览器可能显示动画首帧或修复截断的图片，替换待传图之前须完整校验。
function validatePng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer)
  if (bytes.length < 33) throw damaged()
  if (view.getUint32(16) * view.getUint32(20) > 24_000_000) throw new Error('图片不能超过 2400 万像素。')
  let ended = false,
    animation = false,
    hasFrameControl = false
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const size = view.getUint32(pos),
      end = pos + size + 12
    if (end > bytes.length) throw damaged()
    const tag = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8))
    if (crc32(bytes.subarray(pos + 4, end - 4)) >>> 0 !== view.getUint32(end - 4)) throw damaged()
    if (tag === 'acTL') {
      if (size !== 8 || !view.getUint32(pos + 8)) throw damaged()
      if (view.getUint32(pos + 8) > 1) throw new Error('仅支持单帧图片。')
      animation = true
    }
    if (tag === 'fcTL') hasFrameControl = true
    // IDAT before fcTL is a separate default picture, not the single animation frame.
    if (tag === 'IDAT' && animation && !hasFrameControl) throw new Error('仅支持单帧图片。')
    if (tag === 'IEND') {
      ended = size === 0 && view.getUint32(pos + 8) === 0xae426082
      break
    }
    pos = end
  }
  if (!ended) throw damaged()
}

function checkJpegEnd(bytes: Uint8Array) {
  let end = bytes.lastIndexOf(0xd9)
  while (end > 0 && bytes[end - 1] !== 0xff) end = bytes.lastIndexOf(0xd9, end - 1)
  if (end <= 0) throw damaged()
}

async function validateJpeg(buffer: ArrayBuffer, pixels: number, signal: AbortSignal) {
  const worker = new Worker(new URL('./jpeg.worker.ts', import.meta.url), { type: 'module' })
  let stop: (() => void) | undefined
  try {
    const result = await new Promise<JpegResult>((resolve, reject) => {
      stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
      worker.onmessage = (e) => resolve(e.data)
      worker.onerror = worker.onmessageerror = () =>
        reject(new Error('无法完成图片校验，请更换图片或稍后再试。'))
      worker.postMessage({ bytes: buffer, pixels }, [buffer])
    })
    if (result === 'resource') throw resource()
    if (result === 'pixels') throw new Error('图片不能超过 2400 万像素。')
    if (result !== 'valid') throw damaged()
  } finally {
    if (stop) signal.removeEventListener('abort', stop)
    worker.terminate()
  }
}
