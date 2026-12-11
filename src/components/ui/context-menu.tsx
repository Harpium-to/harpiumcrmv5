"use client"

import * as React from "react"
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu"

import { cn } from "@/lib/utils"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"

// ------------------------------------------------------------
// Right-click menu: the same look as the dropdown menus, opened where
// the pointer is. Most screens use `ItemContextMenu` below, which takes
// a plain list of actions; the primitives are here for anything else.
// ------------------------------------------------------------

function ContextMenu({ ...props }: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />
}

function ContextMenuTrigger({ className, ...props }: ContextMenuPrimitive.Trigger.Props) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      className={cn("contents", className)}
      {...props}
    />
  )
}

function ContextMenuContent({ className, ...props }: ContextMenuPrimitive.Popup.Props) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner className="isolate z-[70] outline-none">
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          className={cn(
            "z-[70] max-h-(--available-height) min-w-44 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
          {...props}
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  )
}

export type ContextAction =
  | {
      label: string
      icon?: React.ComponentType<{ className?: string }>
      onSelect: () => void
      destructive?: boolean
      disabled?: boolean
    }
  | "separator"
  | null
  | false
  | undefined

/**
 * Wraps one item (a row, a card, an event) so a right-click opens its
 * actions. Falsy entries are dropped, so callers can write
 * `canEdit && { … }`. With no action left, renders the item as is.
 */
function ItemContextMenu({
  actions,
  children,
  className,
}: {
  actions: ContextAction[]
  children: React.ReactNode
  /** On the trigger wrapper; it is `display: contents` by default. */
  className?: string
}) {
  const list = actions.filter(Boolean) as Exclude<ContextAction, null | false | undefined>[]
  // No separator at either end or twice in a row.
  const clean = list.filter(
    (a, i) =>
      a !== "separator" ||
      (i > 0 && i < list.length - 1 && list[i - 1] !== "separator"),
  )
  if (!clean.some((a) => a !== "separator")) return <>{children}</>
  return (
    <ContextMenu>
      <ContextMenuTrigger className={className}>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        {clean.map((a, i) =>
          a === "separator" ? (
            <DropdownMenuSeparator key={`sep-${i}`} />
          ) : (
            <DropdownMenuItem
              key={a.label}
              variant={a.destructive ? "destructive" : "default"}
              disabled={a.disabled}
              onClick={a.onSelect}
            >
              {a.icon ? <a.icon /> : null}
              {a.label}
            </DropdownMenuItem>
          ),
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

export { ContextMenu, ContextMenuTrigger, ContextMenuContent, ItemContextMenu }
