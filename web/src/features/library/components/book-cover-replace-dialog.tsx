import { ImageOff } from "lucide-react"
import { useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import type { BookCoverCandidate } from "../api"
import { describeApiError } from "../errors"
import type { BookSummary } from "../types"
import { BookCover } from "./book-cover"

export function BookCoverReplaceDialog({
  book,
  candidate,
  open,
  pending,
  error,
  onOpenChange,
  onConfirm,
}: {
  book: Pick<BookSummary, "bookId" | "title" | "cover">
  candidate: BookCoverCandidate
  open: boolean
  pending: boolean
  error: unknown
  onOpenChange: (open: boolean) => void
  onConfirm: (candidate: BookCoverCandidate) => void
}) {
  const [previewFailed, setPreviewFailed] = useState(false)

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (!pending) onOpenChange(next)
    }}>
      <DialogContent className="iread-cover-replace">
        <DialogHeader>
          <DialogTitle>更换封面</DialogTitle>
          <DialogDescription>
            刷新元数据时发现了《{book.title}》的新封面。确认后才会替换当前封面。
          </DialogDescription>
        </DialogHeader>
        <div className="iread-cover-replace__compare">
          <figure>
            <div className="iread-cover-replace__frame">
              <BookCover book={book} variant="grid" ratio="2:3" />
            </div>
            <figcaption>当前封面</figcaption>
          </figure>
          <figure>
            <div className="iread-cover-replace__frame">
              {previewFailed ? (
                <div className="iread-cover-replace__fallback">
                  <ImageOff aria-hidden="true" />
                  <span>无法预览</span>
                </div>
              ) : (
                <img src={candidate.url} alt="候选封面预览" onError={() => { setPreviewFailed(true) }} />
              )}
            </div>
            <figcaption>新封面 · {candidate.source}</figcaption>
          </figure>
        </div>
        {error !== null ? (
          <Alert variant="destructive">
            <AlertDescription>
              {describeApiError(error, { fallback: "更换封面失败，请重试。" })}
            </AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={() => { onOpenChange(false) }}>
            保留当前封面
          </Button>
          <Button type="button" disabled={pending} onClick={() => { onConfirm(candidate) }}>
            {pending ? "正在更换…" : "更换封面"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
