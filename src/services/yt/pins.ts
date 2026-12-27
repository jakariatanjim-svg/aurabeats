/**
 * Pinned video libraries — an AuraBeats-only feature (YouTube has no way to
 * pin playlists). Items are stable IDs: "later", "liked", "history", or
 * "pl:<playlistId>", plus a title so they can be shown without extra calls.
 * Stored per YouTube account on this device.
 */
import { storage } from "@/utils/storage";
import { ytSession } from "./session";

export type PinId = "later" | "liked" | "history" | `pl:${string}`;
export interface PinnedItem {
  id: PinId;
  title: string;
}

const key = () => `yt:pins:${ytSession()?.key ?? "anon"}`;
const listeners = new Set<() => void>();

const read = (): PinnedItem[] => {
  const saved = storage.get<PinnedItem[]>(key(), []);
  return Array.isArray(saved)
    ? saved.filter((x) => x && typeof x.id === "string" && typeof x.title === "string").slice(0, 12)
    : [];
};

let current: PinnedItem[] = read();
const emit = () => listeners.forEach((l) => l());

export function getPins(): PinnedItem[] {
  return current;
}

export function isPinned(id: PinId): boolean {
  return current.some((x) => x.id === id);
}

export function togglePin(id: PinId, title: string) {
  current = current.some((x) => x.id === id)
    ? current.filter((x) => x.id !== id)
    : [...current, { id, title }].slice(-12);
  storage.set(key(), current);
  emit();
}

export function subscribePins(f: () => void) {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** Reload when the signed-in account changes. */
export function refreshPins() {
  current = read();
  emit();
}

/**
 * Sidebar pins hand their target over to the library screen: tapping a pinned
 * playlist anywhere opens it directly, no tab hunting. The library consumes
 * the request on mount (or as soon as it appears, if it is already open).
 */
let pendingOpen: PinId | null = null;
const openListeners = new Set<() => void>();

export function requestPinOpen(id: PinId) {
  pendingOpen = id;
  openListeners.forEach((l) => l());
}
export function clearPinOpen() {
  pendingOpen = null;
}
export function getPinOpen(): PinId | null {
  return pendingOpen;
}
export function subscribePinOpen(f: () => void) {
  openListeners.add(f);
  return () => {
    openListeners.delete(f);
  };
}
