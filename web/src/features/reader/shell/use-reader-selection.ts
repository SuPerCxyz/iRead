import { useEffect, useState } from "react"

import type { ReaderSelection } from "../reading-tools"
import { isEpubReaderEngine, isPdfReaderEngine, type ReaderEngine } from "./engine"

export function useReaderSelection(engine: ReaderEngine | null, enabled: boolean) {
  const [active, setActive] = useState<{ engine: ReaderEngine; selection: ReaderSelection } | null>(null)

  useEffect(() => {
    if (!enabled || !engine || (!isEpubReaderEngine(engine) && !isPdfReaderEngine(engine))) return
    let timer = 0
    const read = () => {
      if (document.activeElement?.closest("[data-reader-selection-tools]")) return
      const selection = engine.getSelection()
      setActive(selection ? { engine, selection } : null)
    }
    const update = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(read, 120)
    }
    const unsubscribe = isEpubReaderEngine(engine) ? engine.subscribeSelection(update) : undefined
    const unsubscribeLocation = engine.subscribeLocation(update)
    if (isPdfReaderEngine(engine)) document.addEventListener("selectionchange", update)
    update()
    return () => {
      window.clearTimeout(timer)
      unsubscribe?.()
      unsubscribeLocation()
      document.removeEventListener("selectionchange", update)
    }
  }, [enabled, engine])

  return enabled && active?.engine === engine ? active.selection : null
}
