import { useState } from "react"
import { Link } from "react-router-dom"
import { BookOpen, ChevronRight, LibraryBig, Settings2 } from "lucide-react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useIsMobile } from "@/hooks/use-mobile"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { apiPut } from "@/lib/api"
import { message, root, shelfKey, useShelf } from "./api"
import { active, linkOf, names, type Site } from "./model"
import { ImportForm } from "./import-form"

export default function NovelShelf() {
  const mobile = useIsMobile()
  const shelf = useShelf()
  const client = useQueryClient()
  const [filter, setFilter] = useState("")
  const toggle = useMutation({
    mutationFn: (site: Site) => apiPut(root + "/sites/" + site.id, { enabled: !site.enabled }),
    onSuccess: () => client.invalidateQueries({ queryKey: shelfKey }),
  })
  const items = shelf.data?.items.filter(book => (book.title + book.author).toLowerCase().includes(filter.trim().toLowerCase()))
  return <main className="iread-page iread-novels">
    <div className="iread-page__content">
      <h1 className={mobile ? "iread-sr-only" : undefined}>网络小说</h1>
      <div className="iread-novel-overview">
        <ImportForm />
        <section className="iread-novel-box iread-novel-provider">
          <p>可用站点</p>
          <strong>{shelf.data?.sites.filter(s => s.enabled).map(s => s.name).join("、") || "尚无可用站点"}</strong>
          <details>
          <summary><Settings2 /> 书源管理 · {shelf.data?.sites.filter(s => s.enabled).length ?? 0} 个启用</summary>
          <div className="iread-novel-sites">
            {shelf.data?.sites.map(s => <label key={s.id}>{s.name}
              <Switch aria-label={s.name} checked={s.enabled} disabled={toggle.isPending} onCheckedChange={() => toggle.mutate(s)} /></label>)}
          </div>
          <p>停用影响所有使用该来源的小说，书架和已保存的章节仍会保留。</p>
          {toggle.isError && <p role="alert">{message(toggle.error)}</p>}
        </details>
        </section>
      </div>
      <div className="iread-novel-row">
        <h2>我的书架{items && " · " + items.length}</h2>
        {!!shelf.data?.items.length && <input type="search" value={filter} onChange={event => setFilter(event.target.value)}
          aria-label="筛选小说" placeholder="查找小说名或作者" />}
      </div>
      {shelf.isLoading && <p role="status">正在读取书架…</p>}
      {shelf.isError && <p role="alert">{message(shelf.error)} <Button variant="outline" onClick={() => void shelf.refetch()}>重试</Button></p>}
      {items?.length === 0 && (filter ? <p>没有找到匹配的小说。</p> :
        <section className="iread-novel-box"><LibraryBig /><h2>从原站选择一本小说</h2>
          <p>支持{Object.values(names).join("、")}。打开书籍详情后复制链接，也可手动录入你已能阅读的内容。</p>
        </section>)}
      <div className="iread-novel-books">
        {items?.map(book => {
          const source = active(book)
          return <article key={book.id} className="iread-novel-box">
            <div className="iread-novel-row">
              <span>{source && names[source.site]}</span>
              {book.progress.chapterId && <span>已读至章内 {Math.round(book.progress.offset * 100)}%</span>}
            </div>
            <Link to={"/novels/" + book.id}><h3>{book.title}</h3></Link>
            <p>{book.author || "作者未知"}</p>
            {source && <p>目录 · {source.count} 章{source.partial && " · 目录不完整"}</p>}
            {source?.latestTitle && <p>最新 · {source.latestTitle}</p>}
            <div className="iread-novel-row">
              <Button asChild size="sm"><Link to={linkOf(book.id)}><BookOpen />{book.progress.chapterId ? "继续阅读" : "开始阅读"}</Link></Button>
              <Button asChild variant="ghost" size="sm"><Link to={"/novels/" + book.id}>小说详情<ChevronRight /></Link></Button>
            </div>
            <Link to={"/novels/" + book.id + "#sources"}>{book.sources.length > 1
              ? "备选 · " + book.sources.filter(s => s.id !== book.sourceId).map(s => names[s.site]).join("、") : "添加书源"}</Link>
          </article>
        })}
      </div>
    </div>
  </main>
}
