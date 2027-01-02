import { Versions } from "@/features/hub/daily"
import { reflowableFormat } from "@/features/library/formats"
import { BookOpen } from "lucide-react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom"

import { PageEmpty } from "@/components/app/page-empty"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppearance } from "@/features/appearance/context"
import {
  buttonSizeForDensity,
  type AppearanceButtonSize,
} from "@/features/appearance/model"
import {
  bookDownloadUrl,
  cancelBackgroundTask,
  fetchBackgroundTask,
  fetchBookDetail,
  retryBackgroundTask,
} from "@/features/library/api"
import { useBookActionFeedback, type BookActionFeedback } from "@/features/library/components/book-action-feedback"
import { BookActionNotices } from "@/features/library/components/book-action-notices"
import { BookActions, type BookIndexAction } from "@/features/library/components/book-actions"
import { BookCover } from "@/features/library/components/book-cover"
import { BookActivity, BookFilePanel, BookRelatedPanel } from "@/features/library/components/book-detail-panels"
import { BookReadingLogPanel } from "@/features/library/components/book-reading-log"
import { BookReview } from "@/features/library/components/book-review"
import { DocumentPreviewProblem } from "@/features/library/components/document-preview-problem"
import { documentPreviewPath, documentPreviewQuery } from "@/features/library/document-preview"
import {
  bookAuthorsFor,
  bookSubtitleFor,
  detailFactRows,
} from "@/features/library/components/book-info"
import { readingEntryFor } from "@/features/library/components/book-reading"
import {
  BOOK_STATUS_LABELS,
  BOOK_STATUS_VARIANTS,
} from "@/features/library/components/book-status"
import { QueryError } from "@/features/library/components/query-error"
import {
  describeApiError,
  describeError,
} from "@/features/library/errors"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { indexTaskProgressPercent, indexTaskStatus } from "@/features/library/index-task"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { ReadingCoverageBar } from "@/features/reader/reading-coverage-bar"
import { BookReadingEntries } from "@/features/reader/reading-entries-view"
import { BookCollections } from "@/features/library/shelves/book-collections"
import { AddToShelfDialog } from "@/features/library/shelves/add-to-shelf-dialog"
import {
  FORMAT_LABELS,
  formatProgressPercent,
  isDocumentFormat,
  taskPhaseLabel,
  type BackgroundTask,
  type BookDetail,
} from "@/features/library/types"
import { ApiError } from "@/lib/api"

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function TaskProgress({ task }: { task: BackgroundTask }) {
  const percent = indexTaskProgressPercent(task.progress)

  return (
    <div className="iread-book-task" aria-live="polite">
      <p className="iread-book-task__phase">
        阶段：{taskPhaseLabel(task.progress.phase)}
      </p>
      {percent !== null ? (
        <div className="iread-book-task__progress">
          <Progress
            value={percent}
            aria-label={`整理进度 ${formatProgressPercent(percent)}`}
          />
          <span>{formatProgressPercent(percent)}</span>
        </div>
      ) : (
        <p className="iread-book-task__count">
          已完成 {task.progress.completedUnits} 项，总数未知。
        </p>
      )}
      <p className="iread-book-task__attempt">第 {task.attempt} 次整理</p>
    </div>
  )
}

function DetailSkeleton() {
  return (
    <div className="iread-book__layout" aria-busy="true" aria-label="正在加载书籍">
      <Skeleton className="iread-book__cover-skeleton" />
      <div className="iread-book__info">
        <Skeleton className="iread-book__title-skeleton" />
        <Skeleton className="iread-book__line-skeleton" />
        <Skeleton className="iread-book__line-skeleton" />
        <Skeleton className="iread-book__block-skeleton" />
      </div>
    </div>
  )
}

