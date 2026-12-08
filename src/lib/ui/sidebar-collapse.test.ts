import { describe, expect, it } from "vitest";
import {
  SIDEBAR_COLLAPSED_KEY,
  readSidebarCollapsed,
  writeSidebarCollapsed,
} from "./sidebar-collapse";

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

describe("sidebar collapse preference", () => {
  it("defaults to expanded when nothing is stored", () => {
    expect(readSidebarCollapsed(memoryStore())).toBe(false);
  });

  it("round-trips collapsed and expanded", () => {
    const store = memoryStore();
    writeSidebarCollapsed(true, store);
    expect(store.data.get(SIDEBAR_COLLAPSED_KEY)).toBe("1");
    expect(readSidebarCollapsed(store)).toBe(true);
    writeSidebarCollapsed(false, store);
    expect(readSidebarCollapsed(store)).toBe(false);
  });

  it("treats unknown values as expanded", () => {
    const store = memoryStore();
    store.setItem(SIDEBAR_COLLAPSED_KEY, "yes");
    expect(readSidebarCollapsed(store)).toBe(false);
  });

  it("falls back to expanded when storage is missing or throws", () => {
    expect(readSidebarCollapsed(null)).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readSidebarCollapsed(broken)).toBe(false);
    expect(() => writeSidebarCollapsed(true, broken)).not.toThrow();
  });
});
