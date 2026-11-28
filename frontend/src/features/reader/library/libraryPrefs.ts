export type LibraryView = 'grid' | 'list'

export const LIBRARY_VIEW_STORAGE_KEY = 'lesebuddy.library.view'

// A per-browser convenience only: storage can be unavailable (private mode, blocked site
// data), so every access is guarded and the grid is the fallback.
export function readLibraryView(): LibraryView {
  try {
    return localStorage.getItem(LIBRARY_VIEW_STORAGE_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

export function writeLibraryView(view: LibraryView): void {
  try {
    localStorage.setItem(LIBRARY_VIEW_STORAGE_KEY, view)
  } catch {
    // Not remembered this time; the choice still applies for this visit.
  }
}
