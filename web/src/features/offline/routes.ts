import { normalizePathname } from "@/lib/path"

export const DOWNLOADED_BOOKS_PATH = "/library?downloaded=1"

export function isDownloadedLibrary(pathname: string, search: string): boolean {
  return normalizePathname(pathname) === "/library" && new URLSearchParams(search).get("downloaded") === "1"
}

export function requestsOfflineBook(search: string): boolean {
  const params = new URLSearchParams(search)
  return params.get("offline") === "1" && params.get("preview") !== "1"
}

export function offlineBookPath(bookId: string): string {
  return `/read/${encodeURIComponent(bookId)}?offline=1`
}
