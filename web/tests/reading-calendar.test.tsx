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
})
