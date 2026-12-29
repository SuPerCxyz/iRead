export type ReaderAssets = "pdf" | "epub" | "comic"

export function readerAssetGroup(path: string): ReaderAssets | null {
  if (path.startsWith("/pdfjs/") || /^\/assets\/pdf\.worker\.(compat|min)-[\w-]+\.mjs$/.test(path)) return "pdf"
  if (/^\/assets\/pdf-[\w-]+\.js$/.test(path)) return "pdf"
  if (/^\/assets\/(epub|paginator|fixed-layout|tts)-[\w-]+\.js$/.test(path)) return "epub"
  if (/^\/assets\/comic-[\w-]+\.js$/.test(path)) return "comic"
  return null
}

// 书包发布前确认阅读组件已完整落盘。只发送格式，不能将书籍、凭据或任意 URL 交给 SW。
export async function prepareReaderAssets(group: ReaderAssets, signal: AbortSignal) {
  const registration = await navigator.serviceWorker.ready
  const workers = new Set([navigator.serviceWorker.controller, registration.waiting, registration.installing])
  if (!navigator.serviceWorker.controller) throw new Error("离线组件尚未就绪，请重新打开页面后重试")
  for (const worker of workers) {
    if (!worker) continue
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const channel = new MessageChannel()
      const failed = new Error("离线阅读组件未准备好，请检查网络并重试。")
      const timeout = window.setTimeout(() => finish(failed), 120_000)
      const cancel = () => finish(signal.reason)
      function finish(error?: unknown) {
        window.clearTimeout(timeout)
        signal.removeEventListener("abort", cancel)
        channel.port1.close()
        if (error) reject(error)
        else resolve()
      }
      signal.addEventListener("abort", cancel, { once: true })
      channel.port1.onmessage = event => finish(event.data === true ? undefined : failed)
      try {
        worker.postMessage({ type: "PREPARE_READER", group }, [channel.port2])
      } catch {
        finish(failed)
      }
    })
  }
}
