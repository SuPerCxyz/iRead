import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"

export function ReaderFullscreenGuide({ message, close }: { message: string | null; close: () => void }) {
  return <Dialog open={message !== null} onOpenChange={open => { if (!open) close() }}>
    <DialogContent data-reader-guide>
      <DialogHeader>
        <DialogTitle>全屏阅读</DialogTitle>
        <DialogDescription>{message}</DialogDescription>
      </DialogHeader>
    </DialogContent>
  </Dialog>
}
