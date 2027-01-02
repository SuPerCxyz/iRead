import { Assistant } from "@/features/hub/assistant"
import { AudioLibrary } from "@/features/hub/audio"
import { Publications } from "@/features/hub/publications"
import { Link, useSearchParams } from "react-router-dom"
import { useHub } from "@/features/hub/use-hub"
import { Daily } from "@/features/hub/daily"
import { Button } from "@/components/ui/button"
const tabs = {
  daily: "计划与回顾",
  content: "剪藏与追更",
  audio: "有声书",
  works: "作品版本",
  assistant: "朗读与 AI",
}
export default function DiscoverPage() {
  const [params] = useSearchParams()
  const tab = params.get("tab") || (params.has("url") || params.has("text") ? "content" : "daily")
  const hub = useHub()
  const groups = new Map<string, NonNullable<typeof hub.data>["books"]>()
  for (const b of hub.data?.books ?? []) {
    const key = b.work ? "work:" + b.work : b.id
    const values = groups.get(key) ?? []
    values.push(b)
    groups.set(key, values)
  }
  return (
    <div className="iread-page">
      <section className="iread-page__content iread-hub">
        <h1 data-route-heading tabIndex={-1}>
          发现
        </h1>
        <nav aria-label="发现分类" className="iread-hub-row">
          {Object.entries(tabs).map(([id, name]) => (
            <Button key={id} asChild variant={tab === id ? "default" : "ghost"}>
              <Link to={"?tab=" + id}>{name}</Link>
            </Button>
          ))}
        </nav>
        {hub.isError && (
          <p role="alert">
            {hub.error.message}
            <Button onClick={() => void hub.refetch()}>重试</Button>
          </p>
        )}
        {tab === "content" && <Publications key={params.get("id")} />}
        {tab === "audio" && <AudioLibrary />}
        {tab === "assistant" && <Assistant initial={params.get("book") ?? ""} />}
        {tab === "daily" && <Daily />}
        {tab === "works" && (
          <>
            <p>在图书详情关联不同格式或版本。点击书名查看详情。</p>
            {Array.from(groups, ([key, books]) => (
              <div className="iread-hub-row" key={key}>
                <Link to={"/books/" + books[0].id}>
                  {books[0].work || books[0].title} · {books.length} 个版本
                </Link>
                {books.map((b) => (
                  <Link key={b.id} to={"/books/" + b.id}>
                    {b.format} {b.preferred ? "首选" : ""}
                  </Link>
                ))}
              </div>
            ))}
          </>
        )}
      </section>
    </div>
  )
}
