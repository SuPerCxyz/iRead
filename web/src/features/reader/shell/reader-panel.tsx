import { useReaderViewport } from "../use-reader-viewport"
import { useLayoutEffect, useRef } from "react"
import type { ReactNode, RefObject } from "react"
import { Pin, PinOff, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { useInstalledPwa } from "@/pwa/install-mode"
import { useMobileReader } from "./use-mobile-tools"

import type { ReaderPanelId } from "../session/reader-session"

interface ReaderPanelFrameProps {
  kind: ReaderPanelId
  open: boolean
  mobile: boolean
  sidebar?: "left" | "right"
  pin?: { pinned: boolean; onToggle: () => void }
  title: string
  description: string
  /** 触发按钮：关闭、取消或 Esc 时恢复焦点。 */
  restoreFocusRef: RefObject<HTMLElement | null>
  /** 仅在成功定位时设置，关闭后转入正文。 */
  closeFocusRef?: RefObject<HTMLElement | null>
  onOpenChange: (open: boolean) => void
  children: ReactNode
}

/**
 * 桌面 Sheet / 手机 Drawer 的共享面板框架。
 * 标题、说明、初始焦点、焦点约束、Esc 与关闭后回到触发点由官方组件承担。
 */
export function ReaderPanelFrame({
  kind,
  open,
  mobile,
  sidebar,
  pin,
  title,
  description,
  restoreFocusRef,
  closeFocusRef,
  onOpenChange,
  children,
}: ReaderPanelFrameProps) {
  const contentRef = useRef<HTMLDivElement | null>(null)
  useReaderViewport(contentRef, mobile && open)
  const placement = useRef(sidebar)
  const installed = useInstalledPwa()
  const isMobile = useMobileReader()
  const mobilePwaSettings = installed && mobile && isMobile && kind === "settings"

  useLayoutEffect(() => {
    placement.current = sidebar
    if (sidebar && open) {
      const content = contentRef.current
      const target = content?.querySelector<HTMLElement>("[data-reader-panel-focus]") ?? content
      target?.focus({ preventScroll: true })
    }
  }, [open, sidebar])

  const handleOpenChange = (next: boolean) => {
    onOpenChange(next)
  }

  const handleCloseAutoFocus = (event: Event) => {
    event.preventDefault()

    const stage = closeFocusRef?.current
    if (closeFocusRef) closeFocusRef.current = null
    const focusedPanel = document.activeElement?.closest<HTMLElement>("[data-reader-panel]")
    if (placement.current || (focusedPanel && focusedPanel.dataset.readerPanel !== kind)) return
    if (stage?.isConnected) {
      const retry = stage.querySelector<HTMLElement>("[data-reader-chapter-failure] button")
      ;(retry ?? stage).focus({ preventScroll: true })
      return
    }
    const target = restoreFocusRef.current
    if (target?.isConnected) target.focus({ preventScroll: true })
  }

  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault()
    window.requestAnimationFrame(() => {
      const target = contentRef.current?.querySelector<HTMLElement>(
        "[data-reader-panel-focus]",
      )
      target?.focus()
    })
  }

  const header = (
    <>
      <div className="iread-reader-panel__heading">
        <div className="iread-reader-panel__heading-text">
          {sidebar ? (
            <>
              <h2 className="iread-reader-panel__sidebar-title">{title}</h2>
              <p className="iread-sr-only">{description}</p>
            </>
          ) : mobile ? (
            <>
              <DrawerTitle>{title}</DrawerTitle>
              <DrawerDescription className={kind === "settings" ? "iread-sr-only" : undefined}>{description}</DrawerDescription>
            </>
          ) : (
            <>
              <SheetTitle>{title}</SheetTitle>
              <SheetDescription className={kind === "settings" ? "iread-sr-only" : undefined}>{description}</SheetDescription>
            </>
          )}
        </div>
        <div className="iread-reader-panel__heading-actions">
          {pin ? <Button type="button" variant={pin.pinned ? "secondary" : "ghost"} size="icon-sm"
            aria-label={pin.pinned ? "取消固定目录" : "固定目录"} aria-pressed={pin.pinned}
            title={pin.pinned ? "取消固定目录" : "固定目录"} onClick={pin.onToggle}>
            {pin.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
          </Button> : null}
          <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭面板"
            onClick={() => handleOpenChange(false)}>
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>
    </>
  )

  if (sidebar) {
    if (!open) return null
    return (
      <div ref={contentRef} className="iread-reader-panel iread-reader-panel--sidebar"
        role={sidebar === "left" ? "complementary" : "dialog"} aria-label={title} tabIndex={-1}
        data-reader-panel={kind} data-reader-sidebar={sidebar} data-reader-toc-pinned={pin?.pinned || undefined}>
        <div className="iread-reader-panel__header">{header}</div>
        <div className="iread-reader-panel__body">{children}</div>
      </div>
    )
  }

  if (mobile) {
    return (
      <Drawer open={open} onOpenChange={handleOpenChange} direction="bottom">
        <DrawerContent
          ref={contentRef}
          className="iread-reader-panel iread-reader-panel--drawer"
          data-reader-panel={kind}
          data-reader-pwa-settings={mobilePwaSettings || undefined}
          onOpenAutoFocus={handleOpenAutoFocus}
          onCloseAutoFocus={handleCloseAutoFocus}
        >
          <DrawerHeader className="iread-reader-panel__header">
            {header}
          </DrawerHeader>
          <div className="iread-reader-panel__body">{children}</div>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent
        ref={contentRef}
        side="right"
        showCloseButton={false}
        className="iread-reader-panel iread-reader-panel--sheet"
        data-reader-panel={kind}
        onOpenAutoFocus={handleOpenAutoFocus}
        onCloseAutoFocus={handleCloseAutoFocus}
      >
        <SheetHeader className="iread-reader-panel__header">{header}</SheetHeader>
        <div className="iread-reader-panel__body">{children}</div>
      </SheetContent>
    </Sheet>
  )
}
