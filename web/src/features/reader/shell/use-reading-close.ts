import { useLayoutEffect, useRef } from "react"

import { queueReadingClose } from "@/features/reading/reading-closes"

export function useReadingClose(bookId: string, ready: boolean, offline = false) {
  const readyRef = useRef(false)

  useLayoutEffect(() => {
    if (ready) readyRef.current = true
  }, [ready])

  useLayoutEffect(() => {
    const readerPath = window.location.pathname
    let recorded = false

    function leave(keepalive: boolean) {
      if (!readyRef.current || recorded) return
      recorded = true
      queueReadingClose(bookId, keepalive && !offline)
    }

    const pageHide = () => leave(true)
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) recorded = false
    }
    window.addEventListener("pagehide", pageHide)
    window.addEventListener("pageshow", pageShow)
    return () => {
      window.removeEventListener("pagehide", pageHide)
      window.removeEventListener("pageshow", pageShow)
      // 仅在实际切换路线时记站内离开，开发重挂载和退出取消都不会写入。
      if (window.location.pathname !== readerPath) leave(false)
    }
  }, [bookId, offline])
}
