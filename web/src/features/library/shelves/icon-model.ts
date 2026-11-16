import {
  Bookmark,
  BookOpen,
  CircleAlert,
  CircleCheck,
  Clock,
  Compass,
  FlaskConical,
  Heart,
  Layers,
  Music,
  Star,
  Zap,
  type LucideIcon,
} from "lucide-react"

import type { ShelfSystemKey } from "./types"

export const COLLECTION_ICON_KEYS = [
  "bookmark",
  "star",
  "heart",
  "flask",
  "music",
  "compass",
  "book",
  "layers",
] as const
export type CollectionIconKey = (typeof COLLECTION_ICON_KEYS)[number]

export const COLLECTION_COLOR_KEYS = [
  "neutral",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
] as const
export type CollectionColorKey = (typeof COLLECTION_COLOR_KEYS)[number]

export const COLLECTION_ICON_LABELS: Record<CollectionIconKey, string> = {
  bookmark: "书签",
  star: "星标",
  heart: "喜欢",
  flask: "实验",
  music: "音乐",
  compass: "探索",
  book: "图书",
  layers: "合集",
}

export const COLLECTION_COLOR_LABELS: Record<CollectionColorKey, string> = {
  neutral: "默认",
  red: "红色",
  orange: "橙色",
  yellow: "黄色",
  green: "绿色",
  teal: "青色",
  blue: "蓝色",
  purple: "紫色",
}

export const COLLECTION_ICONS: Record<CollectionIconKey, LucideIcon> = {
  bookmark: Bookmark,
  star: Star,
  heart: Heart,
  flask: FlaskConical,
  music: Music,
  compass: Compass,
  book: BookOpen,
  layers: Layers,
}

const COLLECTION_COLORS = new Set<string>(COLLECTION_COLOR_KEYS)

export const SYSTEM_ICONS: Record<ShelfSystemKey, LucideIcon> = {
  reading: BookOpen,
  unread: Bookmark,
  finished: CircleCheck,
  recent: Clock,
  quick: Zap,
  metadata_missing: CircleAlert,
}

export function collectionIconKey(value: string | null): CollectionIconKey {
  return value !== null && value in COLLECTION_ICONS
    ? (value as CollectionIconKey)
    : "bookmark"
}

export function collectionColorKey(value: string | null): CollectionColorKey {
  return value !== null && COLLECTION_COLORS.has(value)
    ? (value as CollectionColorKey)
    : "neutral"
}
