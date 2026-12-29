import { useEffect, type RefObject } from "react"

// 移动浏览器的软键盘有时只缩小 visualViewport，100dvh 仍会延伸到键盘下。
export function useReaderViewport(ref: RefObject<HTMLElement | null>, enabled: boolean, centered = false) {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!enabled || !viewport) return
    let frame = 0
    const adjust = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const node = ref.current
        if (!node) return
        const keyboard = viewport.scale === 1 && window.innerHeight - viewport.height > 100
        node.style.maxHeight = keyboard ? Math.max(viewport.height - 16, 1) + "px" : ""
        if (centered) node.style.top = keyboard ? viewport.offsetTop + viewport.height / 2 + "px" : ""
        const focused = document.activeElement
        if (keyboard && focused instanceof HTMLElement && node.contains(focused)) {
          focused.scrollIntoView({ block: "nearest" })
        }
      })
    }
    viewport.addEventListener("resize", adjust)
    viewport.addEventListener("scroll", adjust)
    adjust()
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener("resize", adjust)
      viewport.removeEventListener("scroll", adjust)
    }
  }, [centered, enabled, ref])
}
