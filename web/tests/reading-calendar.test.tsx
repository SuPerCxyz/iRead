import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ReadingCalendar } from "../src/features/reading/components/reading-calendar"

describe("ReadingCalendar", () => {
  it.each([30, 365] as const)(
    "keeps the shared outer wrapper for %s days",
    (days) => {
      const markup = renderToStaticMarkup(
        <ReadingCalendar today="2026-12-31" days={days} />,
      )
      expect(markup).toContain(
        `<div class="iread-home-streak" data-days="${days}">`,
      )
      expect(markup).toContain("iread-home-streak__calendar")
      expect(markup).toContain(`aria-label="最近 ${days} 天阅读情况"`)
    },
  )

  it.each([
    ["2026-12-31", "12月"],
    ["2026-11-15", "10月 · 11月"],
    ["2025-01-02", "2024年12月 · 2025年1月"],
  ])(
    "shows the month range for a 30-day calendar ending %s",
    (today, expected) => {
      const markup = renderToStaticMarkup(
        <ReadingCalendar today={today} days={30} />,
      )
      expect(markup).toContain(
        `<p class="iread-home-streak__month-range">${expected}</p>`,
      )
    },
  )

  it("does not add the 30-day month range to the 365-day calendar", () => {
    const markup = renderToStaticMarkup(
      <ReadingCalendar today="2026-12-31" days={365} />,
    )
    expect(markup).not.toContain("iread-home-streak__month-range")
  })
})
