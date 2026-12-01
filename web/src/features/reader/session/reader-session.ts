import type {
  BookFormat,
  BookStatus,
} from "@/features/library/types"

/**
 * 阅读会话的纯状态定义。这里不包含任何引擎缓存或正文资源，
 * 只描述共享 Shell 可观察的会话身份、面板与退出阶段。
 */

export type ReaderPanelId = "toc" | "settings" | "search"

export type ReaderToolbars = "visible" | "hidden"

export interface ReaderShellState {
  panel: Exclude<ReaderPanelId, "toc"> | null
  toc: "closed" | "open" | "pinned" | "pinned-sidebar"
  toolbars: ReaderToolbars
}

export type ReaderShellAction =
  | { type: "open-panel" | "close-panel"; panel: ReaderPanelId; sidebars: boolean }
  | { type: "pin-toc"; pinned: boolean }
  | { type: "show-toolbars" }
  | { type: "hide-toolbars" }
  | { type: "toggle-toolbars" }

export const INITIAL_READER_SHELL_STATE: ReaderShellState = {
  panel: null,
  toc: "closed",
  toolbars: "visible",
}

export function isTocPinned(toc: ReaderShellState["toc"]): boolean {
  return toc === "pinned" || toc === "pinned-sidebar"
}

export function readerShellReducer(
  state: ReaderShellState,
  action: ReaderShellAction,
): ReaderShellState {
  switch (action.type) {
    case "open-panel":
      if (action.panel === "toc") {
        return {
          ...state,
          toc: isTocPinned(state.toc) ? "pinned" : "open",
          panel: action.sidebars && state.panel === "settings" ? state.panel : null,
        }
      }
      return {
        ...state,
        panel: action.panel,
        toc: isTocPinned(state.toc) ? action.sidebars ? state.toc : "pinned-sidebar" : "closed",
      }
    case "close-panel":
      if (action.panel === "toc") return { ...state, toc: "closed" }
      if (state.panel !== action.panel) return state
      return {
        ...state,
        panel: null,
        toc: action.sidebars ? state.toc : isTocPinned(state.toc) ? "pinned-sidebar" : "closed",
      }
    case "pin-toc":
      return state.toc === "closed" ? state : { ...state, toc: action.pinned ? "pinned" : "open" }
    case "show-toolbars":
      return state.toolbars === "visible"
        ? state
        : { ...state, toolbars: "visible" }
    case "hide-toolbars":
      return state.toolbars === "hidden"
        ? state
        : { ...state, toolbars: "hidden" }
    case "toggle-toolbars":
      return {
        ...state,
        toolbars: state.toolbars === "visible" ? "hidden" : "visible",
      }
    default:
      return state
  }
}

export type ReaderSessionPhase =
  | "opening"
  | "ready"
  | "unavailable"
  | "error"
  | "disposed"

export interface ReaderSessionIdentity {
  bookId: string
  fileVersion: string
  format: BookFormat
  sessionGeneration: number
}

export interface ReaderBookSummary {
  bookId: string
  title: string
  authors: string[]
  format: BookFormat
  status: BookStatus
}

export type ReaderExitPhase =
  | "idle"
  | "snapshotting"
  | "saving"
  | "local-only"
  | "leaving"

export function nextSessionGeneration(current: number): number {
  return current + 1
}
