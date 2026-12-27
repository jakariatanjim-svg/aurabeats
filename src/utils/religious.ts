/**
 * Content filter — keeps recitations and devotional audio of faiths other
 * than Islam out of the feeds that surface content on their own (Discover,
 * YouTube home). Search never filters: anything a user deliberately looks up
 * still comes through. The switch lives in Settings → Content and is on by
 * default; Quran recitations, nasheeds, naats and hamds are never matched.
 */
import { useSyncExternalStore } from "react";
import { storage } from "@/utils/storage";

const KEY = "content:hideOtherReligious";

let enabled = storage.get<boolean>(KEY, true);
const listeners = new Set<() => void>();

function subscribe(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

export function useReligiousFilter(): boolean {
  return useSyncExternalStore(subscribe, () => enabled, () => enabled);
}

export function setReligiousFilter(on: boolean) {
  if (on === enabled) return;
  enabled = on;
  storage.set(KEY, on);
  listeners.forEach((l) => l());
}

/**
 * Recitation and devotional keywords of faiths other than Islam. Word-boundary
 * matching keeps near-misses safe ("christ" never fires inside "christmas",
 * "arti" never fires inside "artist"). Muslim terms — quran, tilawat, surah,
 * nasheed, naat, hamd, allah — are deliberately absent, so Islamic religious
 * content keeps surfacing in the feeds.
 */
const HIDDEN = [
  // Hindu scripture and devotional audio
  "gita", "geeta", "bhagavad", "bhagavat", "mahabharat", "ramayan", "ramayana",
  "ramcharitmanas", "hanuman", "chalisa", "bajrang", "mahadev", "shiv", "shiva",
  "shankar", "krishna", "kanhaiya", "radha", "gopal", "gopala", "vishnu",
  "narayan", "laxmi", "lakshmi", "durga", "saraswati", "parvati", "ganesh",
  "ganesha", "ganpati", "aarti", "arti", "stotra", "stuti", "bhajan", "kirtan",
  "puran", "purana", "upanishad", "veda", "shlok", "shloka", "mantra",
  "shri ram", "ram bhajan", "sita ram", "ram siya", "jai shree ram", "jai shri ram",
  "om jai", "hare krishna", "hare ram",
  // Christian
  "bible", "gospel", "hymn", "hymnal", "jesus", "christ", "yeshua", "psalm", "rosary",
  // Sikh
  "gurbani", "granth", "nitnem", "janamsakhi", "sehaj path", "akhand path",
  // Jewish
  "torah", "tanakh", "shema", "synagogue",
];

const MATCHERS = HIDDEN.map(
  (word) => new RegExp(`(^|[^\\p{L}])${word}($|[^\\p{L}])`, "u"),
);

/**
 * True when an item should stay out of the self-serving feeds. Feed callers
 * pass the fields they have — a title and, when present, the channel name.
 */
export function hidesOtherReligious(...parts: (string | undefined)[]): boolean {
  if (!enabled) return false;
  const text = parts.filter(Boolean).join(" ").toLowerCase();
  if (!text) return false;
  return MATCHERS.some((re) => re.test(text));
}
