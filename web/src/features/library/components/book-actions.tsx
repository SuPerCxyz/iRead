import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BookOpen, BookmarkPlus, CircleCheck, Database, Download, EllipsisVertical, Heart, Info, Pencil, RefreshCw, RotateCcw } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { useRef, useState, type ComponentProps } from "react"
import { createPath, Link, useLocation, useNavigate } from "react-router-dom"

import { Button } from "@/components/ui/button"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"
import { newClientMutationId } from "@/features/reader/session/progress-sync"
import { readingQueryKeys } from "@/features/reading/query-keys"
import { apiGet } from "@/lib/api"
import { METADATA_SOURCES_PATH } from "@/lib/path"

import { bookDownloadUrl, refreshBookMetadata, replaceBookCover, setBookCompletion, setBookFavorite, type BookCoverCandidate, type BookMetadataRefreshResult } from "../api"
import { describeApiError } from "../errors"
import { bookDetailLink, type LibraryDetailOrigin } from "../detail-navigation"
import { libraryQueryKeys } from "../query-keys"
import type { BookDetail, BookSummary } from "../types"
import type { BookActionFeedback } from "./book-action-feedback"
import { BookCoverReplaceDialog } from "./book-cover-replace-dialog"
import { BookMetadataDialog } from "./book-metadata-dialog"
import { BookTitleDialog } from "./book-title-dialog"

type BookActionSize = ComponentProps<typeof Button>["size"]

export interface BookIndexAction {
  label: "取消整理" | "重试整理"
  onSelect: () => void
}

interface BookActionsProps {
  book: Pick<BookSummary, "bookId" | "title" | "cover" | "favorite" | "finished" | "manualFinished" | "progress" | "readingCapabilities">
  variant?: "overlay" | "inline"
  size?: BookActionSize
  iconOnly?: boolean
  onAddToShelf?: (restoreFocus: (event: Event) => void) => void
  detailFrom?: string
  libraryDetail?: LibraryDetailOrigin
  offerPreview?: boolean
  onManageOffline?: () => void
  indexAction?: BookIndexAction
  onFeedback?: (feedback: BookActionFeedback) => void
}

const refreshLabels: Record<string, string> = {
  title: "书名", displayTitle: "显示书名", subtitle: "副标题", authors: "作者",
  publisher: "出版社", publishedAt: "出版时间", language: "语言", identifier: "标识",
  series: "系列", seriesIndex: "系列序号",
}

function refreshFeedback(result: BookMetadataRefreshResult): Omit<BookActionFeedback, "action"> {
  const changed = result.filledFields.map((field) => refreshLabels[field] ?? field)
  if (result.coverFilled) changed.push("封面")
  if (changed.length > 0) {
    const partial = result.failedSources.length > 0 ? "部分来源查询失败。" : ""
    return { message: `已补全${changed.join("、")}。${partial}` }
  }
  if (result.failedSources.length > 0) {
    return { message: "未能补全元数据，部分来源查询失败。", error: true }
  }
  return { message: result.candidateCount === 0 ? "没有找到可用的元数据。" : "没有可补全的元数据字段。" }
}

