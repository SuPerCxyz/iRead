import { Info } from "lucide-react"
import { Link } from "react-router-dom"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Separator } from "@/components/ui/separator"
import { Button } from "@/components/ui/button"
import { OfflineDownloadUsage } from "@/features/offline/download-usage"
import { useOfflineCatalog } from "@/features/offline/downloads"
import { DOWNLOADED_BOOKS_PATH } from "@/features/offline/routes"

import { BrowserCacheSection } from "./browser-cache-section"
import { OFFLINE_SCOPE_NOTE } from "./model"
import { PwaSettingsSection } from "./pwa-settings-section"
import { ServerCacheSection } from "./server-cache-section"

/**
 * 设置页“缓存与 PWA”分组。
 *
 * 服务端派生缓存、自动阅读缓存、手动下载与应用外壳各自显示用量。
 */
export function CachePwaSettings() {
  const offline = useOfflineCatalog()
  return (
    <div className="iread-cache-panel">
      <Alert>
        <Info aria-hidden="true" />
        <AlertTitle>缓存边界</AlertTitle>
        <AlertDescription>
          <p>
            管理封面、漫画页、文档预览和浏览器阅读内容的缓存。
          </p>
          <p>{OFFLINE_SCOPE_NOTE}</p>
        </AlertDescription>
      </Alert>

      <ServerCacheSection />
      <Separator />
      <BrowserCacheSection />
      <Separator />
      <section className="iread-settings-section iread-cache-section" aria-labelledby="cache-offline-download-title">
        <div className="iread-cache-section__header">
          <h2 className="iread-settings-section__title" id="cache-offline-download-title">本机手动下载</h2>
          <Button asChild size="sm" variant="outline"><Link to={DOWNLOADED_BOOKS_PATH}>管理已下载</Link></Button>
        </div>
        <OfflineDownloadUsage catalog={offline} />
      </section>
      <Separator />
      <PwaSettingsSection />
    </div>
  )
}
