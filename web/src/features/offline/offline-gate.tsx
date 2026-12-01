import { useQuery } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"
import { Link, Navigate, Outlet, matchPath, useLocation } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { useAuth } from "@/features/auth/context"
import { DownloadedBooksPage } from "@/pages/downloaded-books-page"

import { offlineGeneration, subscribeOfflineAccess } from "./access"
import { openOfflineBook, type OfflineBook } from "./pack-store"
import { DOWNLOADED_BOOKS_PATH, isDownloadedLibrary, requestsOfflineBook } from "./routes"

export interface OfflineOutlet {
  offlineBook?: OfflineBook
}

export function OfflineGate() {
  const { pathname, search } = useLocation()
  const { logout, busy, refresh } = useAuth()
  const generation = useSyncExternalStore(subscribeOfflineAccess, offlineGeneration, () => null)
  const library = isDownloadedLibrary(pathname, search)
  const bookId = requestsOfflineBook(search) ? matchPath("/read/:id", pathname)?.params.id : undefined
  const query = useQuery({
    queryKey: ["offline-books", generation, bookId],
    queryFn: () => generation && bookId ? openOfflineBook(bookId, generation) : Promise.resolve(null),
    enabled: generation !== null && bookId !== undefined,
    networkMode: "always", retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })

  if (generation && pathname === "/") return <Navigate to={DOWNLOADED_BOOKS_PATH} replace />
  if (generation && library) return <DownloadedBooksPage />
  if (generation && bookId && query.data) return <Outlet context={{ offlineBook: query.data } satisfies OfflineOutlet} />

  const checkingBook = generation !== null && bookId !== undefined && query.isPending
  return (
    <main className="iread-page iread-offline-gate">
      <div className="iread-page__content">
        <h1 data-route-heading tabIndex={-1}>{checkingBook ? "正在检查本机图书" : "无法连接服务"}</h1>
        {checkingBook ? null : (
          <>
            <p>{generation === null ? "请联网登录后打开已授权的离线图书。" :
              bookId ? "这本书在当前浏览器没有可用的完整副本。" : "可以在已下载中阅读本机图书。"}</p>
            {generation ? (
              <div className="iread-offline-actions">
                <Button asChild><Link to={DOWNLOADED_BOOKS_PATH}>查看已下载</Link></Button>
                <Button type="button" variant="outline" onClick={() => void refresh({ background: true })}>重新连接</Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => void logout()}>退出登录</Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </main>
  )
}
