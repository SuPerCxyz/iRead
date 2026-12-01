import { afterEach, expect, it, vi } from "vitest"

import { isInstalledIPhonePwa, isInstalledPwa } from "../src/pwa/install-mode"

afterEach(() => vi.unstubAllGlobals())

it.each([
  { standalone: undefined, displayMode: "browser", installed: false },
  { standalone: true, displayMode: "browser", installed: true },
  { standalone: false, displayMode: "standalone", installed: true },
])("detects navigator.standalone=$standalone in $displayMode", ({ standalone, displayMode, installed }) => {
  vi.stubGlobal("window", {
    navigator: { standalone },
    matchMedia: (query: string) => ({ matches: query === `(display-mode: ${displayMode})` }),
  })

  expect(isInstalledPwa()).toBe(installed)
})

it.each([
  { userAgent: "Mobile Safari on iPhone", standalone: true, expected: true },
  { userAgent: "Mobile Safari on iPhone", standalone: false, expected: false },
  { userAgent: "Mobile Safari on iPad", standalone: true, expected: false },
  { userAgent: "Chrome on Android", standalone: true, expected: false },
])("scopes bottom navigation to installed iPhone on $userAgent", ({ userAgent, standalone, expected }) => {
  vi.stubGlobal("window", { navigator: { standalone, userAgent } })
  expect(isInstalledIPhonePwa()).toBe(expected)
})
