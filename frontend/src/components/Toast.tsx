import { Check, X } from 'lucide-react'
import { useEffect } from 'react'

const TOAST_MS = 4000

export interface ToastAction {
  label: string
  onClick: () => void
}

interface ToastProps {
  message: string
  onDismiss: () => void
  // e.g. "Undo". Clicking it runs onClick, then dismisses the toast.
  action?: ToastAction
  durationMs?: number
}

// A single, self-dismissing confirmation ("Deleted Nachtlicht."), optionally with one action
// (Undo). Announced politely to screen readers; the caller owns the message state and clears
// it via onDismiss.
export function Toast({ message, onDismiss, action, durationMs = TOAST_MS }: ToastProps) {
  useEffect(() => {
    const timeout = setTimeout(onDismiss, durationMs)
    return () => clearTimeout(timeout)
  }, [message, onDismiss, durationMs])

  return (
    <div
      role="status"
      className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2.5 rounded-md bg-brand px-4 py-3 text-[12px] font-semibold text-white shadow-card"
    >
      <Check size={15} aria-hidden="true" className="text-accent" />
      <span>{message}</span>
      {action && (
        <button
          type="button"
          onClick={() => {
            action.onClick()
            onDismiss()
          }}
          className="rounded-sm px-1.5 py-0.5 font-bold text-accent underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {action.label}
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="ml-1 grid h-6 w-6 place-items-center rounded-full text-white/80 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  )
}
