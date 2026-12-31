import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAllStoredDrafts,
  clearStoredDraft,
  fingerprint,
  readStoredDraft,
  sweepStoredDrafts,
  writeStoredDraft,
} from "@/lib/client/stored-draft";

// Plain Node: give the helper a minimal in-memory localStorage.
class MemoryStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

let store: MemoryStorage;
beforeEach(() => {
  store = new MemoryStorage();
  vi.stubGlobal("window", { localStorage: store });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("stored drafts", () => {
  it("keeps and returns a value, then clears it", () => {
    writeStoredDraft("decision:v1", "Please shorten the scope");
    expect(readStoredDraft<string>("decision:v1")).toBe("Please shorten the scope");
    clearStoredDraft("decision:v1");
    expect(readStoredDraft("decision:v1")).toBeNull();
  });

  it("drops values older than 7 days", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
    writeStoredDraft("outcome:p1", { note: "x" });
    vi.setSystemTime(new Date("2027-01-08T00:00:01Z"));
    expect(readStoredDraft("outcome:p1")).toBeNull();
  });

  it("ignores broken entries instead of throwing", () => {
    store.setItem("draft:v1:bad", "{not json");
    expect(readStoredDraft("bad")).toBeNull();
  });

  it("sweeps expired and broken entries but keeps fresh ones and other keys", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
    writeStoredDraft("old", "a");
    vi.setSystemTime(new Date("2027-01-09T00:00:00Z"));
    writeStoredDraft("fresh", "b");
    store.setItem("draft:v1:broken", "nope");
    store.setItem("unrelated", "keep");
    sweepStoredDrafts();
    expect(store.getItem("draft:v1:old")).toBeNull();
    expect(store.getItem("draft:v1:broken")).toBeNull();
    expect(readStoredDraft("fresh")).toBe("b");
    expect(store.getItem("unrelated")).toBe("keep");
  });

  it("wipes every draft and intake backup on sign-out, nothing else", () => {
    writeStoredDraft("invite", { email: "a@invented.example" });
    store.setItem("proposal-intake-backup:p1", "{}");
    store.setItem("unrelated", "keep");
    clearAllStoredDrafts();
    expect(store.length).toBe(1);
    expect(store.getItem("unrelated")).toBe("keep");
  });

  it("keeps working when storage is blocked", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("blocked");
      },
    });
    expect(() => writeStoredDraft("k", "v")).not.toThrow();
    expect(readStoredDraft("k")).toBeNull();
    expect(() => clearAllStoredDrafts()).not.toThrow();
  });
});

describe("fingerprint", () => {
  it("is stable for the same value and changes when the value changes", () => {
    const a = { items: [{ service: "Design", min: 1000 }], max: 1500 };
    expect(fingerprint(a)).toBe(fingerprint(structuredClone(a)));
    expect(fingerprint(a)).not.toBe(fingerprint({ ...a, max: 1600 }));
  });
});
