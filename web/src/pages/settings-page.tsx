import { useSearchParams } from "react-router-dom"

import { AppearanceSettings } from "@/features/appearance/appearance-settings"
import { LibraryBookshelfSettings } from "@/features/library/settings/library-bookshelf-settings"
import { GlobalReaderDefaults } from "@/features/reader/settings/global-reader-defaults"
import { TaskCenter } from "@/features/settings/task-center"
import { PrivacySettings } from "@/features/settings/content-privacy"
import { BackupSettings } from "@/features/settings/backups"
import { AccountSettings } from "@/features/settings/account-settings"
import { CachePwaSettings } from "@/features/settings/cache"
import { SettingsNavigation } from "@/features/settings/settings-navigation"

const settingsPanels = {
  appearance: AppearanceSettings,
  bookshelf: LibraryBookshelfSettings,
  reading: GlobalReaderDefaults,
  cache: CachePwaSettings,
  account: AccountSettings,
  backups: BackupSettings,
  privacy: PrivacySettings,
  tasks: TaskCenter,
}

export function SettingsPage() {
  const [searchParams] = useSearchParams()
  const requestedGroup = searchParams.get("group")
  const group = requestedGroup && Object.hasOwn(settingsPanels, requestedGroup)
    ? requestedGroup as keyof typeof settingsPanels
    : "appearance"
  const Panel = settingsPanels[group]

  return (
    <div className="iread-page">
      <h1 className="iread-sr-only" data-route-heading tabIndex={-1}>
        设置
      </h1>

      <div className="iread-page__content iread-settings-layout">
        <SettingsNavigation active={group} />
        <div className="iread-settings__panel">
          <Panel />
        </div>
      </div>
    </div>
  )
}
