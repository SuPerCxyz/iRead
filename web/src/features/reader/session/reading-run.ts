import { createContext } from "react"

// 路由持有本次打开标识，离线授权切换引起的阅读器重挂载沿用同一个标识。
export const ReadingRunContext = createContext<string | undefined>(undefined)