export function BookActions({
  book,
  variant = "overlay",
  size,
  iconOnly = false,
  onAddToShelf,
  detailFrom,
  libraryDetail,
  offerPreview = false,
  onManageOffline,
  indexAction,
  onFeedback,
}: BookActionsProps) {
  const [editor, setEditor] = useState<"title" | "metadata" | null>(null)
  const [confirmRefresh, setConfirmRefresh] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState<(() => void) | null>(null)
  const [coverCandidate, setCoverCandidate] = useState<BookCoverCandidate | null>(null)
  const [coverDialogOpen, setCoverDialogOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const transferringFocus = useRef(false)
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const refreshViews = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: libraryQueryKeys.book(book.bookId) }),
      queryClient.invalidateQueries({ queryKey: libraryQueryKeys.booksRoot }),
      queryClient.invalidateQueries({ queryKey: libraryQueryKeys.shelvesRoot }),
      queryClient.invalidateQueries({ queryKey: readerQueryKeys.book(book.bookId) }),
    ])
  }
  const favorite = useMutation({
    mutationFn: (next: boolean) => setBookFavorite(book.bookId, next),
    networkMode: "always",
    onSuccess: async (next) => {
      queryClient.setQueryData<BookDetail>(libraryQueryKeys.book(book.bookId), (detail) =>
        detail === undefined ? detail : { ...detail, favorite: next },
      )
      onFeedback?.({ action: "favorite", message: next ? "已收藏。" : "已取消收藏。" })
      await refreshViews()
    },
    onError: (error) => onFeedback?.({
      action: "favorite",
      message: describeApiError(error, { fallback: "无法更新收藏，请重试。" }), error: true,
    }),
  })
  const completion = useMutation({
    mutationFn: (manualFinished: boolean) => setBookCompletion(book.bookId, manualFinished),
    networkMode: "always",
    onSuccess: async (state) => {
      for (const key of [libraryQueryKeys.book(book.bookId), readerQueryKeys.book(book.bookId)]) {
        queryClient.setQueryData<BookDetail>(key, entry => entry ? { ...entry, ...state } : entry)
      }
      onFeedback?.({ action: "completion", message: state.manualFinished ? "已标记为读完。" : "已撤销人工读完标记。" })
      await Promise.all([
        refreshViews(),
        queryClient.invalidateQueries({ queryKey: readingQueryKeys.statsRoot }),
        queryClient.invalidateQueries({ queryKey: readingQueryKeys.recent }),
      ])
    },
    onError: (error) => onFeedback?.({ action: "completion", error: true,
      message: describeApiError(error, { fallback: "无法更新读完状态，请重试。" }) }),
  })
  const refresh = useMutation({
    mutationFn: () => refreshBookMetadata(book.bookId),
    networkMode: "always",
    onMutate: () => onFeedback?.({ action: "refresh", message: "正在刷新元数据…" }),
    onSuccess: async (result) => {
      if (result.coverCandidate !== null) {
        replaceCover.reset()
        setCoverCandidate(result.coverCandidate)
        setCoverDialogOpen(true)
        const filled = result.filledFields.map((field) => refreshLabels[field] ?? field)
        const prefix = filled.length > 0 ? `已补全${filled.join("、")}；` : ""
        const partial = result.failedSources.length > 0 ? "部分来源查询失败。" : ""
        onFeedback?.({ action: "refresh", message: `${prefix}发现新封面，请确认是否更换。${partial}` })
      } else {
        onFeedback?.({ action: "refresh", ...refreshFeedback(result) })
      }
      await refreshViews()
    },
    onError: (error) => onFeedback?.({
      action: "refresh",
      message: describeApiError(error, { fallback: "刷新元数据失败，请重试。" }), error: true,
    }),
  })
  const replaceCover = useMutation({
    mutationFn: (candidate: BookCoverCandidate) => replaceBookCover(book.bookId, candidate),
    networkMode: "always",
    onSuccess: async () => {
      setCoverDialogOpen(false)
      setCoverCandidate(null)
      onFeedback?.({ action: "refresh", message: "封面已更换。" })
      await refreshViews()
    },
    onError: () => {
      // 错误在确认对话框中展示，保留候选封面供重试。
    },
  })
  const inline = variant === "inline"
  const favoriteAction = book.favorite ? "取消收藏" : "收藏"
  const transferFocus = (action: () => void) => {
    transferringFocus.current = true
    action()
  }
  const focusTrigger = (event: Event) => {
    if (triggerRef.current === null) return
    event.preventDefault()
    triggerRef.current.focus({ preventScroll: true })
  }

  return (
    <div className={`iread-book-actions iread-book-actions--${variant}`}>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            size={inline && !iconOnly ? size : "icon-sm"}
            variant={inline ? (iconOnly ? "ghost" : "outline") : "secondary"}
            className="iread-book-actions__button"
            data-book-actions-trigger
            aria-label={`更多操作《${book.title}》`}
          >
            <EllipsisVertical aria-hidden="true" />
            {inline && !iconOnly ? <span className="iread-book-actions__label">更多</span> : null}
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="iread-book-actions__menu" align="end" sideOffset={4} collisionPadding={8}
            onCloseAutoFocus={(event) => {
              if (transferringFocus.current) {
                event.preventDefault()
                transferringFocus.current = false
              }
            }}>
            {detailFrom !== undefined ? (
              <DropdownMenu.Item asChild className="iread-book-actions__item">
                <Link {...bookDetailLink(book.bookId, detailFrom, location.key, libraryDetail)}>
                  <Info aria-hidden="true" />查看详细信息
                </Link>
              </DropdownMenu.Item>
            ) : null}
            {onAddToShelf !== undefined ? (
              <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => transferFocus(() => onAddToShelf(focusTrigger))}>
                <BookmarkPlus aria-hidden="true" />管理书架
              </DropdownMenu.Item>
            ) : null}
            <DropdownMenu.Item className="iread-book-actions__item" disabled={favorite.isPending}
              onSelect={() => favorite.mutate(!book.favorite)}>
              <Heart aria-hidden="true" />{favoriteAction}
            </DropdownMenu.Item>
            {book.manualFinished || !book.finished ? <DropdownMenu.Item className="iread-book-actions__item" disabled={completion.isPending}
              onSelect={() => completion.mutate(!book.manualFinished)}>
              <CircleCheck aria-hidden="true" />{book.manualFinished ? "撤销已读完标记" : "标记为已读完"}
            </DropdownMenu.Item> : null}
            {book.readingCapabilities.canRead && (book.progress !== null || book.finished) ? <DropdownMenu.Item className="iread-book-actions__item"
              onSelect={() => navigate(`/read/${encodeURIComponent(book.bookId)}`, { state: {
                from: createPath(location), scrollY: window.scrollY, restart: newClientMutationId(),
              } })}>
              <RotateCcw aria-hidden="true" />从头重读
            </DropdownMenu.Item> : null}
            {offerPreview && book.readingCapabilities.canRead ? (
              <DropdownMenu.Item asChild className="iread-book-actions__item">
                <Link to={`/read/${encodeURIComponent(book.bookId)}?preview=1`} state={{ from: createPath(location), scrollY: 0 }}>
                  <BookOpen aria-hidden="true" />试读
                </Link>
              </DropdownMenu.Item>
            ) : null}
            {onManageOffline && book.readingCapabilities.canRead ? (
              <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => transferFocus(onManageOffline)}>
                <Download aria-hidden="true" />离线下载
              </DropdownMenu.Item>
            ) : null}
            <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => transferFocus(() => setEditor("title"))}>
              <Pencil aria-hidden="true" />修改书名
            </DropdownMenu.Item>
            <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => transferFocus(() => setEditor("metadata"))}>
              <Pencil aria-hidden="true" />手动编辑
            </DropdownMenu.Item>
            <DropdownMenu.Item className="iread-book-actions__item" disabled={refresh.isPending}
              onSelect={() => transferFocus(() => setConfirmRefresh(true))}>
              <RefreshCw aria-hidden="true" />{refresh.isPending ? "正在刷新元数据…" : "刷新元数据"}
            </DropdownMenu.Item>
            <DropdownMenu.Item asChild className="iread-book-actions__item">
              <Link to={METADATA_SOURCES_PATH} state={{ from: createPath(location), scrollY: 0 }}>
                <Database aria-hidden="true" />元数据来源设置
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item asChild className="iread-book-actions__item">
              <a href={bookDownloadUrl(book.bookId)} download><Download aria-hidden="true" />下载原件</a>
            </DropdownMenu.Item>
            {indexAction !== undefined ? (
              <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => {
                if (indexAction.label === "取消整理") transferFocus(() => setConfirmCancel(() => indexAction.onSelect))
                else indexAction.onSelect()
              }}>{indexAction.label}</DropdownMenu.Item>
            ) : null}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <BookTitleDialog bookId={book.bookId} title={book.title} open={editor === "title"}
        onOpenChange={(open) => setEditor(open ? "title" : null)} restoreFocus={focusTrigger}
        onSaved={() => onFeedback?.({ action: "title", message: "书名已修改。" })} />
      <BookMetadataDialog bookId={book.bookId} title={book.title} open={editor === "metadata"}
        onOpenChange={(open) => setEditor(open ? "metadata" : null)} restoreFocus={focusTrigger}
        onSaved={() => { onFeedback?.({ action: "metadata", message: "元数据已保存。" }); void refreshViews() }} />
      {coverCandidate !== null ? (
        <BookCoverReplaceDialog
          book={book}
          candidate={coverCandidate}
          open={coverDialogOpen}
          pending={replaceCover.isPending}
          error={replaceCover.error}
          onOpenChange={(open) => {
            setCoverDialogOpen(open)
            if (!open) {
              setCoverCandidate(null)
              replaceCover.reset()
            }
          }}
          onConfirm={(candidate) => { replaceCover.mutate(candidate) }}
        />
      ) : null}
      {confirmRefresh ? <MetadataConsent bookId={book.bookId} onClose={() => setConfirmRefresh(false)}
        restoreFocus={focusTrigger} onConfirm={() => refresh.mutate()} /> : null}
      <AlertDialog open={confirmCancel !== null} onOpenChange={(open) => { if (!open) setConfirmCancel(null) }}>
        <AlertDialogContent onCloseAutoFocus={focusTrigger}>
          <AlertDialogHeader>
            <AlertDialogTitle>取消整理？</AlertDialogTitle>
            <AlertDialogDescription>取消整理后原件会保留，可稍后重试整理。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>继续整理</AlertDialogCancel>
            <AlertDialogAction onClick={confirmCancel ?? undefined}>取消整理</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function MetadataConsent({ bookId, onClose, onConfirm, restoreFocus }: {
  bookId: string
  onClose: () => void
  onConfirm: () => void
  restoreFocus: (event: Event) => void
}) {
  const query = useQuery({
    queryKey: ["metadata-consent", bookId],
    queryFn: async ({ signal }) => {
      const [global, book] = await Promise.all([
        apiGet<{ offline: boolean }>("/api/v1/settings/privacy", signal),
        apiGet<{ private: boolean; metadataQuery: { title: string; author: string; isbn: string } }>(
          `/api/v1/books/${encodeURIComponent(bookId)}/privacy`, signal),
      ])
      if (global.offline !== false || book.private !== false) return { allowed: false, text: "当前隐私设置不允许查询外部书目。" }
      const { title, author, isbn } = book.metadataQuery
      const fields = [title && "书名 " + title, author && "作者 " + author, isbn && "ISBN " + isbn].filter(Boolean)
      return { allowed: fields.length > 0, text: fields.length ?
        "已启用的外部服务可能收到以下字段，并按候选地址请求封面。" + fields.join("、") : "没有可用于查询的书目信息。" }
    },
    gcTime: 0, retry: false,
  })
  return <AlertDialog open onOpenChange={open => { if (!open) onClose() }}>
    <AlertDialogContent onCloseAutoFocus={restoreFocus}>
      <AlertDialogHeader>
        <AlertDialogTitle>联网刷新元数据？</AlertDialogTitle>
        <AlertDialogDescription>{query.isError ? "无法核对联网权限，请重试。" : query.data?.text ?? "正在核对联网权限…"}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>取消</AlertDialogCancel>
        {query.isError ? <Button variant="outline" onClick={() => void query.refetch()}>重试</Button> :
          <AlertDialogAction disabled={!query.data?.allowed || query.isFetching} onClick={onConfirm}>确认联网查询</AlertDialogAction>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
