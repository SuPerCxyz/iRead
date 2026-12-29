import { apiGet, apiPost, apiPut, apiRequest } from "@/lib/api"

const PROVIDERS_ENDPOINT = "/api/v1/metadata-providers"

export const metadataSourcesQueryKey = ["settings", "metadata-providers"] as const

export interface MetadataSource {
  id: string
  name: string
  baseUrl: string
  authHeader?: string
  hasAuthValue: boolean
  enabled: boolean
  priority: number
  allowPrivate: boolean
}

export interface MetadataSources {
  builtin: string[]
  providers: MetadataSource[]
}

export type MetadataSourceInput = Omit<MetadataSource, "id" | "hasAuthValue"> & { authValue?: string }

export function fetchMetadataSources(signal?: AbortSignal): Promise<MetadataSources> {
  return apiGet<MetadataSources>(PROVIDERS_ENDPOINT, signal)
}

export function saveMetadataSource(id: string | null, input: MetadataSourceInput): Promise<MetadataSource> {
  return id === null
    ? apiPost<MetadataSource>(PROVIDERS_ENDPOINT, input)
    : apiPut<MetadataSource>(`${PROVIDERS_ENDPOINT}/${encodeURIComponent(id)}`, input)
}

export function testMetadataSource(id: string) {
  return apiPost<{ ok: true; matches: number; elapsedMs: number }>(
    `${PROVIDERS_ENDPOINT}/${encodeURIComponent(id)}/test`, {},
  )
}

export function deleteMetadataSource(id: string): Promise<void> {
  return apiRequest<void>(`${PROVIDERS_ENDPOINT}/${encodeURIComponent(id)}`, { method: "DELETE" })
}
