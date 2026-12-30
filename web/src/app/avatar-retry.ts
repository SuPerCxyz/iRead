const delays = [1000, 3000]

// 每次加载失败只安排一次补试。超过预算后只响应真实恢复，不再启动轮询。
export function watchAvatarRetry(attempt: number, retry: () => void) {
  let timer: number | undefined
  const visibleOnline = () => navigator.onLine && document.visibilityState === "visible"
  const schedule = (delay: number) => {
    if (timer !== undefined || !visibleOnline()) return
    timer = window.setTimeout(() => {
      timer = undefined
      if (!visibleOnline()) return
      dispose()
      retry()
    }, delay)
  }
  const resume = () => schedule(250)
  const restored = (event: PageTransitionEvent) => {
    // 首次加载也会派发 pageshow，不应消耗一次恢复机会。
    if (event.persisted) resume()
  }
  function dispose() {
    window.clearTimeout(timer)
    window.removeEventListener("online", resume)
    window.removeEventListener("pageshow", restored)
    document.removeEventListener("visibilitychange", resume)
  }
  window.addEventListener("online", resume)
  window.addEventListener("pageshow", restored)
  document.addEventListener("visibilitychange", resume)
  if (attempt < delays.length) schedule(delays[attempt])
  return dispose
}
