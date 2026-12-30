import { useEffect, type RefObject } from "react"

// 移动浏览器的软键盘有时只缩小 visualViewport，100dvh 仍会延伸到键盘下。
export function useReaderViewport(ref: RefObject<HTMLElement | null>, enabled: boolean, centered = false, bottom = false) {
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
        if (bottom) node.style.bottom = keyboard ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + "px" : ""
        if (centered) node.style.top = keyboard ? viewport.offsetTop + viewport.height / 2 + "px" : ""
        const focused = document.activeElement
        if (keyboard && focused instanceof HTMLElement && node.contains(focused)) {
          // 横屏时编辑框可能与键盘上沿仅相交几像素，nearest 不一定会移动。
          focused.scrollIntoView({ block: centered && focused instanceof HTMLTextAreaElement ? "center" : "nearest" })
        }
      })
    }
    document.addEventListener("focusin", adjust)
    viewport.addEventListener("resize", adjust)
    viewport.addEventListener("scroll", adjust)
    adjust()
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("focusin", adjust)
      viewport.removeEventListener("resize", adjust)
      viewport.removeEventListener("scroll", adjust)
    }
  }, [bottom, centered, enabled, ref])
}
