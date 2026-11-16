import type { LucideIcon } from "lucide-react"

import {
  COLLECTION_ICONS,
  SYSTEM_ICONS,
  collectionIconKey,
  type CollectionIconKey,
} from "./icon-model"
import type { ShelfSystemKey } from "./types"

export function CollectionIcon({
  icon,
  className,
}: {
  icon: string | null
  className?: string
}) {
  const key: CollectionIconKey = collectionIconKey(icon)
  const Icon: LucideIcon = COLLECTION_ICONS[key]
  return <Icon aria-hidden="true" className={className} />
}

export function SystemShelfIcon({
  shelfKey,
  className,
}: {
  shelfKey: ShelfSystemKey
  className?: string
}) {
  const Icon = SYSTEM_ICONS[shelfKey]
  return <Icon aria-hidden="true" className={className} />
}
