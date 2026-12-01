import { X } from "lucide-react"
import { useState } from "react"

import { Button } from "@/components/ui/button"

import { describeApiError } from "../errors"
import type { BookActionNotice } from "./book-action-feedback"

interface UpdateError {
  title: string
  error: unknown
  updatedAt: number
  retrying: boolean
  retry: () => void
}

function CloseNotice({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <Button type="button" size="icon-sm" variant="ghost" aria-label={label} onClick={onClose}>
      <X aria-hidden="true" />
    </Button>
  )
}

function UpdateErrorNotice({ title, error, retrying, retry }: UpdateError) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null

  return (
    <div className="iread-book-action-notice" data-error="true">
      <div className="iread-book-action-notice__body">
        <p className="iread-book-action-notice__message" role="alert" aria-atomic="true">
          {title}。{describeApiError(error)}
        </p>
        <Button size="sm" type="button" variant="outline" onClick={retry} disabled={retrying}>
          {retrying ? "重试中…" : "重试"}
        </Button>
      </div>
      <CloseNotice label="关闭读取失败提示" onClose={() => setDismissed(true)} />
    </div>
  )
}

export function BookActionNotices({ notices, dismiss, updateError }: {
  notices: BookActionNotice[]
  dismiss: (key: string) => void
  updateError?: UpdateError
}) {
  if (notices.length === 0 && updateError === undefined) return null

  return (
    <section className="iread-book-action-notices" aria-label="书籍操作提示">
      {notices.map((notice) => (
        <div key={notice.key} className="iread-book-action-notice" data-error={notice.error ?? false}>
          <p className="iread-book-action-notice__message" role={notice.error ? "alert" : "status"} aria-atomic="true">
            <span className="iread-book-action-notice__title" title={notice.title}>《{notice.title}》</span>
            {notice.message}
          </p>
          <CloseNotice label={`关闭《${notice.title}》操作提示`} onClose={() => dismiss(notice.key)} />
        </div>
      ))}
      {updateError !== undefined ? <UpdateErrorNotice key={updateError.updatedAt} {...updateError} /> : null}
    </section>
  )
}
