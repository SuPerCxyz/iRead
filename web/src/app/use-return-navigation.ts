import { useCallback } from "react"
import { useLocation, useNavigate } from "react-router-dom"

import { readSourceState, returnLabel } from "./navigation"

export function useReturnNavigation(fallback = "/library", { fallbackSourceOnly = false } = {}) {
  const location = useLocation()
  const navigate = useNavigate()
  const recorded = readSourceState(location.state)
  const source = fallbackSourceOnly && recorded?.from !== fallback ? null : recorded
  const target = source?.from ?? fallback
  const hasSource = source !== null

  const goBack = useCallback(() => {
    if (!hasSource) {
      // 无可用来源条目时替换当前条目，避免后退再次进入详情/阅读器。
      navigate(fallback, { replace: true })
      return
    }
    navigate(-1)
  }, [fallback, hasSource, navigate])

  return {
    goBack,
    label: returnLabel(target),
  }
}
