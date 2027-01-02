import { useEffect, useState, useRef } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { ToolLink as Link } from "./tool-link"
import { useParams } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { apiGet, apiPost } from "@/lib/api"
import { reflowableFormat } from "@/features/library/formats"
import { useHub } from "./use-hub"

interface Hit {
  bookId: string
  title: string
  format: string
  fileVersion: string
  indexVersion: number
  kind: string
  number: number
  excerpt: string
}
const path = "/api/v1/assistant"
const modes = {
  ask: "资料问答",
  review: "已读回顾",
  summary: "章节摘要",
  explain: "术语解释",
  notes: "整理书摘",
  tags: "推荐标签",
  bilingual: "双语对照",
}
function reference(h: Hit) {
  if (h.kind === "annotation") return "/read/" + h.bookId + "?annotation=" + h.number
  const url =
    h.format === "pdf" || reflowableFormat(h.format) ? "/read/" + h.bookId : "/books/" + h.bookId + "/preview"
  return (
    url +
    "?" +
    new URLSearchParams({
      source: h.kind,
      at: String(h.number),
      version: h.fileVersion,
      index: String(h.indexVersion),
    })
  )
}
export function ReaderAssistant({ number }: { number: number }) {
  const { id } = useParams()
  return id ? (
    <details className="iread-hub">
      <summary>朗读与 AI 助手</summary>
      <Assistant initial={id} number={number} />
    </details>
  ) : null
}
export function Assistant({ initial = "", number = 0 }: { initial?: string; number?: number }) {
  const [book, select] = useState(initial)
  const [mode, choose] = useState("ask")
  const { data } = useHub()
  const config = useQuery({ queryKey: ["assistant-status"], queryFn: () => apiGet<boolean>(path) })
  const ask = useMutation({
    mutationFn: (input: object) => apiPost<{ answer: string; references: Hit[] }>(path, input),
  })
  return (
    <section className="iread-hub">
      <p>
        基于本地全文索引。<Link to="/library?scope=text">管理索引</Link>
      </p>
      {!initial && (
        <label>
          选择资料
          <select
            value={book}
            onChange={(e) => {
              select(e.target.value)
              ask.reset()
            }}
          >
            <option value="">跨书问答</option>
            {data?.books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title} · {b.format}
              </option>
            ))}
          </select>
        </label>
      )}
      {book && <Speech key={book} book={book} current={number} />}
      <h2>AI 阅读助手</h2>
      {config.isError ? (
        <Button onClick={() => void config.refetch()}>重试读取配置</Button>
      ) : config.data ? (
        <>
          <p>
            提交后将向配置的模型发送问题及匹配片段。私密书籍已排除。回顾仅使用进度之前有阅读记录的章节或页面，模型仍可能出错。
          </p>
          <form
            key={book}
            onSubmit={(e) => {
              e.preventDefault()
              const values = new FormData(e.currentTarget)
              ask.mutate({
                mode: book ? mode : "ask",
                book,
                keyword: String(values.get("keyword") ?? ""),
                question: String(values.get("question") ?? ""),
                number: Number(values.get("number") ?? 0),
              })
            }}
          >
            {book && (
              <label>
                任务
                <select
                  value={mode}
                  onChange={(e) => {
                    choose(e.target.value)
                    ask.reset()
                  }}
                >
                  {Object.entries(modes).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {book && mode !== "review" && mode !== "notes" && (
              <label>
                章、页或行号
                <input type="number" min="1" name="number" defaultValue={number || ""} />
              </label>
            )}
            {(!book || mode === "ask") && (
              <label>
                检索词
                <input name="keyword" required={!book} />
              </label>
            )}
            {(!book || mode !== "review") && (
              <label>
                问题或要求
                <textarea name="question" required={!book || mode === "ask"} />
              </label>
            )}
            <Button disabled={ask.isPending}>{ask.isPending ? "生成中…" : "发送给模型"}</Button>
          </form>
        </>
      ) : (
        <p>未启用。管理员可设置模型地址、名称和凭据。</p>
      )}
      {ask.error && <p role="alert">{ask.error.message}</p>}
      {ask.data && (
        <article>
          <p className="iread-answer">{ask.data.answer}</p>
          <h2>引用资料</h2>
          {ask.data.references.map((h, i) => (
            <p key={i}>
              <Link to={reference(h)}>
                [{i + 1}] {h.title} · {h.number}
              </Link>{" "}
              {h.excerpt.slice(0, 80)}
            </p>
          ))}
        </article>
      )}
    </section>
  )
}
function Speech({ book, current }: { book: string; current: number }) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [voice, pick] = useState("")
  const [speed, rate] = useState(1)
  const key = "iread.local-voice." + book
  const [number, move] = useState(() => {
    try {
      return current || Number(localStorage.getItem(key)) || 1
    } catch {
      return current || 1
    }
  })
  const [link, setLink] = useState("")
  const [volume, gain] = useState(1)
  const [minutes, sleep] = useState(0)
  const timer = useRef<number | undefined>(undefined)
  const [message, show] = useState("")
  const [line, highlight] = useState("")
  const generation = useRef(0)
  useEffect(() => {
    if (!("speechSynthesis" in window)) return
    const refresh = () => setVoices(speechSynthesis.getVoices().filter((v) => v.localService))
    refresh()
    speechSynthesis.addEventListener("voiceschanged", refresh)
    const invalidate = () => {
      generation.current++
    }
    return () => {
      clearTimeout(timer.current)
      invalidate()
      speechSynthesis.removeEventListener("voiceschanged", refresh)
      speechSynthesis.cancel()
    }
  }, [])
  function stop() {
    clearTimeout(timer.current)
    generation.current++
    window.speechSynthesis?.cancel()
    highlight("")
    show("")
  }
  async function read(n: number, token: number, follow = false) {
    show("读取中…")
    try {
      const hit = await apiPost<Hit | null>(path, { book, mode: "speech", number: n, continue: follow })
      if (generation.current !== token) return
      if (!hit) {
        stop()
        show("朗读结束")
        return
      }
      try {
        localStorage.setItem(key, String(hit.number))
      } catch {
        /* 允许无存储朗读 */
      }
      setLink(reference(hit))
      move(hit.number)
      show("正在朗读 · " + hit.number)
      const lines = hit.excerpt.match(/[^。！？\n]{1,160}[。！？\n]?/gu) ?? []
      let i = 0
      function next() {
        if (generation.current !== token) return
        if (i >= lines.length) {
          void read(hit!.number + 1, token, true)
          return
        }
        const selected = voices.find((v) => v.voiceURI === voice) ?? voices[0]
        if (!selected?.localService) {
          show("本机语音不可用")
          return
        }
        const text = lines[i++]
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.voice = selected
        utterance.rate = speed
        utterance.volume = volume
        utterance.onend = next
        utterance.onerror = () => {
          if (generation.current === token) show("朗读失败，请重新选择语音")
        }
        highlight(text)
        speechSynthesis.speak(utterance)
      }
      next()
    } catch (e) {
      if (generation.current === token) {
        highlight("")
        show(e instanceof Error ? e.message : "无法朗读")
      }
    }
  }
  return (
    <>
      <h2>本机朗读</h2>
      {!voices.length ? (
        <p>尚未检测到设备本地语音，请安装本地语音包或更换浏览器。</p>
      ) : (
        <>
          <div className="iread-hub-row">
            <label>
              音色
              <select value={voice} onChange={(e) => pick(e.target.value)}>
                {voices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              语速
              <select value={speed} onChange={(e) => rate(Number(e.target.value))}>
                {[0.75, 1, 1.25, 1.5, 2].map((v) => (
                  <option key={v} value={v}>
                    {v}×
                  </option>
                ))}
              </select>
            </label>
            <label>
              起始章、页或行
              <input type="number" min={1} value={number} onChange={(e) => move(Number(e.target.value))} />
            </label>
            <label>
              音量
              <input
                type="range"
                min={0}
                max={1}
                step={0.1}
                value={volume}
                onChange={(e) => gain(Number(e.target.value))}
              />
            </label>
            <label>
              朗读定时
              <select value={minutes} onChange={(e) => sleep(Number(e.target.value))}>
                {[0, 15, 30, 60].map((v) => (
                  <option key={v} value={v}>
                    {v ? v + " 分钟" : "不限"}
                  </option>
                ))}
              </select>
            </label>
            <Button
              onClick={() => {
                stop()
                if (minutes) timer.current = window.setTimeout(stop, minutes * 60000)
                void read(number, generation.current)
              }}
            >
              开始朗读
            </Button>
            {link && (
              <Link to={link} onClick={stop}>
                前往朗读位置
              </Link>
            )}
            <Button
              variant="ghost"
              onClick={() => (speechSynthesis.paused ? speechSynthesis.resume() : speechSynthesis.pause())}
            >
              暂停或恢复
            </Button>
            <Button variant="ghost" onClick={stop}>
              停止
            </Button>
          </div>
          <span role="status">{message}</span>
          {line && <mark>{line}</mark>}
        </>
      )}
    </>
  )
}
