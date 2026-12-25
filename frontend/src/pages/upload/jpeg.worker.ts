import { decode } from 'jpeg-js'

export type JpegResult = 'valid' | 'resource' | 'pixels' | 'damaged'

self.onmessage = ({data}: MessageEvent<{bytes: ArrayBuffer; pixels: number}>) => {
  const reply = (result: JpegResult) => self.postMessage(result)
  if (!Number.isSafeInteger(data.pixels) || data.pixels < 1 || data.pixels > 24_000_000) return reply('pixels')
  // jpeg-js 0.4.4 accounts (unsubsampled CMYK) 16 B/pixel for DCT blocks,
  // 4 for component lines, 4 for getData, 3 for RGB output. Add 16 MiB for
  // tables and MCU rounding. This bounds codec accounting, not process RSS.
  const budget = Math.min(640, 16 + Math.ceil(data.pixels * 27 / 1024 ** 2))
  try {
    decode(data.bytes, {useTArray:true, tolerantDecoding:false, formatAsRGBA:false,
      maxResolutionInMP:24, maxMemoryUsageInMB:budget})
    reply('valid')
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (/maxMemoryUsageInMB limit exceeded|could not allocate|array buffer allocation failed|out of memory/i.test(message)) reply('resource')
    else if (message.includes('maxResolutionInMP limit exceeded')) reply('pixels')
    else reply('damaged')
  }
}
