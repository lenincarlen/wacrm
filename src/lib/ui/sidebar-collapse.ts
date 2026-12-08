// Remembers whether the desktop sidebar is collapsed to icons only.
// Stored per browser in localStorage; any read/write failure (private
// mode, quota, SSR) falls back to the expanded default.

export const SIDEBAR_COLLAPSED_KEY = "wacrm.sidebarCollapsed";

type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

function defaultStore(): KeyValueStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readSidebarCollapsed(
  store: KeyValueStore | null = defaultStore(),
): boolean {
  try {
    return store?.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(
  collapsed: boolean,
  store: KeyValueStore | null = defaultStore(),
): void {
  try {
    store?.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // Preference is best-effort; the toggle still works for this session.
  }
}
