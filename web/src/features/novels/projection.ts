import type { Trie } from "opencc-js/core"
import { cleanEdits, type Edit } from "./cleanup"
import { applyRules } from "./model"

// 每个显示字符对应原文中的半开区间。按 UTF-16 计数，和 DOM Range 一致。
export interface Projection {
  raw: string; text: string
  starts?: Uint32Array; ends?: Uint32Array
}

function project(input: Projection, edits: Iterable<Edit>, result?: string): Projection {
  const { raw, text } = input
  let starts: Uint32Array | undefined
  let ends: Uint32Array | undefined
  let next = ""
  let out = 0
  let from = 0
  for (const edit of edits) {
    const { from: start, to, value } = edit
    const needed = out + start - from + value.length + text.length - to
    if (!starts || !ends || (result === undefined && needed > starts.length)) {
      const capacity = result?.length ?? Math.max(needed, text.length, (starts?.length ?? 0) * 2)
      const left = new Uint32Array(capacity)
      const right = new Uint32Array(capacity)
      if (starts && ends) { left.set(starts); right.set(ends) }
      starts = left; ends = right
    }
    if (result === undefined) next += text.slice(from, start) + value
    const aligned = edit.align && value.length === to - start
    for (let i = from; i < (aligned ? to : start); i++, out++) {
      starts[out] = input.starts?.[i] ?? i
      ends[out] = input.ends?.[i] ?? i + 1
    }
    if (!aligned) {
      starts.fill(input.starts?.[start] ?? start, out, out + value.length)
      ends.fill(input.ends?.[to - 1] ?? to, out, out + value.length)
      out += value.length
    }
    from = to
  }
  if (!starts || !ends) return input
  for (let i = from; i < text.length; i++, out++) {
    starts[out] = input.starts?.[i] ?? i
    ends[out] = input.ends?.[i] ?? i + 1
  }
  return { raw, text: result ?? next + text.slice(from), starts: starts.subarray(0, out), ends: ends.subarray(0, out) }
}

function* replace(text: string, find: string, value: string) {
  for (let from = text.indexOf(find); from !== -1; from = text.indexOf(find, from + find.length)) {
    yield { from, to: from + find.length, value }
  }
}

function* convert(text: string, trie: Trie) {
  for (let from = 0; from < text.length;) {
    const match = trie.matchPrefix(text, from)
    if (!match) { from += text.codePointAt(from)! > 0xffff ? 2 : 1; continue }
    if (match.value !== text.slice(from, match.end)) {
      yield { from, to: match.end, value: match.value, align: true }
    }
    from = match.end
  }
}

export function projectText(raw: string, titles: string[], clean: boolean, rules?: string, trie?: Trie) {
  let view: Projection = { raw, text: raw }
  if (clean) view = project(view, cleanEdits(raw, titles))
  applyRules(view.text, rules, (find, value, result) => {
    view = project(view, replace(view.text, find, value), result)
  })
  return trie ? project(view, convert(view.text, trie)) : view
}

function lowerBound(a: Uint32Array, target: number) {
  let lo = 0
  let hi = a.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (a[mid] < target) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function displayRange(view: Projection, from: number, to: number) {
  return {
    start: view.ends ? lowerBound(view.ends, from + 1) : from,
    end: view.starts ? lowerBound(view.starts, to) : to,
  }
}

export function originalQuote(view: Projection, start: number, end: number) {
  if (start >= end) return ""
  return view.raw.slice(view.starts?.[start] ?? start, view.ends?.[end - 1] ?? end)
}
