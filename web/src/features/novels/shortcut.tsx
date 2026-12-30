import { Link } from "react-router-dom"
import { BookOpenText, ChevronRight } from "lucide-react"
import { useShelf } from "./api"
import { active, names, linkOf } from "./model"

export function NovelShortcut() {
  const shelf = useShelf()
  const recent = shelf.data?.items.filter(n => n.progress.chapterId)
    .sort((a,b) => b.progress.updatedAt.localeCompare(a.progress.updatedAt))[0] ?? shelf.data?.items[0]
  if (!recent) return null
  const source = active(recent)
  return (
    <aside className="iread-novel-shortcut" aria-label="网络小说">
      <BookOpenText aria-hidden="true" />
      <Link to="/novels">网络小说</Link>
      <Link to={linkOf(recent.id)}>{recent.title}</Link>
      {source && <Link to={"/novels/" + recent.id}>{names[source.site]} · {recent.sources.length} 个书源<ChevronRight aria-hidden="true" /></Link>}
    </aside>
  )
}
