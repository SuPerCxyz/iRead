import { useEffect, useRef, useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

import { createCollection, updateCollection } from "./api"
import { collectionNameError, normalizeCollectionName } from "./shelf"
import { describeApiError } from "../errors"
import {
  COLLECTION_COLOR_KEYS,
  COLLECTION_COLOR_LABELS,
  COLLECTION_ICON_KEYS,
  COLLECTION_ICON_LABELS,
  collectionColorKey,
  collectionIconKey,
  type CollectionColorKey,
  type CollectionIconKey,
} from "./icon-model"
import { CollectionIcon } from "./icons"
import type { Collection } from "./types"

const MAX_NAME_LENGTH = 100

interface CollectionFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 传入时为编辑，否则为新建。 */
  collection?: Collection | null
  defaultSortOrder?: number
  onSaved: (collection: Collection, mode: "create" | "edit") => void
}

/** 与书库其他写操作一致：403/422 等使用统一中文映射，不直接透出服务端原文。 */
function errorText(error: unknown): string {
  return describeApiError(error, {
    fallback: "保存收藏失败，请稍后重试。",
  })
}

export function CollectionFormDialog({
  open,
  onOpenChange,
  collection = null,
  defaultSortOrder = 0,
  onSaved,
}: CollectionFormDialogProps) {
  const editing = collection !== null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="iread-shelf-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? "重命名收藏" : "新建收藏"}</DialogTitle>
          <DialogDescription>
            收藏是你手动维护的书架；删除收藏不会删除图书。
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <CollectionForm
            key={collection?.collectionId ?? "create"}
            collection={collection}
            defaultSortOrder={defaultSortOrder}
            onCancel={() => {
              onOpenChange(false)
            }}
            onSaved={(saved, mode) => {
              onSaved(saved, mode)
              onOpenChange(false)
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function CollectionForm({
  collection,
  defaultSortOrder,
  onCancel,
  onSaved,
}: {
  collection: Collection | null
  defaultSortOrder: number
  onCancel: () => void
  onSaved: (collection: Collection, mode: "create" | "edit") => void
}) {
  const editing = collection !== null
  const inputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(collection?.name ?? "")
  const [icon, setIcon] = useState<CollectionIconKey>(
    collectionIconKey(collection?.icon ?? null),
  )
  const [color, setColor] = useState<CollectionColorKey>(
    collectionColorKey(collection?.color ?? null),
  )
  const [formError, setFormError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<unknown | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (editing) {
      inputRef.current?.select()
    }
  }, [editing])

  const count = Array.from(name).length

  const submit = async () => {
    const validation = collectionNameError(name)
    if (validation !== null) {
      setFormError(validation)
      inputRef.current?.focus()
      return
    }
    const normalized = normalizeCollectionName(name)
    if (normalized === null) {
      setFormError("收藏名称需为 1 到 100 个字符。")
      inputRef.current?.focus()
      return
    }
    setFormError(null)
    setSubmitError(null)
    setBusy(true)
    try {
      if (collection !== null) {
        const saved = await updateCollection(collection.collectionId, {
          name: normalized,
          icon,
          color,
        })
        onSaved(saved, "edit")
        return
      }
      const saved = await createCollection({
        name: normalized,
        icon,
        color,
        sortOrder: defaultSortOrder,
      })
      onSaved(saved, "create")
    } catch (error) {
      setSubmitError(error)
    } finally {
      setBusy(false)
    }
  }

  const inputId = "shelf-collection-name"
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`
  const shownError =
    formError ??
    (submitError === null ? null : errorText(submitError))

  return (
    <form
      className="iread-shelf-form"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="iread-shelf-form__field">
        <label htmlFor={inputId}>收藏名称</label>
        <Input
          ref={inputRef}
          id={inputId}
          value={name}
          maxLength={MAX_NAME_LENGTH}
          autoComplete="off"
          autoFocus
          aria-invalid={shownError !== null ? true : undefined}
          aria-describedby={`${hintId}${shownError !== null ? ` ${errorId}` : ""}`}
          onChange={(event) => {
            setName(event.target.value)
            setFormError(null)
            setSubmitError(null)
          }}
        />
        <span id={hintId} className="iread-shelf-form__count">
          {count}/{MAX_NAME_LENGTH}
        </span>
      </div>

      <fieldset className="iread-shelf-form__group">
        <legend>图标（可选）</legend>
        <div className="iread-shelf-form__options">
          {COLLECTION_ICON_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className="iread-shelf-form__option"
              data-selected={icon === key}
              aria-label={`图标：${COLLECTION_ICON_LABELS[key]}`}
              aria-pressed={icon === key}
              onClick={() => {
                setIcon(key)
              }}
            >
              <CollectionIcon icon={key} />
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="iread-shelf-form__group">
        <legend>颜色（可选）</legend>
        <div className="iread-shelf-form__options">
          {COLLECTION_COLOR_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className="iread-shelf-form__swatch"
              data-color={key}
              data-selected={color === key}
              aria-label={`颜色：${COLLECTION_COLOR_LABELS[key]}`}
              aria-pressed={color === key}
              onClick={() => {
                setColor(key)
              }}
            />
          ))}
        </div>
      </fieldset>

      {shownError !== null ? (
        <Alert variant="destructive" id={errorId}>
          <AlertDescription>{shownError}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? "保存中" : editing ? "保存修改" : "创建收藏"}
        </Button>
      </DialogFooter>
    </form>
  )
}
