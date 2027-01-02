import { path, useHub } from "./use-hub"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ToolLink as Link } from "./tool-link"
import { Button } from "@/components/ui/button"
import { apiPost } from "@/lib/api"

function useEdit() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (change: object) => apiPost(path, change),
    onSuccess: () => client.invalidateQueries({ queryKey: ["hub"] }),
  })
}
function Feedback({ edit }: { edit: ReturnType<typeof useEdit> }) {
  return (
    <span role="status">
      {edit.isPending ? "保存中…" : (edit.error?.message ?? (edit.isSuccess ? "已保存" : ""))}
    </span>
  )
}
export function Daily({ compact = false, reviewOnly = false }: { compact?: boolean; reviewOnly?: boolean }) {
  const { data, error, refetch } = useHub(!compact && !reviewOnly)
  const edit = useEdit()
  const [undo, setUndo] = useState<number>()
  const [book, select] = useState("")
  const plan = data?.plans.find((p) => p.book === book)
  if (!compact && error) return <p role="alert">{error.message}<Button onClick={() => void refetch()}>重试</Button></p>
  if (!data || (compact && !data.plans.length && !data.reviews.length && !undo)) return null
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date())
  return (
    <section className="iread-hub iread-daily">
      {!reviewOnly && (!compact || data.plans.length > 0) && (
        <>
          <h2>阅读计划</h2>
          {!compact && (
            <form
              key={JSON.stringify([book, plan?.minutes, plan?.end])}
              onSubmit={(ev) => {
                ev.preventDefault()
                const values = new FormData(ev.currentTarget)
                edit.mutate({
                  kind: "plan",
                  book,
                  minutes: Number(values.get("minutes")),
                  end: values.get("end"),
                })
              }}
            >
              <label>
                图书
                <select value={book} onChange={(e) => select(e.target.value)}>
                  <option value="">全部图书</option>
                  {data.books.map((b) => (
                    <option value={b.id} key={b.id}>
                      {b.title} · {b.format}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                每日分钟
                <input
                  type="number"
                  name="minutes"
                  required
                  min={1}
                  max={1440}
                  defaultValue={plan?.minutes ?? 20}
                />
              </label>
              <label>
                截止日期（可选）
                <input type="date" name="end" defaultValue={plan?.end} />
              </label>
              <Button disabled={edit.isPending}>{plan ? "更新计划" : "制定计划"}</Button>
            </form>
          )}
          {data.plans.map((p) => (
            <div key={p.book} className="iread-hub-row">
              <Link to={p.book ? "/books/" + p.book : "/library"}>{p.title}</Link>
              <progress aria-label={p.title + "进度"} max={p.minutes * 60} value={p.seconds} />
              <span>
                {Math.floor(p.seconds / 60)} / {p.minutes} 分钟{" "}
                {p.end && p.end < day
                  ? "已结束"
                  : p.seconds >= p.minutes * 60
                    ? "今日达成"
                    : p.end && "至 " + p.end}
              </span>
              {!compact && (
                <>
                  <Button variant="ghost" onClick={() => select(p.book)}>
                    编辑
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={edit.isPending}
                    onClick={() => edit.mutate({ kind: "plan", book: p.book, minutes: 0 })}
                  >
                    取消计划
                  </Button>
                </>
              )}
            </div>
          ))}
        </>
      )}
      {(!compact || data.reviews.length > 0) && <h2>每日书摘</h2>}
      {!compact && !data.reviews.length && <p>今天的回顾已结束。在阅读器中划线后可在这里回顾非私密书籍。</p>}
      {data.reviews.slice(0, compact ? 1 : 5).map((r) => (
        <article key={r.id}>
          <blockquote>{r.quote}</blockquote>
          {r.note && <p>{r.note}</p>}
          <div className="iread-hub-row">
            <Link to={"/read/" + r.book + "?annotation=" + r.id}>《{r.title}》 · 回到原文</Link>
            {[1, 7].map((days) => (
              <Button
                key={days}
                size="sm"
                variant="ghost"
                disabled={edit.isPending}
                onClick={() =>
                  edit.mutate({ kind: "review", annotation: r.id, days }, { onSuccess: () => setUndo(r.id) })
                }
              >
                {days === 7 ? "记住了 · 下周" : "明天回顾"}
              </Button>
            ))}
          </div>
        </article>
      ))}
      {undo && (
        <Button
          variant="outline"
          onClick={() =>
            edit.mutate(
              { kind: "review", annotation: undo, days: 0 },
              { onSuccess: () => setUndo(undefined) },
            )
          }
        >
          撤销回顾
        </Button>
      )}
      {compact && <Link to="/?tab=daily">管理计划和回顾</Link>}
      <Feedback edit={edit} />
    </section>
  )
}
export function Versions({ book }: { book: string }) {
  const { data, isError, refetch } = useHub()
  const edit = useEdit()
  const current = data?.books.find((b) => b.id === book)
  if (isError)
    return (
      <Button variant="outline" onClick={() => void refetch()}>
        重新读取作品版本
      </Button>
    )
  if (!current || !data) return null
  const versions = data.books.filter((b) => b.work && b.work === current.work)
  return (
    <section className="iread-hub">
      <h2>作品版本</h2>
      {versions.map((b) => (
        <div key={b.id} className="iread-hub-row">
          <Link to={"/books/" + b.id}>
            {b.title} · {b.format} {b.preferred ? "（首选）" : ""}
          </Link>
          {!b.preferred && (
            <Button
              variant="ghost"
              onClick={() => edit.mutate({ kind: "edition", book: b.id, work: b.work, preferred: true })}
            >
              设为首选
            </Button>
          )}
          <Button variant="ghost" onClick={() => edit.mutate({ kind: "edition", book: b.id })}>
            拆分
          </Button>
        </div>
      ))}
      <details>
        <summary>关联其他版本</summary>
        <p>将不同版本关联到同一作品名，原件、进度和书摘独立保留。</p>
        <form
          key={current.work}
          onSubmit={(e) => {
            e.preventDefault()
            const values = new FormData(e.currentTarget)
            edit.mutate({ kind: "edition", anchor: book, book: values.get("book"), work: values.get("work") })
          }}
        >
          <label>
            版本
            <select name="book" defaultValue={book}>
              {data.books
                .filter((b) => !b.work || b.work === current.work)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} · {b.format} {b.work && " / " + b.work}
                  </option>
                ))}
            </select>
          </label>
          <label>
            作品名
            <input
              required
              maxLength={200}
              list="works"
              name="work"
              readOnly={!!current.work}
              defaultValue={current.work || current.title}
            />
          </label>
          <datalist id="works">
            {Array.from(new Set(data.books.map((b) => b.work).filter(Boolean))).map((w) => (
              <option value={w} key={w} />
            ))}
          </datalist>
          <Button disabled={edit.isPending}>关联版本</Button>
        </form>
      </details>
      <Feedback edit={edit} />
    </section>
  )
}
