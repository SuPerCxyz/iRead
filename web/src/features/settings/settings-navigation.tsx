import { confirmDraftExit } from "./use-draft-protection"
import { createPath, Link, useLocation, useNavigate } from "react-router-dom"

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
  const navigate = useNavigate()
  const source = active === "metadata" ? location.state : { from: createPath(location), scrollY: 0 }

  return (
    <nav className="iread-settings__navigation" aria-label="设置分组">
      <label className="iread-settings-picker"
        onPointerDown={event => { event.currentTarget.dataset.pointerFocus = "true" }}
        onKeyDown={event => { delete event.currentTarget.dataset.pointerFocus }}
        onBlur={event => { delete event.currentTarget.dataset.pointerFocus }}>
        设置分组
        <select value={active} onChange={event => {
          const next = settingsSections.find(section => section.id === event.target.value)
          if (next && confirmDraftExit()) navigate(next.path, { state: next.id === "metadata" ? source : undefined })
        }}>
          {settingsSections.map(section => <option key={section.id} value={section.id}>{section.label}</option>)}
        </select>
      </label>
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
