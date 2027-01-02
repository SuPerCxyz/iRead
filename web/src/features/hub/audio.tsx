import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { ToolLink as Link } from "./tool-link"
import { Button } from "@/components/ui/button"
import { apiGet, apiPost } from "@/lib/api"

interface Track {
  id: number
  album: string
  title: string
  seconds: number
  touched: number
  archived: boolean
}
const path = "/api/v1/audio"
function useTracks() {
  return useQuery({ queryKey: ["audio"], queryFn: () => apiGet<Track[]>(path), gcTime: 0 })
}
function play(track: Track) {
  window.dispatchEvent(new CustomEvent("iread-play", { detail: track }))
}
export function AudioLibrary() {
  const tracks = useTracks()
  const client = useQueryClient()
  const [status, report] = useState("")
  const edit = useMutation({
    mutationFn: async ({
      action,
      track,
      files,
      album,
    }: {
      action: string
      track?: Track
      files?: File[]
      album?: string
    }) => {
      if (!files) return apiPost(path, { track, action })
      for (const file of files) {
        report("正在上传 " + file.name)
        const body = new FormData()
        body.append("track", file)
        await apiPost(path + "?album=" + encodeURIComponent(album ?? ""), body)
      }
    },
    onSettled: async () => {
      report("")
      await client.invalidateQueries({ queryKey: ["audio"] })
    },
  })
  return (
    <>
      <h2>有声书</h2>
      <p>
        同名专辑按导入顺序连播。支持 MP3、M4A、M4B、OGG、WAV，单文件上限 512 MiB，实际播放能力取决于设备。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          edit.mutate({
            action: "upload",
            album: String(f.get("album")),
            files: (f.getAll("files") as File[]).sort((a, b) =>
              a.name.localeCompare(b.name, undefined, { numeric: true }),
            ),
          })
        }}
      >
        <label>
          专辑名
          <input name="album" required maxLength={150} />
        </label>
        <label>
          章节文件
          <input type="file" name="files" accept="audio/*,.m4b" multiple required />
        </label>
        <Button disabled={edit.isPending}>导入音频</Button>
      </form>
      <span role="status">
        {status || edit.error?.message || tracks.error?.message || (edit.isSuccess ? "已保存" : "")}
      </span>
      {tracks.data?.map((t) => (
        <article key={t.id}>
          <div className="iread-hub-row">
            <strong>{t.album}</strong>
            {t.title}
            {!t.archived && (
              <Button onClick={() => play(t)}>
                {t.seconds ? "续听 " + Math.floor(t.seconds / 60) + " 分钟" : "播放"}
              </Button>
            )}
            <Button
              variant="ghost"
              disabled={edit.isPending}
              onClick={() => edit.mutate({ action: "archive", track: { ...t, archived: !t.archived } })}
            >
              {t.archived ? "恢复" : "归档"}
            </Button>
          </div>
          <details>
            <summary>修改专辑和章节</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                edit.mutate({
                  action: "rename",
                  track: { ...t, title: String(f.get("title")), album: String(f.get("album")) },
                })
              }}
            >
              <label>
                专辑
                <input name="album" defaultValue={t.album} required />
              </label>
              <label>
                章节
                <input name="title" defaultValue={t.title} required />
              </label>
              <Button>保存</Button>
            </form>
          </details>
        </article>
      ))}
    </>
  )
}
export function MiniPlayer() {
  const [track, set] = useState<Track>()
  const [speed, rate] = useState(1)
  const [sleep, until] = useState(0)
  const audio = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    if (!sleep || !track) return
    const timer = setTimeout(
      () => {
        audio.current?.pause()
        until(0)
      },
      Math.max(0, sleep - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [sleep, track])
  useEffect(() => {
    const start = (e: Event) => set((e as CustomEvent<Track>).detail)
    window.addEventListener("iread-play", start)
    return () => window.removeEventListener("iread-play", start)
  }, [])
  return track ? (
    <Player
      key={track.id}
      track={track}
      close={() => {
        until(0)
        set(undefined)
      }}
      speed={speed}
      rate={rate}
      sleep={sleep}
      until={until}
      audio={audio}
    />
  ) : null
}
function Player({
  track,
  close,
  sleep,
  until,
  speed,
  rate,
  audio,
}: {
  track: Track
  close: () => void
  sleep: number
  until: (n: number) => void
  speed: number
  rate: (n: number) => void
  audio: React.RefObject<HTMLAudioElement | null>
}) {
  const saved = useRef(-1)
  const [problem, report] = useState("")
  const client = useQueryClient()
  const { data } = useTracks()
  const list = data?.filter((t) => t.album === track.album && !t.archived) ?? []
  const index = list.findIndex((t) => t.id === track.id)
  useEffect(() => {
    if (data && data.some((t) => t.id === track.id && t.archived)) close()
  }, [data, close, track.id])
  useEffect(() => {
    const node = audio.current
    if (!node) return
    let queue = Promise.resolve()
    const save = () => {
      if (!node.readyState) return
      const seconds = node.ended ? 0 : node.currentTime
      if (saved.current === seconds) return
      saved.current = seconds
      queue = queue.then(async () => {
        try {
          await apiPost(path, { action: "seek", track: { id: track.id, seconds } })
          client.setQueryData<Track[]>(["audio"], (values) =>
            values?.map((t) => (t.id === track.id ? { ...t, seconds } : t)),
          )
        } catch {
          report("进度未保存")
          saved.current = -1
        }
      })
    }
    const timer = setInterval(save, 10000)
    node.addEventListener("pause", save)
    window.addEventListener("pagehide", save)
    return () => {
      clearInterval(timer)
      node.removeEventListener("pause", save)
      window.removeEventListener("pagehide", save)
      save()
      node.pause()
    }
  }, [track.id, client, audio])
  return (
    <aside className="iread-hub-row iread-mini" aria-label="有声书播放器">
      <Link to="/library?tab=audio">{track.title}</Link>
      <audio
        ref={audio}
        src={path + "/" + track.id}
        controls
        autoPlay
        onLoadedMetadata={(e) => {
          e.currentTarget.currentTime = track.seconds
          e.currentTarget.playbackRate = speed
        }}
        onError={() => report("此音频暂时无法播放")}
        onEnded={() => {
          if (index >= 0 && list[index + 1]) play(list[index + 1])
        }}
      />
      <Button size="sm" variant="ghost" disabled={index <= 0} onClick={() => play(list[index - 1])}>
        上章
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={index < 0 || !list[index + 1]}
        onClick={() => play(list[index + 1])}
      >
        下章
      </Button>
      <select
        aria-label="播放倍速"
        onChange={(e) => {
          rate(Number(e.target.value))
          if (audio.current) audio.current.playbackRate = Number(e.target.value)
        }}
        value={speed}
      >
        {[0.75, 1, 1.25, 1.5, 2].map((n) => (
          <option key={n} value={n}>
            {n}×
          </option>
        ))}
      </select>
      <select
        aria-label="定时关闭"
        value={sleep ? "active" : "0"}
        onChange={(e) => until(Number(e.target.value) ? Date.now() + Number(e.target.value) * 60000 : 0)}
      >
        {sleep > 0 && <option value="active">至 {new Date(sleep).toLocaleTimeString()}</option>}
        {[0, 15, 30, 60].map((n) => (
          <option key={n} value={n}>
            {n ? n + " 分钟" : "定时"}
          </option>
        ))}
      </select>
      <Button size="sm" variant="ghost" onClick={close}>
        关闭
      </Button>
      {problem}
    </aside>
  )
}
