import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Database, Plus } from "lucide-react"
import { useRef, useState } from "react"

import { useReturnNavigation } from "@/app/use-return-navigation"
import { PageEmpty } from "@/components/app/page-empty"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { QueryError } from "@/features/library/components/query-error"
import { describeApiError } from "@/features/library/errors"
import {
  testMetadataSource, deleteMetadataSource, fetchMetadataSources, metadataSourcesQueryKey, saveMetadataSource,
  type MetadataSource, type MetadataSources,
} from "@/features/settings/metadata-sources/api"
import { MetadataSourceDialog } from "@/features/settings/metadata-sources/source-dialog"
import { SettingsNavigation } from "@/features/settings/settings-navigation"

const builtinNames: Record<string, string> = {
  google: "Google Books",
  openlibrary: "Open Library",
  douban: "豆瓣读书",
}

export function MetadataSourcesPage() {
  const { goBack, label } = useReturnNavigation("/settings")
  const [editor, setEditor] = useState<{ source: MetadataSource | null } | null>(null)
  const [deletion, setDeletion] = useState<MetadataSource | null>(null)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)
  const newButton = useRef<HTMLButtonElement>(null)
  const dialogTrigger = useRef<HTMLButtonElement>(null)
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: metadataSourcesQueryKey,
    queryFn: ({ signal }) => fetchMetadataSources(signal),
    networkMode: "always",
    refetchOnMount: "always",
  })

  const [checks, setChecks] = useState<Record<string, { message: string; failed?: boolean }>>({})
  const test = useMutation({
    mutationFn: testMetadataSource,
    networkMode: "always",
    retry: false,
    onSuccess: (data, id) => {
      const message = `${new Date().toLocaleTimeString()} 连接成功 · ${data.elapsedMs} ms · 返回 ${data.matches} 条结果`
      setChecks(previous => ({ ...previous, [id]: { message } }))
    },
    onError: (error, id) => {
      const reason = describeApiError(error, { fallback: "请检查连接地址、认证与隐私设置后重试。" })
      setChecks(previous => ({ ...previous, [id]: { failed: true, message: `${new Date().toLocaleTimeString()} 测试失败 · ${reason}` } }))
    },
  })

  function reflectChange(id: string, updated: MetadataSource | null) {
    setChecks(previous => {
      const next = { ...previous }
      delete next[id]
      return next
    })
    queryClient.setQueryData<MetadataSources>(metadataSourcesQueryKey, (current) => {
      if (current === undefined) return current
      const providers = current.providers.filter((source) => source.id !== id)
      if (updated !== null) providers.push(updated)
      providers.sort((a, b) => a.priority - b.priority || (a.name < b.name ? -1 : 1))
      return { ...current, providers }
    })
    void queryClient.invalidateQueries({ queryKey: metadataSourcesQueryKey })
  }

  const change = useMutation({
    mutationFn: async ({ action, source }: { action: "toggle" | "delete"; source: MetadataSource }) => {
      if (action === "delete") {
        await deleteMetadataSource(source.id)
        return null
      }
      const { name, baseUrl, enabled, priority, allowPrivate } = source
      return saveMetadataSource(source.id, { name, baseUrl, enabled: !enabled, priority, allowPrivate })
    },
    networkMode: "always",
    onSuccess: (updated, { source }) => {
      reflectChange(source.id, updated)
      if (updated === null) setDeletion(null)
      setFeedback({ message: updated === null ? "已删除来源。" : updated.enabled ? "已启用来源。" : "已停用来源。" })
    },
    onError: (error, { action }) => {
      if (action === "toggle") setFeedback({ message: describeApiError(error, { fallback: "无法更新来源状态，请重试。" }), error: true })
    },
  })

  function restoreFocus(event: Event) {
    event.preventDefault()
    const hadTrigger = dialogTrigger.current?.isConnected
    const target = hadTrigger ? dialogTrigger.current : newButton.current
    target?.focus({ preventScroll: true })
  }

  function openEditor(source: MetadataSource | null, trigger: HTMLButtonElement) {
    dialogTrigger.current = trigger
    setFeedback(null)
    setEditor({ source })
  }

  return (
    <section className="iread-page" aria-labelledby="metadata-sources-title">
      <h1 id="metadata-sources-title" className="iread-sr-only" data-route-heading tabIndex={-1}>元数据来源</h1>
      <div className="iread-page__content iread-settings-layout">
        <SettingsNavigation active="metadata" />
        <div className="iread-settings__panel iread-metadata-sources__content">
          <header className="iread-metadata-sources__toolbar">
            <Button type="button" variant="outline" className="iread-metadata-sources__back" onClick={goBack}>
              <ArrowLeft aria-hidden="true" />{label}
            </Button>
            <Button ref={newButton} type="button" disabled={query.data === undefined || change.isPending}
              onClick={(event) => openEditor(null, event.currentTarget)}>
              <Plus aria-hidden="true" />添加来源
            </Button>
          </header>

          {query.isPending ? <p className="iread-metadata-sources__hint" role="status">正在加载来源…</p> : null}
          {query.isError ? <QueryError title="无法加载来源" error={query.error} onRetry={() => void query.refetch()} /> : null}
          {feedback?.error ? <Alert variant="destructive"><AlertDescription>{feedback.message}</AlertDescription></Alert> : null}
          {feedback && !feedback.error ? <p className="iread-metadata-sources__hint" role="status">{feedback.message}</p> : null}

          {query.data ? (
            <>
              <section className="iread-metadata-sources__section" aria-labelledby="builtin-sources-title">
                <h2 id="builtin-sources-title">内置来源</h2>
                <p className="iread-metadata-sources__hint">内置来源由部署配置管理。</p>
                {query.data.builtin.length > 0 ? (
                  <ItemGroup className="iread-metadata-sources__list">
                    {query.data.builtin.map((name) => (
                      <Item key={name} role="listitem" variant="outline" size="sm">
                        <ItemContent><ItemTitle>{builtinNames[name] ?? name}</ItemTitle></ItemContent>
                        <Badge variant="secondary">已启用</Badge>
                      </Item>
                    ))}
                  </ItemGroup>
                ) : <p className="iread-metadata-sources__hint">当前没有启用的内置来源。</p>}
              </section>

              <section className="iread-metadata-sources__section" aria-labelledby="custom-sources-title">
                <h2 id="custom-sources-title">自定义来源</h2>
                <p className="iread-metadata-sources__hint">仅可测试已启用的来源。测试使用固定样例，不发送书库内容。最近结果仅在本页保留。</p>
                {query.data.providers.length > 0 ? (
                  <ItemGroup className="iread-metadata-sources__list">
                    {query.data.providers.map((source) => {
                      const toggleLabel = source.enabled ? "停用" : "启用"
                      return (
                        <Item key={source.id} role="listitem" variant="outline" className="iread-metadata-sources__row">
                          <ItemContent className="iread-metadata-sources__source">
                            <ItemTitle>{source.name}</ItemTitle>
                            <ItemDescription>{source.baseUrl}</ItemDescription>
                            <div className="iread-metadata-sources__status">
                              <Badge variant={source.enabled ? "secondary" : "outline"}>{source.enabled ? "已启用" : "已停用"}</Badge>
                              {source.hasAuthValue ? <Badge variant="outline">认证已配置</Badge> : null}
                              <span>优先顺序 {source.priority}</span>
                            </div>
                            {checks[source.id] && <p role={checks[source.id].failed ? "alert" : "status"}>{checks[source.id].message}</p>}
                          </ItemContent>
                          <ItemActions className="iread-metadata-sources__actions">
                            <Button type="button" size="sm" variant="outline" disabled={!source.enabled || change.isPending || test.isPending}
                              aria-label={`测试连接 ${source.name}`} onClick={() => test.mutate(source.id)}>
                              {test.isPending && test.variables === source.id ? "测试中…" : checks[source.id]?.failed ? "重试连接" : "测试连接"}
                            </Button>
                            <Button type="button" size="sm" variant="outline" disabled={change.isPending || test.isPending} aria-label={`编辑 ${source.name}`}
                              onClick={(event) => openEditor(source, event.currentTarget)}>编辑</Button>
                            <Button type="button" size="sm" variant="outline" disabled={change.isPending || test.isPending} aria-label={`${toggleLabel} ${source.name}`}
                              onClick={() => { setFeedback(null); change.mutate({ action: "toggle", source }) }}>{toggleLabel}</Button>
                            <Button type="button" size="sm" variant="ghost" disabled={change.isPending || test.isPending} aria-label={`删除 ${source.name}`}
                              onClick={(event) => {
                                dialogTrigger.current = event.currentTarget
                                change.reset()
                                setFeedback(null)
                                setDeletion(source)
                              }}>删除</Button>
                          </ItemActions>
                        </Item>
                      )
                    })}
                  </ItemGroup>
                ) : <PageEmpty icon={Database} title="暂无自定义来源" description="添加来源后，可用于补全书籍元数据。" />}
              </section>
            </>
          ) : null}

        </div>
        <MetadataSourceDialog source={editor?.source ?? null} open={editor !== null} onClose={() => setEditor(null)}
          restoreFocus={restoreFocus} onSaved={(source) => {
            setFeedback({ message: "已保存来源。" })
            reflectChange(source.id, source)
          }} />

        <AlertDialog open={deletion !== null} onOpenChange={(open) => { if (!open && !change.isPending) setDeletion(null) }}>
          <AlertDialogContent onCloseAutoFocus={restoreFocus}>
            <AlertDialogHeader>
              <AlertDialogTitle>删除元数据来源？</AlertDialogTitle>
              <AlertDialogDescription>删除「{deletion?.name}」后，刷新时将不再查询该来源。已保存的书籍元数据会保留。</AlertDialogDescription>
            </AlertDialogHeader>
            {change.isError && change.variables?.action === "delete" ? (
              <p className="iread-metadata-sources__error" role="alert">{describeApiError(change.error, { fallback: "删除失败，请重试。" })}</p>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={change.isPending || test.isPending}>取消</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={change.isPending || test.isPending} onClick={(event) => {
                event.preventDefault()
                if (deletion !== null) change.mutate({ action: "delete", source: deletion })
              }}>{change.isPending ? "正在删除…" : "删除来源"}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </section>
  )
}