function BookCoverActions({
  book,
  buttonSize,
  onManageShelves,
  onFeedback,
  indexAction,
  onManageOffline,
  documentReady,
}: {
  book: BookDetail
  buttonSize: AppearanceButtonSize
  onManageShelves?: (restoreFocus: (event: Event) => void) => void
  onFeedback?: (feedback: BookActionFeedback) => void
  indexAction?: BookIndexAction
  onManageOffline: () => void
  documentReady: boolean
}) {
  const entry = readingEntryFor(book)
  const pathID = encodeURIComponent(book.bookId)

  return (
    <div className="iread-book__cover-actions" data-formal-reader={entry.kind === "readable" || undefined}>
      {entry.kind === "readable" ? (
        <Button asChild size={buttonSize}>
          <Link to={`/read/${pathID}`} state={{ from: `/books/${pathID}`, scrollY: 0 }}>{entry.actionLabel}</Link>
        </Button>
      ) : null}
      {documentReady ? <Button asChild size={buttonSize}>
        <Link to={documentPreviewPath(book.bookId)}>预览文档</Link>
      </Button> : null}
      {isDocumentFormat(book.format) ? <Button asChild size={buttonSize} variant="outline">
        <a href={bookDownloadUrl(book.bookId)}>下载原件</a>
      </Button> : null}
      <BookActions book={book} variant="inline" size={buttonSize}
        offerPreview
        onManageOffline={onManageOffline}
        onAddToShelf={onManageShelves} indexAction={indexAction} onFeedback={onFeedback} />
    </div>
  )
}

