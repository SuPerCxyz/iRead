import { useState } from "react"
import { Link, useLocation, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { BookOpen } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useDraftProtection } from "@/features/settings/use-draft-protection"
import { Switch } from "@/components/ui/switch"
import { key, message, remove, shelfKey, urlOf, useNovel } from "./api"
import { active, linkOf, names, type Novel } from "./model"
import { Sources } from "./sources"
import { usePreferences } from "./preferences"
import { readPending } from "./progress"

export default function NovelDetail() {
  const { id = "" } = useParams()
  const query = useNovel(id)
  return <main className="iread-page iread-novels"><div className="iread-page__content">
    <Link to="/novels">返回网络小说</Link>
    {query.isLoading && <p role="status">正在读取小说…</p>}
    {query.isError && <p role="alert">{message(query.error)} <Button onClick={() => void query.refetch()}>重试</Button></p>}
    {query.data && <Detail novel={query.data} />}
  </div></main>
}

function Detail({ novel }: { novel: Novel }) {
  const source = active(novel)
  const { state } = useLocation()
  const prefs = usePreferences(novel)
  const navigate = useNavigate()
  const client = useQueryClient()
  const [notice, setNotice] = useState("")
  const [pasting, setPasting] = useState(false)
  useDraftProtection(pasting)
  const action = useMutation({
    mutationFn: async (purge: boolean) => {
      await remove(urlOf(novel.id) + (purge ? "/cache" : ""))
      if (purge) {
        client.removeQueries({ queryKey: [...key(novel.id), "text"] })
        await client.invalidateQueries({ queryKey: [...key(novel.id), "toc"] })
        setNotice("已清除可重新获取的章节。手动保存的正文、标注和进度仍会保留。")
      } else {
        client.removeQueries({ queryKey: key(novel.id) })
        void client.invalidateQueries({ queryKey: shelfKey })
        navigate("/novels", { replace: true })
      }
    },
  })
  const pending = readPending(novel.id)
  return <>
    <section className="iread-novel-box">
      <h1>{novel.title}</h1>
      <p>{novel.author || "作者未知"} · {source && names[source.site]} · {source?.count ?? 0} 章</p>
      {novel.summary && <p className="iread-novel-summary">{novel.summary}</p>}
      <div className="iread-novel-row">
        <Button asChild><Link to={linkOf(novel.id)}><BookOpen />{novel.progress.chapterId ? "继续阅读" : "开始阅读"}</Link></Button>
        {pending && <span role="status">有待同步的阅读位置，请打开阅读器处理。</span>}
      </div>
    </section>
    <div className="iread-novel-layout">
      <Sources dirty={setPasting} key={state?.sourceUrl ?? novel.id} novel={novel} progress={novel.progress} busy={action.isPending}
        open={target => navigate(linkOf(novel.id, target.sourceId, target.chapterId),
          { state: { automatic: target.automatic, revision: novel.progress.revision } })} />
    </div>
    <section className="iread-novel-box">
      <h2>追更与存储</h2>
      <label className="iread-novel-row">自动追更
        <Switch checked={prefs.query.data?.value.autoUpdate === true} disabled={!prefs.query.data || prefs.save.isPending}
          onCheckedChange={autoUpdate => {
            const prefsValue = prefs.query.data
            if (prefsValue) prefs.save.mutate({ ...prefsValue, value: { ...prefsValue.value, autoUpdate } })
          }} />
      </label>
      <p>打开本书详情或阅读器时，每 30 分钟检查当前在线书源。手动书源需补录。</p>
      {prefs.update && <p role="status">{prefs.update}</p>}
      {(prefs.save.isError || prefs.query.isError) && <p role="alert">{message(prefs.save.error ?? prefs.query.error)}
        <Button variant="outline" onClick={() => { prefs.save.reset(); void prefs.query.refetch() }}>重新载入</Button></p>}
      <div className="iread-novel-row">
        <Button variant="outline" disabled={action.isPending} onClick={() => {
          if (confirm("清除本书可重新获取的联网正文？保留手动保存的内容、进度和标注。")) action.mutate(true)
        }}>清除缓存</Button>
        <Button variant="outline" disabled={pasting || !!pending || action.isPending} onClick={() => {
          if (confirm("永久删除本书所有来源、章节、进度和标注？此操作无法撤销。")) action.mutate(false)
        }}>删除小说</Button>
      </div>
      {action.isError && <p role="alert">{message(action.error)}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  </>
}
