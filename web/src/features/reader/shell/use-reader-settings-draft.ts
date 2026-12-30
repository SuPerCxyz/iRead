import { useEffect, useMemo, useSyncExternalStore } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useInstalledPwa } from "@/pwa/install-mode"
import { isRecord } from "@/lib/api"
import { readSettingSource, readSettingValue } from "./settings-model"
import { useMobileReader } from "./use-mobile-tools"
import type { BookReaderOverrides, ReaderProfile } from "../types"
import { ReaderSettingsDraft } from "./settings-draft"
import { fetchBookReaderOverrides, fetchReaderGlobalSettings, putBookReaderOverrides } from "./reader-api"
import { readerQueryKeys } from "./query-keys"

// 仅影响显示和引擎的有效值，不能混入自动保存队列或“设为全局默认”。
export function withReaderMargins(values: Record<string, unknown> | undefined,
  sources: Record<string, unknown> | undefined, mobileApp: boolean) {
  const source = readSettingSource(sources, "reflow", "verticalMargin")
  const value = readSettingValue(values, "reflow", "verticalMargin")
  if (source === "book" || source === "global" || (source === null && value !== undefined)) return values
  const verticalMargin = mobileApp ? 2 : 4
  if (value === verticalMargin) return values
  const reflow = isRecord(values?.reflow) ? values.reflow : {}
  return { ...values, reflow: { ...reflow, verticalMargin } }
}

export function useReaderSettingsDraft(
  bookId: string,
  fileVersion: string | null,
  record: BookReaderOverrides | undefined,
  profile: ReaderProfile,
  persist = true,
  reflow = false,
) {
  const installed = useInstalledPwa()
  const mobile = useMobileReader()
  const client = useQueryClient()
  const global = useQuery({ queryKey: readerQueryKeys.globalSettings(), queryFn: ({ signal }) => fetchReaderGlobalSettings(signal), enabled: fileVersion !== null, retry: false })
  const controller = useMemo(() => {
    let storage: Storage | null = null
    if (persist) {
      try { storage = window.localStorage } catch { /* 本机不可写仍允许预览与服务器保存。 */ }
    }
    return new ReaderSettingsDraft({
      // 草稿按 profile 隔离：web 与 mobile 的未保存选择互不覆盖。
      key: `iread.reader-settings-draft.v2:${encodeURIComponent(bookId)}:${fileVersion ?? "pending"}:${profile}`, storage,
      save: (baseRevision, overrides) => {
        if (!fileVersion) return Promise.reject(Error("缺少原件版本"))
        if (!persist) return Promise.reject(Error("试读中的设置只能临时调整"))
        return putBookReaderOverrides(bookId, { fileVersion, baseRevision, overrides, profile })
      },
      onSaved: updated => {
        const key = readerQueryKeys.bookOverrides(bookId, fileVersion ?? "pending", profile)
        const current = client.getQueryData<BookReaderOverrides>(key)
        if (!current || BigInt(updated.revision) >= BigInt(current.revision)) client.setQueryData(key, updated)
      },
    })
  }, [bookId, client, fileVersion, persist, profile])
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot)
  useEffect(() => { controller.configure(record, global.data?.value) }, [controller, global.data, record])
  useEffect(() => {
    if (!persist || fileVersion === null) return
    controller.activate()
    const save = () => { if (controller.snapshot().status !== "conflict") void controller.flush().catch(() => {}) }
    const hidden = () => { if (document.visibilityState === "hidden") save() }
    window.addEventListener("online", save); window.addEventListener("pagehide", save); document.addEventListener("visibilitychange", hidden)
    return () => { save(); controller.dispose(); window.removeEventListener("online", save); window.removeEventListener("pagehide", save); document.removeEventListener("visibilitychange", hidden) }
  }, [controller, fileVersion, persist])
  const values = state.reset ? state.globalValue : record?.effectiveValues
  const fieldSources = state.reset ? undefined : record?.fieldSources
  const effectiveValues = useMemo(() => reflow ? withReaderMargins(values, fieldSources, installed && mobile) : values,
    [reflow, values, fieldSources, installed, mobile])
  return {
    ...state, change: controller.change, flush: controller.flush, resetBook: controller.reset, acknowledgePromotion: controller.acknowledgePromotion,
    effectiveValues, fieldSources,
    profile,
    loadServer: async () => { await controller.waitForFlight(); const current = await fetchBookReaderOverrides(bookId, profile); controller.discard(current); client.setQueryData(readerQueryKeys.bookOverrides(bookId, fileVersion ?? "pending", profile), current) },
    keepLocal: async () => { await controller.waitForFlight(); const current = await fetchBookReaderOverrides(bookId, profile); controller.configure(current); return controller.flush(current.revision) },
  }
}
export type ReaderSettingsDraftView = ReturnType<typeof useReaderSettingsDraft>
