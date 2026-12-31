import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ReadingCalendar } from "../src/features/reading/components/reading-calendar"

describe("ReadingCalendar", () => {
  it("renders the latest 30 days in natural-week rows", () => {
    const markup = renderToStaticMarkup(
      <ReadingCalendar today="2026-12-31" />,
    )
    expect(markup).toContain(
      '<div class="iread-home-streak" data-days="30">',
    )
    expect(markup).toContain("iread-home-streak__calendar--rows")
    expect(markup).not.toContain("iread-home-streak__calendar--columns")
    expect(markup).not.toContain('class="iread-home-streak__month"')
    expect(markup).not.toContain("iread-home-streak__weekday")
    expect(markup).toContain('aria-label="最近 30 天阅读情况"')
    expect(markup.match(/data-home-streak-day=/g) ?? []).toHaveLength(30)
    expect(markup).toContain('data-home-streak-day="2026-12-02"')
    expect(markup).toContain('data-home-streak-day="2026-12-31"')
    expect(
      markup.match(/class="iread-home-streak__placeholder"/g)?.length ?? 0,
    ).toBeGreaterThan(0)
  })

  it.each([
    ["2026-12-31", "12月"],
    ["2026-11-15", "10月 · 11月"],
    ["2025-01-02", "2024年12月 · 2025年1月"],
  ])(
    "shows the month range for a 30-day calendar ending %s",
    (today, expected) => {
      const markup = renderToStaticMarkup(<ReadingCalendar today={today} />)
      expect(markup).toContain(
        `<p class="iread-home-streak__month-range">${expected}</p>`,
      )
    },
  )
})
