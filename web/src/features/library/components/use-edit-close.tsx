import { useRef, useState } from "react"

import { AlertDialogConfirm } from "../shelves/confirm-dialog"

export function useEditClose(close: () => void) {
  const content = useRef<HTMLDivElement>(null)
  const [confirming, setConfirming] = useState(false)
  return {
    content,
    requestClose() {
      if (content.current?.querySelector('[data-dirty="true"]')) setConfirming(true)
      else close()
    },
    confirmation: <AlertDialogConfirm title="放弃未保存的修改？" description="取消后可继续编辑，放弃后将恢复上次保存的内容。"
      open={confirming} onOpenChange={setConfirming} confirmLabel="放弃修改"
      onConfirm={() => { setConfirming(false); close() }} />,
  }
}
