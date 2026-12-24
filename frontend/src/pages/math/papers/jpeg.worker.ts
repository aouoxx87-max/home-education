import { decode } from 'jpeg-js'

// Do not use the browser's display decoder to decide whether missing scan
// data was repaired. Keep the extra decoded pixels off the UI thread.
self.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    decode(data, {useTArray:true, tolerantDecoding:false, formatAsRGBA:false, maxResolutionInMP:24})
    self.postMessage(true)
  } catch { self.postMessage(false) }
}