function DetailFacts({ book }: { book: BookDetail }) {
  const rows = detailFactRows(book).filter(row => row.key !== "fileName" && row.key !== "fileSize")
  if (rows.length === 0) return null

  return (
    <section className="iread-book__metadata" aria-labelledby="book-details-facts">
      <h2 className="iread-book__facts-title" id="book-details-facts">书籍信息</h2>
      <dl className="iread-book__facts-grid">
        {rows.map((row) => (
          <div className="iread-book__fact" key={row.key}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function BookPage() {
  const { id } = useParams<{ id: string }>()
  return <BookDetails key={id} bookId={id} />
}

function BookDetails({ bookId }: { bookId: string | undefined }) {
  const { value } = useAppearance()
  const buttonSize = buttonSizeForDensity(value.density)
  const queryClient = useQueryClient()
  const feedback = useBookActionFeedback()
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const selected = params.get("tab")
  const tab = selected === "log" || selected === "entries" ? selected : "detail"
  const offlineFocus = useRef(false)
  function switchTab(next: string) {
    const search = new URLSearchParams(params)
    if (next === "detail") search.delete("tab")
    else search.set("tab", next)
    setParams(search, { replace: true, state: location.state })
  }
  function focusOffline() {
    offlineFocus.current = false
    document.querySelector<HTMLElement>("[data-book-offline-heading]")?.focus()
  }
  useEffect(() => {
    if (tab !== "detail" || !offlineFocus.current) return
    const frame = requestAnimationFrame(focusOffline)
    return () => cancelAnimationFrame(frame)
  }, [tab])
  const [actionBusy, setActionBusy] = useState(false)
  const [shelfOpen, setShelfOpen] = useState(false)
  const shelfFocus = useRef<((event: Event) => void) | null>(null)

  const bookQuery = useQuery({
    queryKey: libraryQueryKeys.book(bookId ?? ""),
    queryFn: ({ signal }) => fetchBookDetail(bookId ?? "", signal),
    enabled: bookId !== undefined,
  })
  const book = bookQuery.data
  const isDocumentBook = isDocumentFormat(book?.format)
  const documentPreview = useQuery(documentPreviewQuery(book?.status === "ready" && isDocumentBook ? book : undefined))
  const taskId = book?.indexTaskId ?? null
  const taskQuery = useQuery({
    queryKey: libraryQueryKeys.task(taskId ?? ""),
    queryFn: ({ signal }) => fetchBackgroundTask(taskId ?? "", signal),
    enabled: taskId !== null,
    retry: false,
    refetchInterval: (query) => {
      const task = query.state.data
      return task !== undefined && indexTaskStatus(task).active
        ? 2500
        : false
    },
  })

  useLoginOnAuthError(bookQuery.error ?? taskQuery.error ?? documentPreview.error)

  const task = taskQuery.data ?? null
  const indexStatus = task === null ? null : indexTaskStatus(task)
  const refetchBook = bookQuery.refetch
  const taskState = task?.state ?? null
  const taskRevision = task?.revision ?? null

  useEffect(() => {
    if (
      taskState === "succeeded" ||
      taskState === "failed" ||
      taskState === "cancelled"
    ) {
      void refetchBook()
    }
  }, [refetchBook, taskRevision, taskState])

  const taskUnavailable =
    taskQuery.error instanceof ApiError && taskQuery.error.status === 404
  const taskError = task?.error ?? null
  const reportIndex = (message: string, error = false) => {
    if (book !== undefined) feedback.report(book, { action: "index", message, error })
  }

  const cancelTask = async () => {
    if (task === null) {
      return
    }
    setActionBusy(true)
    try {
      // 任务阶段切换会更新 revision；操作前重新读取，避免用过时版本取消。
      const latest = await taskQuery.refetch()
      if (latest.error !== null) {
        reportIndex(describeApiError(latest.error), true)
        return
      }
      const latestTask = latest.data
      if (latestTask === undefined) {
        reportIndex("整理任务不存在，暂时无法取消。", true)
        return
      }
      const latestStatus = indexTaskStatus(latestTask)
      if (!latestStatus.active) {
        reportIndex("整理任务已经结束，无需取消。")
        void bookQuery.refetch()
        return
      }
      if (latestStatus.cancelling) return
      const cancelled = await cancelBackgroundTask(latestTask)
      queryClient.setQueryData(libraryQueryKeys.task(latestTask.taskId), cancelled)
      await Promise.all([
        bookQuery.refetch(),
        queryClient.invalidateQueries({
          queryKey: libraryQueryKeys.task(latestTask.taskId),
        }),
        queryClient.invalidateQueries({
          queryKey: libraryQueryKeys.booksRoot,
        }),
      ])
    } catch (error) {
      reportIndex(describeApiError(error), true)
      void bookQuery.refetch()
      void taskQuery.refetch()
    } finally {
      setActionBusy(false)
    }
  }

  const retryTask = async () => {
    if (task === null) {
      return
    }
    setActionBusy(true)
    reportIndex("正在重新提交整理任务…")
    try {
      const latest = await taskQuery.refetch()
      if (latest.error !== null) {
        reportIndex(describeApiError(latest.error), true)
        return
      }
      const latestTask = latest.data
      if (latestTask === undefined) {
        reportIndex("整理任务不存在，暂时无法重试。", true)
        return
      }
      if (
        latestTask.state !== "failed" &&
        latestTask.state !== "cancelled"
      ) {
        reportIndex("整理任务已经结束，无需重试。")
        void bookQuery.refetch()
        return
      }
      await retryBackgroundTask(latestTask)
      reportIndex("已重新提交整理任务。")
      await Promise.all([
        bookQuery.refetch(),
        queryClient.invalidateQueries({
          queryKey: libraryQueryKeys.task(latestTask.taskId),
        }),
        queryClient.invalidateQueries({
          queryKey: libraryQueryKeys.booksRoot,
        }),
      ])
    } catch (error) {
      reportIndex(describeApiError(error), true)
      void bookQuery.refetch()
      void taskQuery.refetch()
    } finally {
      setActionBusy(false)
    }
  }

  const readingEntry = book === undefined ? null : readingEntryFor(book)
  const canCancel = readingEntry?.kind === "indexing" && indexStatus?.active === true &&
    !indexStatus.cancelling && !actionBusy
  const canRetry = readingEntry?.kind === "unavailable" && readingEntry.copy.retryable && task !== null &&
    (task.state === "failed" || task.state === "cancelled") && taskError?.retryable === true && !actionBusy
  const indexAction: BookIndexAction | undefined = canCancel
    ? { label: "取消整理", onSelect: () => void cancelTask() }
    : canRetry ? { label: "重试整理", onSelect: () => void retryTask() } : undefined

  const renderStatus = () => {
    const entry = readingEntry
    if (entry === null) return null
    if (entry.kind === "indexing") {
      return (
        <Card className="iread-book__status">
          <CardHeader>
            <CardTitle aria-live="polite">{indexStatus?.label ?? "正在整理"}</CardTitle>
          </CardHeader>
          <CardContent className="iread-book__status-content">
            <p>{indexStatus?.cancelling ? "原件已保存，任务结束后会更新状态。" : isDocumentBook
              ? "原件已保存，正在准备文档预览。"
              : "文件已保存，正在读取元数据、目录和封面。整理完成前不会显示为可阅读。"}</p>
            {taskId === null ? (
              <p className="iread-book__status-note">
                整理任务尚未创建，暂时无法显示进度。
              </p>
            ) : null}
            {taskQuery.isPending && taskId !== null ? (
              <Skeleton className="iread-book__status-skeleton" />
            ) : null}
            {task !== null ? <TaskProgress task={task} /> : null}
            {taskUnavailable ? (
              <p className="iread-book__status-note">
                整理任务状态暂不可用，请稍后刷新。
              </p>
            ) : null}
            {taskQuery.isError && !taskUnavailable ? (
              <QueryError
                title="无法加载整理进度"
                error={taskQuery.error}
                onRetry={() => {
                  void taskQuery.refetch()
                }}
              />
            ) : null}
            {task !== null &&
            task.state === "failed" &&
            task.error !== null ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {describeError({
                    code: task.error.code,
                    message: task.error.message,
                  })}
                </AlertDescription>
              </Alert>
            ) : null}
          </CardContent>
        </Card>
      )
    }

    if (entry.kind === "readable") {
      // 可读图书的入口固定在顶部主按钮，不再重复展示“已整理完成”卡片。
      return null
    }
    if (entry.kind === "previewable") {
      return documentPreview.isError && book ? <DocumentPreviewProblem bookId={book.bookId}
        error={documentPreview.error} refresh={() => void documentPreview.refetch()} /> : null
    }

    const copy = entry.copy
    const cancelled = task?.state === "cancelled"
    const failureText =
      copy.retryable && taskError !== null
        ? describeError({
            code: taskError.code,
            message: taskError.message,
          })
        : cancelled ? "原件已保存。" : copy.description

    return (
      <Card className="iread-book__status">
        <CardHeader>
          <CardTitle>{cancelled ? indexStatus?.label : copy.title}</CardTitle>
        </CardHeader>
        <CardContent className="iread-book__status-content">
          <p>{failureText}</p>
          {isDocumentBook && canRetry ? <Button size={buttonSize} variant="outline" onClick={() => void retryTask()}>重试预览</Button> : null}
          {copy.retryable && !canRetry && taskUnavailable ? (
            <p className="iread-book__status-note">
              整理任务状态暂不可用，暂时无法重试。
            </p>
          ) : null}
        </CardContent>
      </Card>
    )
  }

  if (bookId === undefined) {
    return (
      <div className="iread-page">
        <div className="iread-page__content">
          <PageEmpty
            icon={BookOpen}
            title="没有找到这本书"
            description="链接缺少书籍编号。"
            titleAsHeading
          />
        </div>
      </div>
    )
  }

  if (bookQuery.isPending) {
    return (
      <div className="iread-page iread-book">
        <div className="iread-page__content">
          <DetailSkeleton />
        </div>
      </div>
    )
  }

  if (bookQuery.isError && book === undefined) {
    return (
      <div className="iread-page iread-book">
        <div className="iread-page__content">
          {isNotFound(bookQuery.error) ? (
            <PageEmpty
              icon={BookOpen}
              title="没有找到这本书"
              description="它可能已被移除，或链接不再有效。"
              titleAsHeading
            />
          ) : (
            <QueryError
              title="无法加载书籍详情"
              error={bookQuery.error}
              onRetry={() => {
                void bookQuery.refetch()
              }}
            />
          )}
        </div>
      </div>
    )
  }

  if (book === undefined) {
    return null
  }

  const subtitle = bookSubtitleFor(book)
  const authors = bookAuthorsFor(book).filter((author) => author.trim()).join("、")

  const header = (
    <header className="iread-book__header">
      <h1
        className="iread-book__title"
        data-route-heading
        tabIndex={-1}
      >
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="iread-book__title-text">{book.title}</span>
            </TooltipTrigger>
            <TooltipContent className="iread-book__title-tooltip" sideOffset={6}>
              {book.title}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </h1>
      {subtitle ? <p className="iread-book__subtitle">{subtitle}</p> : null}
      {authors ? <p className="iread-book__authors">{authors}</p> : null}
      <div className="iread-book__badges">
        {(book.metadata?.series || book.series) && <Link className="iread-book__series-link" to={"/library?manage=series&series=" + encodeURIComponent(book.metadata?.series || book.series || "")}>
          {book.metadata?.series || book.series}{book.metadata?.seriesIndex != null && " · " + book.metadata.seriesIndex}
        </Link>}
        {book.personalReview?.rating != null && <span className="iread-book__stars" aria-label={`我的评分 ${book.personalReview.rating} 星`}>
          <span aria-hidden="true">{"★".repeat(book.personalReview.rating)}{"☆".repeat(5 - book.personalReview.rating)}</span>
        </span>}
        <Badge variant="outline">{FORMAT_LABELS[book.format]}</Badge>
        {indexStatus?.cancelling || taskState === "cancelled" ? null : <Badge variant={BOOK_STATUS_VARIANTS[book.status]}>
          {BOOK_STATUS_LABELS[book.status]}
        </Badge>}
        {book.favorite ? <Badge variant="secondary">已收藏</Badge> : null}
        {book.finished ? <Badge variant="secondary">已读完</Badge> : null}
      </div>
    </header>
  )

  return (
    <div className="iread-page iread-book">
      <AddToShelfDialog bookId={book.bookId} title={book.title} open={shelfOpen} onOpenChange={setShelfOpen}
        restoreFocus={(event) => shelfFocus.current?.(event)}
        onSaved={(message) => feedback.report(book, { action: "shelf", message })} />
      <Tabs className="iread-book__tabs" value={tab} onValueChange={switchTab}>
        <TabsList variant="line" aria-label="图书内容">
          <TabsTrigger value="detail">详情</TabsTrigger>
          <TabsTrigger value="log">阅读日志</TabsTrigger>
          <TabsTrigger value="entries">划线与收藏</TabsTrigger>
        </TabsList>
        <div className="iread-book__layout">
          <div className="iread-book__cover">
            <BookCover book={book} variant="detail" />
            <BookCoverActions book={book} buttonSize={buttonSize}
              documentReady={isDocumentBook && documentPreview.isSuccess}
              onManageOffline={() => {
                if (tab === "detail") requestAnimationFrame(focusOffline)
                else {
                  offlineFocus.current = true
                  switchTab("detail")
                }
              }}
              onManageShelves={(restoreFocus) => { shelfFocus.current = restoreFocus; setShelfOpen(true) }}
              indexAction={indexAction} onFeedback={(result) => feedback.report(book, result)} />
          </div>
          <TabsContent className="iread-book__info" value="detail" forceMount>
            {tab === "detail" && header}

            <div className="iread-book__overview">
              <div className="iread-book__summary">
                <section className="iread-book__section" aria-labelledby="book-details-description">
                  <h2 id="book-details-description">简介</h2>
                  {book.metadata?.description ? <p className="iread-book__prose">{book.metadata.description}</p> : (
                    <p className="iread-book__muted">暂无简介。可在「更多」中手动编辑。</p>
                  )}
                </section>
                <BookReview book={book} onSaved={() => feedback.report(book, { action: "review", message: "已保存个人评价。" })} />
              </div>
              <div className="iread-book__activity">
                <Versions book={book.bookId} />
                <Link state={{from: location.pathname + location.search, scrollY: 0}} to="?tab=assistant">朗读与 AI 助手</Link>
                <BookActivity book={book} />
                {book.status === "ready" ? <ReadingCoverageBar key={book.bookId} bookId={book.bookId} epub={reflowableFormat(book.format)} /> : null}
              </div>
              <BookCollections bookId={book.bookId} />
              {renderStatus()}
            </div>
            <aside className="iread-book__sidebar" aria-label="图书资料">
              <DetailFacts book={book} />
              <BookFilePanel book={book} />
            </aside>
          </TabsContent>
          <TabsContent className="iread-book__sections" value="log">
            {header}
            <BookReadingLogPanel book={book} />
          </TabsContent>
          <TabsContent className="iread-book__sections" value="entries">
            {header}
            <BookReadingEntries bookId={book.bookId} bookTitle={book.title} canRead={readingEntry?.kind === "readable"} />
          </TabsContent>
        </div>
        {tab === "detail" && <BookRelatedPanel bookId={book.bookId} />}
      </Tabs>
      <BookActionNotices notices={feedback.notices} dismiss={feedback.dismiss} updateError={bookQuery.isRefetchError ? {
        title: "刷新书籍详情失败",
        error: bookQuery.error,
        updatedAt: bookQuery.errorUpdatedAt,
        retrying: bookQuery.isFetching,
        retry: () => void bookQuery.refetch(),
      } : undefined} />
    </div>
  )
}
