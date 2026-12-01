import { useSearchParams } from "react-router-dom"

import { AppearanceSettings } from "@/features/appearance/appearance-settings"
import { LibraryBookshelfSettings } from "@/features/library/settings/library-bookshelf-settings"
import { GlobalReaderDefaults } from "@/features/reader/settings/global-reader-defaults"
import { AccountSettings } from "@/features/settings/account-settings"
import { CachePwaSettings } from "@/features/settings/cache"
import { SettingsNavigation } from "@/features/settings/settings-navigation"

const settingsPanels = {
  appearance: AppearanceSettings,
  bookshelf: LibraryBookshelfSettings,
  reading: GlobalReaderDefaults,
  cache: CachePwaSettings,
  account: AccountSettings,
}

export function SettingsPage() {
  const [searchParams] = useSearchParams()
  const requestedGroup = searchParams.get("group")
  const group = requestedGroup === "bookshelf" || requestedGroup === "reading" || requestedGroup === "cache" || requestedGroup === "account"
    ? requestedGroup
    : "appearance"
  const Panel = settingsPanels[group]

  return (
    <div className="iread-page">
      <h1 className="iread-sr-only" data-route-heading tabIndex={-1}>
        设置
      </h1>

      <div className="iread-page__content">
        <SettingsNavigation active={group} />
        <div className="iread-settings__panel">
          <Panel />
        </div>
      </div>
    </div>
  )
}
