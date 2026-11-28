import { ExternalLink, MoreHorizontal, Pencil, Play, Trash2 } from 'lucide-react'
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'

interface ItemActionsMenuProps {
  // Used in the button's accessible name: "Actions for Nachtlicht".
  title: string
  geniusUrl: string | null
  onOpen: () => void
  onRename: () => void
  onDelete: () => void
  // Extra classes for the trigger (e.g. reveal-on-hover positioning).
  className?: string
}

const itemClass =
  'flex w-full items-center gap-2.5 rounded-[8px] px-3 py-2 text-left text-[12px] font-semibold outline-none hover:bg-surface-mint focus-visible:bg-surface-mint'

/**
 * The ⋯ menu on a library item. Follows the menu-button pattern: Enter/Space/ArrowDown open
 * it and focus the first item, arrows move, Home/End jump, Escape closes and returns focus to
 * the button, Tab or a click outside closes it.
 */
export function ItemActionsMenu({
  title,
  geniusUrl,
  onOpen,
  onRename,
  onDelete,
  className = '',
}: ItemActionsMenuProps) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const items = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])

  useEffect(() => {
    if (!open) return
    items()[0]?.focus()
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function close(returnFocus: boolean) {
    setOpen(false)
    if (returnFocus) buttonRef.current?.focus()
  }

  function run(action: () => void) {
    close(false)
    action()
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const all = items()
    const index = all.indexOf(document.activeElement as HTMLElement)
    const focusAt = (next: number) => all[(next + all.length) % all.length]?.focus()
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusAt(index + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusAt(index - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusAt(all.length - 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'Tab') {
      close(false)
    }
  }

  function onButtonKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' && !open) {
      event.preventDefault()
      setOpen(true)
    }
  }

  return (
    <div className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Actions for ${title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={onButtonKeyDown}
        className="grid h-8 w-8 place-items-center rounded-full border border-line bg-white/95 text-ink shadow-sm transition hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
      >
        <MoreHorizontal size={16} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`Actions for ${title}`}
          onKeyDown={onMenuKeyDown}
          className="absolute right-0 top-[calc(100%+6px)] z-30 w-48 rounded-md border border-line bg-white p-1.5 shadow-card"
        >
          <MenuButton icon={<Play size={14} />} onClick={() => run(onOpen)}>
            Open
          </MenuButton>
          <MenuButton icon={<Pencil size={14} />} onClick={() => run(onRename)}>
            Rename
          </MenuButton>
          {geniusUrl && (
            <a
              role="menuitem"
              tabIndex={-1}
              href={geniusUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => close(false)}
              className={`${itemClass} text-ink`}
            >
              <ExternalLink size={14} aria-hidden="true" /> Open on Genius
            </a>
          )}
          <div role="separator" className="my-1 h-px bg-line" />
          <MenuButton icon={<Trash2 size={14} />} onClick={() => run(onDelete)} danger>
            Delete
          </MenuButton>
        </div>
      )}
    </div>
  )
}

function MenuButton({
  icon,
  onClick,
  danger = false,
  children,
}: {
  icon: ReactNode
  onClick: () => void
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      onClick={onClick}
      className={`${itemClass} ${danger ? 'text-danger' : 'text-ink'}`}
    >
      <span aria-hidden="true">{icon}</span>
      {children}
    </button>
  )
}
