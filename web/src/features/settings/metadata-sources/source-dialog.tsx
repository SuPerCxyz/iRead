import { useDraftProtection } from "../use-draft-protection"
import { useRef, useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { describeApiError } from "@/features/library/errors"

import { saveMetadataSource, type MetadataSource, type MetadataSourceInput } from "./api"

function MetadataSourceForm({ source, pending, error, onSubmit, onCancel }: {
  source: MetadataSource | null
  pending: boolean
  error: string | null
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onCancel: () => void
}) {
  const [clearCredential, setClearCredential] = useState(false)
  return (
    <form className="iread-metadata-source-form" onSubmit={onSubmit}>
      <Field>
        <FieldLabel htmlFor="metadata-source-name">来源名称</FieldLabel>
        <Input id="metadata-source-name" name="name" defaultValue={source?.name} required maxLength={100} disabled={pending} />
      </Field>
      <Field>
        <FieldLabel htmlFor="metadata-source-url">来源地址</FieldLabel>
        <Input id="metadata-source-url" name="baseUrl" type="url" defaultValue={source?.baseUrl} required
          placeholder="https://example.com/api" maxLength={500} disabled={pending} />
      </Field>
      <Field>
        <FieldLabel htmlFor="metadata-source-priority">优先顺序</FieldLabel>
        <Input id="metadata-source-priority" name="priority" type="number" min={0} max={100000} step={1}
          defaultValue={source?.priority ?? 100} required disabled={pending} aria-describedby="metadata-source-priority-hint" />
        <FieldDescription id="metadata-source-priority-hint">数字越小越靠前。</FieldDescription>
      </Field>
      <Field orientation="horizontal">
        <Switch id="metadata-source-enabled" name="enabled" defaultChecked={source?.enabled ?? true} disabled={pending} />
        <FieldLabel htmlFor="metadata-source-enabled">启用来源</FieldLabel>
      </Field>
      <Field orientation="horizontal">
        <Switch id="metadata-source-private" name="allowPrivate" defaultChecked={source?.allowPrivate ?? false} disabled={pending} />
        <FieldLabel htmlFor="metadata-source-private">允许连接私网地址</FieldLabel>
      </Field>
      <Field>
        <FieldLabel htmlFor="metadata-source-header">认证头（选填）</FieldLabel>
        <Input id="metadata-source-header" name="authHeader" defaultValue={source?.authHeader} maxLength={200} disabled={pending}
          placeholder="Authorization" />
      </Field>
      <Field>
        <FieldLabel htmlFor="metadata-source-credential">认证值（选填）</FieldLabel>
        <Input id="metadata-source-credential" name="authValue" type="password" autoComplete="new-password" maxLength={2000}
          disabled={pending || clearCredential} aria-describedby="metadata-source-credential-hint" />
        <FieldDescription id="metadata-source-credential-hint">
          {source?.hasAuthValue
            ? "已配置。同一地址和认证头下留空可保留。修改连接时，请填写新值或清除已有凭据。"
            : "需要认证的来源可同时填写认证头和值。"}
        </FieldDescription>
      </Field>
      {source?.hasAuthValue ? (
        <Field orientation="horizontal">
          <Switch id="metadata-source-clear-credential" name="clearCredential" checked={clearCredential}
            onCheckedChange={setClearCredential} disabled={pending} />
          <FieldLabel htmlFor="metadata-source-clear-credential">清除已有凭据</FieldLabel>
        </Field>
      ) : null}
      {error !== null ? <p className="iread-metadata-sources__error" role="alert">{error}</p> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>取消</Button>
        <Button type="submit" disabled={pending}>{pending ? "正在保存…" : "保存"}</Button>
      </DialogFooter>
    </form>
  )
}

export function MetadataSourceDialog({ source, open, onClose, onSaved, restoreFocus }: {
  source: MetadataSource | null
  open: boolean
  onClose: () => void
  onSaved: (source: MetadataSource) => void
  restoreFocus: (event: Event) => void
}) {
  const saving = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [dirty, setDirty] = useState(false)
  useDraftProtection(open && dirty)

  function close() {
    if (saving.current || (dirty && !window.confirm("放弃未保存的来源设置？"))) return
    setDirty(false)
    setError(null)
    onClose()
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving.current) return
    const data = new FormData(event.currentTarget)
    const name = String(data.get("name") ?? "").trim()
    const baseUrl = String(data.get("baseUrl") ?? "").trim()
    const authHeader = String(data.get("authHeader") ?? "").trim()
    const authValue = String(data.get("authValue") ?? "")
    const clearCredential = data.has("clearCredential")
    if (!name) {
      setError("请输入来源名称。")
      return
    }
    if (!clearCredential && authValue.trim() && !authHeader) {
      setError("请填写与认证值配套的认证头。")
      return
    }
    const input: MetadataSourceInput = {
      name, baseUrl, authHeader,
      enabled: data.has("enabled"),
      allowPrivate: data.has("allowPrivate"),
      priority: Number(data.get("priority")),
    }
    if (clearCredential) input.authValue = ""
    else if (authValue.trim()) input.authValue = authValue

    saving.current = true
    setPending(true)
    setError(null)
    try {
      onSaved(await saveMetadataSource(source?.id ?? null, input))
      setDirty(false)
      onClose()
    } catch (failure) {
      setError(describeApiError(failure, { fallback: "无法保存来源，请重试。" }))
    } finally {
      saving.current = false
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent onChangeCapture={() => setDirty(true)}
        onClickCapture={event => {
          if (event.target instanceof Element && event.target.closest('[role="switch"]')) setDirty(true)
        }}
        className="iread-metadata-source-dialog" showCloseButton={!pending} onCloseAutoFocus={restoreFocus}>
        <DialogHeader>
          <DialogTitle>{source === null ? "添加元数据来源" : "编辑元数据来源"}</DialogTitle>
          <DialogDescription>保存后，刷新书籍元数据时会使用当前启用的来源。</DialogDescription>
        </DialogHeader>
        {open ? <MetadataSourceForm source={source} pending={pending} error={error} onCancel={close}
          onSubmit={(event) => { void save(event) }} /> : null}
      </DialogContent>
    </Dialog>
  )
}
