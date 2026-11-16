import { apiGet, apiPatch, apiPost, apiPut, apiRequest } from "@/lib/api"

import {
  parseBookCollections,
  parseCollection,
  parseCollectionBooks,
  parseShelves,
  type Collection,
  type ShelvesSnapshot,
} from "./types"

export const SHELVES_ENDPOINT = "/api/v1/shelves"
export const COLLECTIONS_ENDPOINT = "/api/v1/collections"
export const BOOKS_ENDPOINT = "/api/v1/books"

export interface CollectionInput {
  name: string
  description?: string | null
  icon?: string | null
  color?: string | null
  sortOrder?: number
}

export interface CollectionPatch {
  name?: string
  description?: string | null
  icon?: string | null
  color?: string | null
  sortOrder?: number
}

export async function fetchShelves(
  signal?: AbortSignal,
): Promise<ShelvesSnapshot> {
  const data = await apiGet<unknown>(SHELVES_ENDPOINT, signal)
  return parseShelves(data)
}

export async function createCollection(
  input: CollectionInput,
  signal?: AbortSignal,
): Promise<Collection> {
  const body: Record<string, unknown> = { name: input.name }
  if (input.description !== undefined) {
    body.description = input.description
  }
  if (input.icon !== undefined) {
    body.icon = input.icon
  }
  if (input.color !== undefined) {
    body.color = input.color
  }
  if (input.sortOrder !== undefined) {
    body.sortOrder = input.sortOrder
  }
  const data = await apiPost<unknown>(COLLECTIONS_ENDPOINT, body, signal)
  return parseCollection(data)
}

export async function updateCollection(
  collectionId: string,
  patch: CollectionPatch,
  signal?: AbortSignal,
): Promise<Collection> {
  const data = await apiPatch<unknown>(
    `${COLLECTIONS_ENDPOINT}/${encodeURIComponent(collectionId)}`,
    patch,
    signal,
  )
  return parseCollection(data)
}

export async function deleteCollection(
  collectionId: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiRequest<void>(
    `${COLLECTIONS_ENDPOINT}/${encodeURIComponent(collectionId)}`,
    { method: "DELETE", signal },
  )
}

export interface CollectionBooksPatch {
  add?: string[]
  remove?: string[]
  order?: string[]
}

export async function putCollectionBooks(
  collectionId: string,
  patch: CollectionBooksPatch,
  signal?: AbortSignal,
): Promise<string[]> {
  const body: CollectionBooksPatch = {}
  if (patch.add !== undefined) {
    body.add = patch.add
  }
  if (patch.remove !== undefined) {
    body.remove = patch.remove
  }
  if (patch.order !== undefined) {
    body.order = patch.order
  }
  const data = await apiPut<unknown>(
    `${COLLECTIONS_ENDPOINT}/${encodeURIComponent(collectionId)}/books`,
    body,
    signal,
  )
  return parseCollectionBooks(data)
}

export async function fetchBookCollections(
  bookId: string,
  signal?: AbortSignal,
): Promise<Collection[]> {
  const data = await apiGet<unknown>(
    `${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/collections`,
    signal,
  )
  return parseBookCollections(data)
}

export async function putBookCollections(
  bookId: string,
  collectionIds: string[],
  signal?: AbortSignal,
): Promise<Collection[]> {
  const data = await apiPut<unknown>(
    `${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/collections`,
    { collectionIds },
    signal,
  )
  return parseBookCollections(data)
}
