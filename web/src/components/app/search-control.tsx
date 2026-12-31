import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react"
import { Popover } from "radix-ui"
import { useId, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useInstalledPwa } from "@/pwa/install-mode"

type SearchPanel = {
  label: string
  onOpenChange?: (open: boolean) => void
} & ({
  kind: "filters"
  activeCount: number
  renderFields: (close: () => void) => ReactNode
} | {
  kind: "picker"
  showLabel?: boolean
  selectedLabel: string
  selectedValue: string
  choices: Array<{ value: string; label: string }>
  emptyLabel: string
  onSelect: (value: string) => void
})

interface SearchControlProps {
  value: string
  onValueChange: (value: string) => void
  onClear?: () => void
  clearLabel?: string
  onSubmit?: () => void
  inputRef?: RefObject<HTMLInputElement | null>
  inputProps: Omit<ComponentProps<typeof Input>, "type" | "value" | "defaultValue" | "onChange" | "ref"> & {
    "aria-label": string
    [attribute: `data-${string}`]: string | boolean | undefined
  }
  panel?: SearchPanel
  searchPopup?: { open: boolean; onOpenChange: (open: boolean) => void }
}

function SearchPopover({ label, trigger, open, onOpenChange, children, align = "end", inputRef, onKeyDown }: {
  label: string
  trigger: ReactElement
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
  align?: "start" | "end"
  inputRef?: RefObject<HTMLInputElement | null>
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void
}) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="iread-search-control__popover" aria-label={label} align={align}
          sideOffset={6} collisionPadding={12} onKeyDown={onKeyDown}
          onInteractOutside={event => {
            // 更改搜索范围的按钮继续操作当前输入框，保留弹层与键盘焦点。
            const control = event.target instanceof Element ? event.target.closest("[aria-controls]") : null
            if (inputRef?.current?.id && control?.getAttribute("aria-controls") === inputRef.current.id) event.preventDefault()
          }}
          onOpenAutoFocus={(event) => {
            if (inputRef?.current) {
              event.preventDefault()
              inputRef.current.focus()
            }
          }}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function focusChoice(event: KeyboardEvent<HTMLDivElement>) {
  if (event.nativeEvent.isComposing || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return
  const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-search-choice]"))
  if (options.length === 0) return
  const current = options.findIndex((option) => option === event.target)
  const next = event.key === "ArrowDown"
    ? (current + 1) % options.length
    : (current < 0 ? options.length - 1 : (current - 1 + options.length) % options.length)
  event.preventDefault()
  options[next]?.focus()
}

export function SearchControl({ value, onValueChange, onClear, clearLabel = "清除搜索", onSubmit,
  inputRef, inputProps, panel, searchPopup }: SearchControlProps) {
  const installed = useInstalledPwa()
  const ownRef = useRef<HTMLInputElement>(null)
  const ref = inputRef ?? ownRef
  const selectionId = useId()
  const [open, setOpen] = useState(false)
  const changeOpen = (next: boolean) => {
    setOpen(next)
    panel?.onOpenChange?.(next)
  }
  const { className, ...inputAttributes } = inputProps
  const field = (
    <div className="iread-search-control__field">
      <Search className="iread-search-control__icon" aria-hidden="true" />
      <Input {...inputAttributes} ref={ref} type="search" autoComplete="off" value={value}
        className={`iread-search-control__input${className ? ` ${className}` : ""}`}
        onChange={(event) => onValueChange(event.target.value)} />
      {value.length > 0 ? (
        <Button type="button" variant="ghost" size="icon-sm" className="iread-search-control__clear"
          aria-label={clearLabel} disabled={inputProps.disabled} onClick={() => {
            if (onClear) onClear()
            else onValueChange("")
            ref.current?.focus()
          }}>
          <X aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  )

  if (panel) {
    const picker = panel.kind === "picker"
    const compactSearch = picker ? undefined : searchPopup
    const iconTriggers = (installed && !(picker && panel.showLabel)) || compactSearch !== undefined
    const hasDescription = picker || panel.activeCount > 0
    const selection = picker ? <span id={selectionId} className="iread-search-control__selected"
      title={panel.selectedLabel}>{panel.selectedLabel}</span> : null
    return (
      <div className="iread-search-control" data-search-control={panel.kind} data-icon-triggers={iconTriggers || undefined}>
        {compactSearch ? <SearchPopover label={inputProps["aria-label"]} open={compactSearch.open}
          onOpenChange={compactSearch.onOpenChange} inputRef={ref}
          trigger={<Button type="button" variant="ghost" size="icon" className="iread-search-control__icon-trigger"
            aria-label={inputProps["aria-label"]} title={inputProps["aria-label"]}><Search aria-hidden="true" /></Button>}>
          {field}
        </SearchPopover> : !picker ? field : null}

        <SearchPopover label={panel.label} open={open} onOpenChange={changeOpen}
          align={picker ? "start" : "end"} inputRef={picker ? ref : undefined} onKeyDown={picker ? focusChoice : undefined}
          trigger={<Button type="button" variant={iconTriggers ? "ghost" : "outline"} size={iconTriggers ? "icon" : "default"}
            aria-label={panel.label} title={iconTriggers ? panel.label : undefined}
            aria-describedby={hasDescription ? selectionId : undefined} className="iread-search-control__panel-trigger"
            data-search-field-trigger={picker && !iconTriggers ? "true" : undefined}>
            {picker ? iconTriggers ? <Search aria-hidden="true" /> : <>{selection}<ChevronDown aria-hidden="true" /></> : <>
              <SlidersHorizontal aria-hidden="true" />{iconTriggers ? null : "筛选"}
              {panel.activeCount > 0 ? <span id={selectionId} className="iread-search-control__count">
                {panel.activeCount}<span className="iread-sr-only"> 项当前筛选</span>
              </span> : null}
            </>}
          </Button>}>
          {picker ? <>
            {field}
            {panel.choices.length > 0 ? <ul className="iread-search-control__choices">
              {panel.choices.map((choice) => (
                <li key={choice.value}>
                  <Button type="button" variant="ghost" data-search-choice
                    aria-pressed={panel.selectedValue === choice.value} onClick={() => {
                      panel.onSelect(choice.value)
                      changeOpen(false)
                    }}>{choice.label}</Button>
                </li>
              ))}
            </ul> : <p className="iread-search-control__empty" role="status">{panel.emptyLabel}</p>}
          </> : panel.renderFields(() => changeOpen(false))}
        </SearchPopover>
        {picker && iconTriggers ? selection : null}
      </div>
    )
  }

  return onSubmit ? (
    <form className="iread-search-control" data-search-control="input" onSubmit={(event) => {
      event.preventDefault()
      onSubmit()
    }}>
      {field}
      <Button type="submit" size={installed ? "icon" : "sm"} aria-label="搜索">
        {installed ? <Search aria-hidden="true" /> : "搜索"}
      </Button>
    </form>
  ) : <div className="iread-search-control" data-search-control="input">{field}</div>
}
