type Update = { type: 'review' | 'delete' | 'content' | 'record'; id: number }
const channelName = 'xiaoxiao-review'

/** 同页导航和其他标签页均只接收变更类型与题号，不传递题目内容。 */
export function publishUpdate(update: Update) {
  window.dispatchEvent(new CustomEvent('notebook-change', { detail: update }))
  if (!('BroadcastChannel' in window)) return
  const channel = new BroadcastChannel(channelName)
  channel.postMessage(update)
  channel.close()
}

/** 由当前挂载页面根据事件重新读取最新数据。 */
export function subscribeUpdates(receive: (update: Update) => void) {
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel(channelName) : null
  if (channel) channel.onmessage = event => receive(event.data)
  const local = (event: Event) => receive((event as CustomEvent<Update>).detail)
  window.addEventListener('notebook-change', local)
  return () => {
    window.removeEventListener('notebook-change', local)
    channel?.close()
  }
}
