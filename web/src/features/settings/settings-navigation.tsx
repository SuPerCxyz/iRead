import { useEffect, useRef } from "react"
import { createPath, Link, useLocation } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { METADATA_SOURCES_PATH } from "@/lib/path"

const settingsSections = [
  { id: "appearance", label: "外观", path: "/settings" },
  { id: "bookshelf", label: "书架", path: "/settings?group=bookshelf" },
  { id: "reading", label: "阅读默认", path: "/settings?group=reading" },
  { id: "cache", label: "缓存与 PWA", path: "/settings?group=cache" },
  { id: "tasks", label: "任务与导入", path: "/settings?group=tasks" },
  { id: "privacy", label: "隐私与联网", path: "/settings?group=privacy" },
  { id: "backups", label: "备份与恢复", path: "/settings?group=backups" },
  { id: "account", label: "账号与登录", path: "/settings?group=account" },
  { id: "metadata", label: "元数据来源", path: METADATA_SOURCES_PATH },
] as const

type SettingsSection = (typeof settingsSections)[number]["id"]

export function SettingsNavigation({ active }: { active: SettingsSection }) {
  const location = useLocation()
  const navigation = useRef<HTMLElement>(null)
  const source = active === "metadata" ? location.state : { from: createPath(location), scrollY: 0 }

  useEffect(() => {
    const rail = navigation.current
    if (!rail || rail.scrollWidth <= rail.clientWidth) return
    const current = rail.querySelector('[aria-current="page"]')
    if (!current) return

    const bounds = rail.getBoundingClientRect()
    const link = current.getBoundingClientRect()
    if (link.left < bounds.left) rail.scrollLeft += link.left - bounds.left
    if (link.right > bounds.right) rail.scrollLeft += link.right - bounds.right
  }, [active])

  return (
    <nav ref={navigation} className="iread-settings__navigation" aria-label="设置分组">
      {settingsSections.map(({ id, label, path }) => (
        <Button key={id} asChild size="sm" variant="ghost">
          <Link to={path} state={id === "metadata" ? source : undefined} aria-current={id === active ? "page" : undefined}>
            {label}
          </Link>
        </Button>
      ))}
    </nav>
  )
}
