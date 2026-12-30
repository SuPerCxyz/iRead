import { useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Check, SlidersHorizontal, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { apiGet } from "@/lib/api"
import { colorOptions, markColors } from "./reading-tools"
import { entryTypes, type EntryFilter } from "./reading-entries"

type Options = EntryFilter & { tag: string }

export function ExcerptFilters({ value, apply }: { value: Options; apply: (draft: Options) => void }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const tags = useQuery({
    queryKey: ["library", "tags"],
    queryFn: ({ signal }) => apiGet<{ items: string[] }>("/api/v1/tags", signal),
    enabled: open,
    retry: false,
  })
  const active = Boolean(value.type || value.color || value.tag)
  return <Drawer open={open} onOpenChange={next => {
    if (next) setDraft(value)
    setOpen(next)
  }}>
    <DrawerTrigger asChild>
      <Button type="button" ref={trigger} variant="outline" data-active={active}><SlidersHorizontal />筛选</Button>
    </DrawerTrigger>
    <DrawerContent className="iread-excerpt-filter"
      onOpenAutoFocus={event => { event.preventDefault(); close.current?.focus({ preventScroll: true }) }}
      onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({ preventScroll: true }) }}>
      <header>
        <DrawerTitle>筛选书摘</DrawerTitle>
        <DrawerDescription className="iread-sr-only">按类型、划线颜色与图书标签筛选，确认后生效。</DrawerDescription>
        <Button ref={close} variant="ghost" size="icon" aria-label="关闭筛选" onClick={() => setOpen(false)}><X /></Button>
      </header>
      <div className="iread-excerpt-filter__body">
        <fieldset>
          <legend>类型</legend>
          <div>
            {Object.entries({ "": "全部", ...entryTypes }).map(([type, name]) =>
              <Button key={type} variant="outline" aria-pressed={draft.type === type}
                onClick={() => setDraft({ ...draft, type })}>{name}</Button>)}
          </div>
        </fieldset>
        <fieldset>
          <legend>颜色</legend>
          <div className="iread-mark-palette">
            <Button variant="outline" aria-label="全部颜色" aria-pressed={!draft.color}
              onClick={() => setDraft({ ...draft, color: "" })}>全部</Button>
            {colorOptions.map(color => <Button key={color} variant="outline" data-color={color}
              aria-label={markColors[color]} title={markColors[color]} aria-pressed={draft.color === color}
              onClick={() => setDraft({ ...draft, color })}>
              <span>{draft.color === color && <Check />}</span>
            </Button>)}
          </div>
        </fieldset>
        <label>图书标签
          <select value={draft.tag} onChange={event => setDraft({ ...draft, tag: event.target.value })}>
            <option value="">全部标签</option>
            {[...new Set([value.tag, ...(tags.data?.items ?? [])])].filter(Boolean).map(name =>
              <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        {tags.isPending && <p role="status">正在加载标签…</p>}
        {tags.isError && <p role="alert">标签加载失败。<Button size="sm" variant="ghost" onClick={() => void tags.refetch()}>重试标签</Button></p>}
      </div>
      <footer>
        <Button variant="outline" onClick={() => setDraft({ type: "", color: "", tag: "" })}>重置筛选</Button>
        <Button onClick={() => { apply(draft); setOpen(false) }}>确定筛选</Button>
      </footer>
    </DrawerContent>
  </Drawer>
}
