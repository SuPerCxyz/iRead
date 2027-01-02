import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ReadingCalendar } from "../src/features/reading/components/reading-calendar"

function monthLabels(markup: string): string[] {
  return [...markup.matchAll(/class="iread-home-streak__month"[^>]*>([^<]*)</g)]
    .map((match) => match[1])
    .filter((label) => label.length > 0)
}

describe("ReadingCalendar", () => {
  it("renders natural weeks through today before measuring the container", () => {
    const markup = renderToStaticMarkup(
      <ReadingCalendar today="2026-12-31" />,
    )
    expect(markup).toContain(
      '<div class="iread-home-streak" data-weeks="13">',
    )
    expect(markup).toContain("iread-home-streak__calendar--columns")
    expect(markup).not.toContain("iread-home-streak__month-range")
    expect(markup).not.toContain("iread-home-streak__rows")
    expect(markup).toContain('aria-label="最近 13 周阅读情况"')
    expect(markup.match(/data-home-streak-day=/g) ?? []).toHaveLength(88)
    expect(markup).toContain('data-home-streak-day="2026-10-05"')
    expect(markup).toContain('data-home-streak-day="2026-12-31"')
    expect(markup).not.toContain('data-home-streak-day="2026-10-04"')
    expect(markup).not.toContain('data-home-streak-day="2027-01-01"')
    expect(
      markup.match(/class="iread-home-streak__placeholder"/g)?.length ?? 0,
    ).toBe(3)
    for (const label of ["一", "三", "五", "日"]) {
      expect(markup).toContain(
        `<span class="iread-home-streak__weekday" aria-hidden="true">${label}</span>`,
      )
    }
  })

  it("labels each month at its first visible week", () => {
    expect(monthLabels(renderToStaticMarkup(
      <ReadingCalendar today="2026-12-31" />,
    ))).toEqual(["10月", "11月", "12月"])
    expect(monthLabels(renderToStaticMarkup(
      <ReadingCalendar today="2025-01-02" />,
    ))).toEqual(["10月", "11月", "12月", "1月"])
  })

  it("omits a partial first month when the next month starts one column later", () => {
    expect(monthLabels(renderToStaticMarkup(
      <ReadingCalendar today="2026-12-14" />,
    ))).toEqual(["10月", "11月", "12月"])
  })

  it("keeps the last month label inside the grid", () => {
    const markup = renderToStaticMarkup(
      <ReadingCalendar today="2025-01-02" />,
    )
    expect(markup).toMatch(
      /class="iread-home-streak__month" data-align="end"[^>]*>1月</,
    )
  })
})
