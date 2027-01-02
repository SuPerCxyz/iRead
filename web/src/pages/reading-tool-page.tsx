import { Assistant } from "@/features/hub/assistant"
import { AudioLibrary } from "@/features/hub/audio"
import { Publications } from "@/features/hub/publications"
import { useParams, useSearchParams } from "react-router-dom"
import { useHub } from "@/features/hub/use-hub"
import { Daily } from "@/features/hub/daily"
import { Button } from "@/components/ui/button"
import { ToolLink as Link } from "@/features/hub/tool-link"
import type { ReadingTool } from "@/features/hub/routes"

function Works() {
  const hub = useHub()
  const groups = new Map<string, NonNullable<typeof hub.data>["books"]>()
  for (const b of hub.data?.books ?? []) {
    const key = b.work ? "work:" + b.work : b.id
    const values = groups.get(key) ?? []
    values.push(b)
    groups.set(key, values)
  }
  return (
    <>
      {hub.isError && (
        <p role="alert">
          {hub.error.message}
          <Button onClick={() => void hub.refetch()}>重试</Button>
        </p>
      )}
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
      {hub.data && !groups.size && <p>书库暂无图书，上传图书后可关联版本。</p>}
    </>
  )
}

export default function ReadingToolPage({ tool }: { tool: { id: ReadingTool; title: string } }) {
  const [params] = useSearchParams()
  const { id } = useParams()
  return (
    <div className="iread-page">
      <section className="iread-page__content iread-hub">
        <h1 data-route-heading tabIndex={-1}>
          {tool.title}
        </h1>
        {tool.id === "content" && <Publications key={params.toString()} />}
        {tool.id === "audio" && <AudioLibrary />}
        {tool.id === "assistant" && (
          <>
            {id && <Link to="/library?tab=assistant">跨书问答与选书</Link>}
            <Assistant key={id} initial={id} />
          </>
        )}
        {(tool.id === "daily" || tool.id === "review") && <Daily reviewOnly={tool.id === "review"} />}
        {tool.id === "works" && <Works />}
      </section>
    </div>
  )
}
