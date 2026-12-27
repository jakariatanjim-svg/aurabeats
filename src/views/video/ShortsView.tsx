/**
 * Shorts: full-height vertical videos, one per screen. Swipe / scroll /
 * mouse wheel / ↑ ↓ for the next or previous one; ← → seek inside it.
 * Phones: full screen above the bottom bar, like the YouTube app.
 * Computers: a centered vertical player with the buttons beside it.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Bookmark, ChevronDown, ChevronUp, Eye, EyeOff, Heart, Maximize, MessageSquare, Minimize, Pause, Play, RotateCcw, RotateCw, MoreVertical, Share2, Subtitles, Volume1, Volume2, VolumeX } from "lucide-react";
import { cn } from "@/utils/cn";
import { formatCount } from "@/utils/format";
import { usePlayer } from "@/hooks/usePlayer";
import { isNative } from "@/services/video/net";
import { playerScreen } from "@/services/playerScreen";
import { getVideo, getVideoMeta } from "@/services/video/api";
import { ShareSheet, shareNative } from "@/components/ShareSheet";
import { ShortsSource, takeShortsStart, type ShortItem } from "@/services/yt/shorts";
import { getPlayerExtras, getWatchExtras, watchExtrasAvailable } from "@/services/yt/watch";
import { setVideoExtras } from "@/components/video/videoExtras";
import { SeekPreview } from "@/components/video/SeekPreview";
import { SaveSheet } from "@/components/video/YtActions";
import { OpenIn } from "@/components/OpenIn";
import { storage } from "@/utils/storage";
import { shortsFull } from "@/utils/shortsFull";
import { likedNow, loadLike, setLiked, subscribeLikes } from "@/services/yt/library";
import { useYtSession } from "@/services/yt/session";
import { dropYtLists } from "@/hooks/useYtPaged";
import { videoLibrary } from "@/hooks/useVideoLibrary";
import { dock } from "@/components/video/dock";
import { watchLayer } from "@/components/video/watchLayer";
import { EmbedShort, NativeShort, type ShortHandle } from "@/components/video/ShortPlayers";
import { CommentsSheet } from "@/components/video/Comments";
import { ShortMenu } from "./ShortMenu";
import { heldTooSoon } from "@/utils/keyRepeat";
import { FollowButton } from "@/components/video/YtActions";
import { Avatar } from "@/components/video/VideoCards";
import { Spinner } from "@/components/ui";
import { EmptyState } from "@/components/states";
import { routeToPath } from "@/routes";

function useWide() {
  const q = "(min-width: 768px)";
  const [ok, setOk] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setOk(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return ok;
}

export function ShortsView() {
  const wide = useWide();
  const { isPlaying, pause } = usePlayer();
  const [items, setItems] = useState<ShortItem[]>([]);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(() => storage.get<number>("shorts:volume", 1));
  // YouTube's Clear screen: one tap hides every overlay, another brings them
  // back; paging is blocked while the screen is clear.
  const [clearScreen, setClearScreen] = useState(false);
  // The player belongs to the last settled Short and only moves when a
  // swipe settles elsewhere: aborting a swipe mid-gesture resumes the
  // current Short instantly instead of reloading it, and the playing
  // Short is not cut off while the next one is still sliding in.
  const [shown, setShown] = useState(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => storage.set("shorts:volume", volume), [volume]);
  const src = useRef<ShortsSource | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const handle = useRef<ShortHandle>(null);
  const [seekFx, setSeekFx] = useState<{ side: "l" | "r"; secs: number; key: number } | null>(null);

  // computers: real full screen, like a video's — the browser bars and the
  // taskbar go away, the side menu folds to its slim rail (a click opens it),
  // the top bar hides and the Short gets the whole screen. The button, F or
  // a double-click switch it; Esc only leaves it.
  const [full, setFull] = useState(false);
  const fullRef = useRef(false);
  fullRef.current = full;
  const toggleFull = useCallback(() => {
    const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
    const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    if (fullRef.current) {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      else if (doc.webkitFullscreenElement) doc.webkitExitFullscreen?.();
      setFull(false);
      return;
    }
    if (root.requestFullscreen) void root.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
    else root.webkitRequestFullscreen?.();
    setFull(true);
  }, []);
  useEffect(() => {
    // leaving the browser's full screen (Esc, F11, the browser's own button) ends ours too
    const on = () => {
      const active = !!document.fullscreenElement;
      playerScreen.setImmersive(active);
      if (!active) setFull(false);
    };
    document.addEventListener("fullscreenchange", on);
    document.addEventListener("webkitfullscreenchange", on);
    return () => {
      document.removeEventListener("fullscreenchange", on);
      document.removeEventListener("webkitfullscreenchange", on);
      playerScreen.setImmersive(false);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      shortsFull.set(false);
    };
  }, []);
  useEffect(() => shortsFull.set(wide && full), [wide, full]);
  // keep the same Short in view when the size changes
  useEffect(() => {
    const el = box.current;
    if (el) requestAnimationFrame(() => (el.scrollTop = active * el.clientHeight));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full]);

  // one video at a time: the music and any other video stop
  useEffect(() => {
    if (isPlaying) pause();
    if (isNative) watchLayer.close();
    else dock.close();
    // only on opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMore = useCallback(async () => {
    if (!src.current || busy || ended) return;
    setBusy(true);
    const got = await src.current.more().catch(() => [] as ShortItem[]);
    setItems((cur) => {
      const ids = new Set(cur.map((s) => s.id));
      return [...cur, ...got.filter((s) => !ids.has(s.id) && !unwanted(s))];
    });
    if (!got.length) setEnded(true);
    setBusy(false);
  }, [busy, ended]);

  useEffect(() => {
    const start = takeShortsStart();
    // opened from a /shorts/<id> address (a copied link): start with that one
    const fromUrl = /^\/shorts\/([\w-]{11})/.exec(window.location.pathname)?.[1];
    src.current = new ShortsSource(start ? start.list.slice(start.index) : fromUrl ? [{ id: fromUrl }] : undefined);
    void loadMore();
    // first page only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (items.length && active >= items.length - 3) void loadMore();
  }, [active, items.length, loadMore]);

  // the address shows the Short playing (youtube.com/shorts/<id> form), so
  // copying it from the address bar gives a working link, like a video's
  const activeId = items[active]?.id;
  useEffect(() => {
    if (!activeId) return;
    const path = `/shorts/${activeId}`;
    if (window.location.pathname !== path) history.replaceState(history.state, "", path);
  }, [activeId]);

  // "Not interested" / "Don't recommend this channel": out of the list now
  // and kept out later (remembered on this device)
  const skip = useCallback((id: string, channel?: string) => {
    hideShort(id, channel);
    setItems((cur) => cur.filter((x) => x.id !== id && !(channel && x.authorId === channel)));
  }, []);

  const go = useCallback((dir: 1 | -1) => {
    if (clearScreen) return;
    const el = box.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollTop + dir * el.clientHeight, behavior: "smooth" });
  }, [clearScreen]);

  const onScroll = () => {
    const el = box.current;
    if (!el || !el.clientHeight) return;
    const i = Math.round(el.scrollTop / el.clientHeight);
    if (i !== active) {
      setActive(i);
      setSeekFx(null);
    }
    // The next clip's player takes over only after the swipe settles;
    // until then the previous player stays mounted and playing, so a
    // swipe that turns back never reloads the current Short.
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setShown(i), 90);
  };
  useEffect(() => () => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
  }, []);

  // seeking adds up on repeated / held presses (5 → 10 → 15 s)
  const seek = useCallback((step: number) => {
    handle.current?.seekBy(step);
    const now = Date.now();
    const side = step < 0 ? "l" : "r";
    setSeekFx((f) => ({ side, secs: f && f.side === side && now - f.key < 1000 ? f.secs + Math.abs(step) : Math.abs(step), key: now }));
  }, []);
  useEffect(() => {
    if (!seekFx) return;
    const t = setTimeout(() => setSeekFx(null), 700);
    return () => clearTimeout(t);
  }, [seekFx]);

  // keyboard: ↑ ↓ change the Short, ← → seek, Space / K pause, M mute.
  // Capture phase, so the music shortcuts underneath don't also react.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // a video page on top (app) or an open dialog / sheet owns the keys
      if (watchLayer.get().mode === "full" || document.querySelector("[role=dialog]")) return;
      const k = e.key.toLowerCase();
      if (["arrowleft", "arrowright", "j", "l"].includes(k) && heldTooSoon(e)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (k === "c") setClearScreen((x) => !x);
      else if (k === "arrowdown") go(1);
      else if (k === "arrowup") go(-1);
      else if (k === "arrowleft") seek(-5);
      else if (k === "arrowright") seek(5);
      else if (k === "j") seek(-10);
      else if (k === "l") seek(10);
      else if (k === " " || k === "k") handle.current?.toggle();
      else if (k === "m") setMuted((m) => !m);
      else if (k === "f" && wide) toggleFull();
      else if (k === "escape" && full && !document.fullscreenElement) setFull(false);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [go, seek, wide, full, toggleFull]);

  // mouse wheel / touchpad: exactly one Short per gesture
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const now = Date.now();
      if (Math.abs(e.deltaY) < 12 || now - last < 450) return;
      last = now;
      go(e.deltaY > 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [go]);

  const view = (
    <div
      className={cn(
        wide && full
          ? "relative mx-auto h-[calc(100dvh-4rem)] w-full"
          : wide
            ? "relative mx-auto h-[calc(100dvh-8.5rem)] w-full"
            : "fixed inset-x-0 top-0 bottom-[calc(var(--sa-bottom)+4.95rem)] z-40 bg-black",
      )}
    >
      <div ref={box} onScroll={onScroll} className="h-full snap-y snap-mandatory overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((s, i) =>
          // Only the playing Short and its neighbours are real slides;
          // the rest are empty full-height placeholders. Rendering
          // every slide meant every thumbnail (and every button row)
          // loaded at once — wasted network, CPU and phone heat.
          Math.abs(i - active) <= 1 || i === shown ? (
          <Slide
            key={s.id}
            s={s}
            wide={wide}
            full={wide && full}
            onFull={toggleFull}
            active={i === active}
            near={Math.abs(i - active) <= 1}
            prefetch={i === active + 1}
            muted={muted}
            setMuted={setMuted}
            volume={volume}
            setVolume={setVolume}
            onSkip={skip}
            clearScreen={clearScreen}
            setClearScreen={setClearScreen}
            play={i === shown}
            handle={i === shown ? handle : undefined}
            seekFx={i === active ? seekFx : null}
            onSeek={seek}
          />
          ) : (
            <section key={s.id} aria-hidden="true" className="h-full snap-start snap-always" />
          ),
        )}
        {!items.length && (busy || !ended) && (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        )}
        {!items.length && ended && !busy && (
          <div className="flex h-full items-center justify-center p-6">
            <EmptyState title="No Shorts right now" />
          </div>
        )}
      </div>

      {wide && !clearScreen && items.length > 0 && (
        <div className="absolute top-1/2 right-2 flex -translate-y-1/2 flex-col gap-3">
          <RoundBtn label="Previous Short" onClick={() => go(-1)} disabled={active === 0}>
            <ChevronUp className="h-6 w-6" />
          </RoundBtn>
          <RoundBtn label="Next Short" onClick={() => go(1)}>
            <ChevronDown className="h-6 w-6" />
          </RoundBtn>
        </div>
      )}
    </div>
  );
  // phones: over the whole screen (above the top bar, below the bottom bar)
  return wide ? view : createPortal(view, document.body);
}

const HIDDEN = "shorts:hidden";
const BLOCKED = "shorts:blockedChannels";
function hideShort(id: string, channel?: string) {
  storage.set(HIDDEN, [id, ...storage.get<string[]>(HIDDEN, []).filter((x) => x !== id)].slice(0, 500));
  if (channel) storage.set(BLOCKED, [channel, ...storage.get<string[]>(BLOCKED, []).filter((x) => x !== channel)].slice(0, 500));
}
const blockedChannel = (id?: string) => !!id && storage.get<string[]>(BLOCKED, []).includes(id);
const unwanted = (s: ShortItem) => storage.get<string[]>(HIDDEN, []).includes(s.id) || blockedChannel(s.authorId);

function RoundBtn({ label, onClick, disabled, dark, children }: { label: string; onClick: () => void; disabled?: boolean; dark?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-12 w-12 items-center justify-center rounded-full transition disabled:opacity-30",
        dark ? "bg-white/10 text-white hover:bg-white/20" : "bg-ink/[0.08] text-ink hover:bg-ink/15",
      )}
    >
      {children}
    </button>
  );
}

interface Meta {
  title?: string;
  author?: string;
  authorId?: string;
  authorAvatar?: string;
  likes?: number;
  commentsToken?: string;
  commentCount?: string;
  description?: string;
}

function useShortMeta(s: ShortItem, on: boolean, urgent: boolean): Meta {
  const [m, setM] = useState<Meta>({ title: s.title, author: s.author, authorId: s.authorId });
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const fill = (x: Meta) => alive && setM((cur) => ({ ...x, ...Object.fromEntries(Object.entries(cur).filter(([, v]) => v !== undefined && v !== "")) }));
    const run = () => {
      if (!alive) return;
      if (watchExtrasAvailable()) {
        getWatchExtras(s.id)
          .then((x) => fill({ title: x.title, author: x.author, authorId: x.authorId, authorAvatar: x.authorAvatar, likes: x.likes, commentsToken: x.commentsToken, commentCount: x.commentCount, description: x.description }))
          .catch(() => getVideoMeta(s.id).then((x) => fill({ title: x.title, author: x.author })).catch(() => {}));
      } else {
        getVideoMeta(s.id)
          .then((x) => fill({ title: x.title, author: x.author, authorId: x.authorId }))
          .catch(() => {});
      }
    };
    // a neighbour's details wait for idle time: fetching them right away
    // competed with the Short that is actually playing
    let idle = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (urgent) run();
    else if ("requestIdleCallback" in window) idle = window.requestIdleCallback(run, { timeout: 2500 });
    else timer = setTimeout(run, 1000);
    return () => {
      alive = false;
      if (idle) cancelIdleCallback(idle);
      if (timer) clearTimeout(timer);
    };
  }, [s.id, on, urgent]);
  return m;
}

function Slide({
  s,
  wide,
  full,
  onFull,
  active,
  near,
  prefetch,
  muted,
  setMuted,
  volume,
  setVolume,
  onSkip,
  clearScreen,
  setClearScreen,
  play,
  handle,
  seekFx,
  onSeek,
}: {
  s: ShortItem;
  wide: boolean;
  full: boolean;
  onFull: () => void;
  active: boolean;
  near: boolean;
  prefetch: boolean;
  muted: boolean;
  setMuted: (m: boolean) => void;
  volume: number;
  setVolume: (v: number) => void;
  onSkip: (id: string, channel?: string) => void;
  clearScreen: boolean;
  setClearScreen: (v: boolean) => void;
  /** this slide owns the player (last settled Short) */
  play: boolean;
  handle?: React.RefObject<ShortHandle | null>;
  seekFx: { side: "l" | "r"; secs: number; key: number } | null;
  onSeek: (s: number) => void;
}) {
  const mounted = play;
  const meta = useShortMeta(s, near, active);
  // Warm only the NEXT Short's streams, and only in idle time: warming
  // every neighbour at once competed with the playing video for network
  // and CPU (the current Short stuttered, the phone heated). Data-saver
  // and slow connections skip warming entirely.
  useEffect(() => {
    if (!prefetch || !isNative) return;
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn?.saveData || /2g/.test(conn?.effectiveType ?? "")) return;
    let idle = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const warm = () => void getVideo(s.id).catch(() => {});
    if ("requestIdleCallback" in window) idle = window.requestIdleCallback(warm, { timeout: 3000 });
    else timer = setTimeout(warm, 800);
    return () => {
      if (idle) cancelIdleCallback(idle);
      if (timer) clearTimeout(timer);
    };
  }, [prefetch, s.id]);
  const [st, setSt] = useState({ playing: false, time: 0, duration: 0, failed: undefined as string | undefined });
  // the big pause-overlay buttons are for a Short that is actually paused —
  // before its first play they only flashed on every swipe while loading
  const [startedOnce, setStartedOnce] = useState(false);
  useEffect(() => {
    if (st.playing) setStartedOnce(true);
  }, [st.playing]);
  // the pause overlay waits a beat: a short buffering stall reports
  // "not playing" too, and flashing the overlay for it looks like the
  // video keeps pausing and playing on its own
  const [overlayReady, setOverlayReady] = useState(false);
  useEffect(() => {
    if (!mounted || !startedOnce || st.playing || st.failed) return;
    const t = setTimeout(() => setOverlayReady(true), 400);
    return () => {
      clearTimeout(t);
      setOverlayReady(false);
    };
  }, [mounted, startedOnce, st.playing, st.failed]);
  const [comments, setComments] = useState(false);
  const [flash, setFlash] = useState<{ icon: "play" | "pause"; key: number } | null>(null);
  const lastTap = useRef(0);
  const pointer = useRef("touch");
  const recorded = useRef(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!active) setMenu(null);
  }, [active]);

  // YouTube's 2× gesture: hold an edge of the screen for 2× while held;
  // swipe down during the hold to lock 2× for the rest of this Short.
  const [speed, setSpeed] = useState<"normal" | "hold" | "locked">("normal");
  const edge = useRef<{ timer?: ReturnType<typeof setTimeout>; y: number; moved: boolean } | null>(null);
  const skipTap = useRef(false);
  useEffect(() => {
    if (!active) setSpeed("normal");
  }, [active]);
  useEffect(() => {
    if (!mounted) return;
    handle?.current?.setRate(speed === "normal" ? 1 : 2);
  }, [speed, mounted, handle]);
  const startEdgeHold = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!active || clearScreen) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (x > 0.16 && x < 0.84) return;
    const h: { timer?: ReturnType<typeof setTimeout>; y: number; moved: boolean } = { y: e.clientY, moved: false };
    h.timer = setTimeout(() => {
      if (!h.moved) setSpeed((s) => (s === "locked" ? s : "hold"));
    }, 320);
    edge.current = h;
  };
  const moveEdgeHold = (e: React.PointerEvent<HTMLDivElement>) => {
    const h = edge.current;
    if (!h || h.moved || speed === "locked") return;
    if (h.y - e.clientY > 45) {
      h.moved = true;
      if (h.timer) clearTimeout(h.timer);
      setSpeed("locked");
      skipTap.current = true;
    }
  };
  const endEdgeHold = () => {
    const h = edge.current;
    if (!h) return;
    if (h.timer) clearTimeout(h.timer);
    if (speed === "hold") {
      setSpeed("normal");
      skipTap.current = true;
    }
    edge.current = null;
  };

  useEffect(() => {
    if (!active) setSt({ playing: false, time: 0, duration: 0, failed: undefined });
  }, [active]);

  // the little preview pictures over the progress line (when YouTube gives them)
  useEffect(() => {
    if (!active || !(isNative || watchExtrasAvailable())) return;
    let alive = true;
    getPlayerExtras(s.id)
      .then((x) => alive && x.storyboard && setVideoExtras(s.id, { storyboard: x.storyboard }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active, s.id]);

  // a channel you chose not to see: straight on to the next Short
  useEffect(() => {
    if (active && blockedChannel(meta.authorId)) onSkip(s.id, meta.authorId);
  }, [active, meta.authorId, s.id, onSkip]);

  // captions on / off (the CC button on the video)
  const [cc, setCc] = useState<string | null>(null);
  useEffect(() => setCc(null), [s.id]);
  const toggleCc = () => {
    const h = handle?.current;
    if (!h) return;
    if (cc) {
      h.setCaption(null);
      setCc(null);
      return;
    }
    const list = h.options().captions;
    const pick = list.find((c) => c.id.startsWith("en")) ?? list[0];
    if (pick) {
      h.setCaption(pick.id);
      setCc(pick.id);
    }
  };

  const session = useYtSession();
  const [saveOpen, setSaveOpen] = useState(false);
  const save = () => {
    if (session) setSaveOpen(true);
    else videoLibrary.toggleLater({ id: s.id, title: meta.title ?? "", author: meta.author ?? "", authorId: meta.authorId, duration: Math.round(st.duration), thumbnail: thumb(s) });
  };

  // never music and a Short at once: whichever started last keeps playing
  const { isPlaying: musicOn, pause: pauseMusic } = usePlayer();
  const was = useRef({ music: musicOn, short: false });
  useEffect(() => {
    const w = was.current;
    if (active && musicOn && !w.music && st.playing) handle?.current?.pause();
    else if (active && st.playing && !w.short && musicOn) pauseMusic();
    was.current = { music: musicOn, short: active && st.playing };
  }, [active, musicOn, st.playing, handle, pauseMusic]);

  // remember it in the watch history once it really played
  useEffect(() => {
    if (!active || recorded.current || st.time < 2 || !meta.title) return;
    recorded.current = true;
    videoLibrary.recordProgress({ id: s.id, title: meta.title, author: meta.author ?? "", authorId: meta.authorId, duration: Math.round(st.duration), thumbnail: thumb(s) }, st.time);
  }, [active, st.time, st.duration, meta, s]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 600);
    return () => clearTimeout(t);
  }, [flash]);

  const tap = (e: React.MouseEvent<HTMLDivElement>) => {
    if (clearScreen) {
      setClearScreen(false);
      return;
    }
    if (skipTap.current) {
      skipTap.current = false;
      return;
    }
    const now = Date.now();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    // double tap on the sides = ±10 s: phones only. A mouse click just pauses / plays.
    if (pointer.current !== "mouse" && now - lastTap.current < 300 && (x < 0.33 || x > 0.67)) {
      onSeek(x < 0.5 ? -10 : 10);
      lastTap.current = now;
      return;
    }
    lastTap.current = now;
    setFlash({ icon: st.playing ? "pause" : "play", key: now });
    handle?.current?.toggle();
  };

  const shareUrl = `https://www.youtube.com/shorts/${s.id}`;
  const [shareOpen, setShareOpen] = useState(false);
  // app: the phone's share sheet; website: our own pop-up
  const share = async () => {
    if (!(await shareNative({ title: meta.title, url: shareUrl }))) setShareOpen(true);
  };

  const Player = isNative ? NativeShort : EmbedShort;
  const progress = st.duration ? Math.min(1, st.time / st.duration) : 0;

  // Shorts are always 9:16 — never infer the shape from oEmbed (which returns
  // a 16:9 thumbnail for Shorts and made them look like normal videos).
  // Computers: a tall 9:16 card; phones: a 9:16 frame that covers the screen.
  // wide: the media box simply fills the 9:16 frame. (It used to also
  // carry the phone layout's centered-translate classes, which shifted
  // the filled box half out of the frame — only a corner of the video
  // showed, top-left, on the website.)
  const mediaStyle: React.CSSProperties = wide
    ? {}
    : {
        width: "max(100cqw, calc(100cqh * 9 / 16))",
        height: "max(100cqh, calc(100cqw * 16 / 9))",
      };
  const frameH = `min(calc(100cqh - 1rem), calc((100cqw - 26rem) * 16 / 9))`;

  const frame = (
    <div
      className={cn("group/frame relative overflow-hidden bg-black [container-type:size]", wide ? "aspect-[9/16] h-full w-full rounded-2xl" : "h-full w-full")}
    >
      <div className={wide ? "absolute inset-0" : "absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"} style={mediaStyle}>
        <img
          src={thumb(s)}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={(e) => {
            const img = e.currentTarget;
            if (!img.src.includes("hqdefault")) img.src = `https://i.ytimg.com/vi/${s.id}/hqdefault.jpg`;
            else if (!img.src.includes("mqdefault")) img.src = `https://i.ytimg.com/vi/${s.id}/mqdefault.jpg`;
          }}
          className={cn("absolute inset-0 h-full w-full object-cover", mounted && st.time > 0 && "opacity-0")}
        />
        {mounted && (
          <Player
            ref={handle}
            id={s.id}
            muted={muted}
            volume={volume}
            onState={(x) => setSt({ playing: x.playing, time: x.time, duration: x.duration, failed: x.failed })}
          />
        )}
      </div>
      {/* taps: pause / play, edge hold = 2×, side double tap = ±10 s */}
      <div
        className="absolute inset-0"
        onPointerDown={(e) => {
          pointer.current = e.pointerType;
          startEdgeHold(e);
        }}
        onPointerMove={moveEdgeHold}
        onPointerUp={endEdgeHold}
        onPointerCancel={endEdgeHold}
        onClick={tap}
        onDoubleClick={() => wide && !clearScreen && pointer.current === "mouse" && onFull()}
      />

      {mounted && st.failed && (
        <div className="absolute inset-x-6 top-1/2 -translate-y-1/2 rounded-2xl bg-black/70 p-4 text-center text-xs text-white">
          {st.failed}
          <a href={routeToPath(`watch:${s.id}`)} data-nav="true" className="mt-2 block font-bold text-accent">
            Open as a video
          </a>
        </div>
      )}

      {flash && (
        <span key={flash.key} className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="animate-fade-in rounded-full bg-black/50 p-4 text-white">
            {flash.icon === "play" ? <Play className="h-8 w-8 fill-current" /> : <Pause className="h-8 w-8 fill-current" />}
          </span>
        </span>
      )}
      {seekFx && (
        <span
          key={seekFx.key}
          className={cn(
            "pointer-events-none absolute top-1/2 flex -translate-y-1/2 animate-fade-in items-center gap-1 rounded-full bg-black/55 px-4 py-2 text-sm font-bold text-white",
            seekFx.side === "l" ? "left-[10%]" : "right-[10%]",
          )}
        >
          {seekFx.side === "l" ? <RotateCcw className="h-4 w-4" /> : <RotateCw className="h-4 w-4" />} {seekFx.secs} seconds
        </span>
      )}

      {active && speed !== "normal" && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setSpeed("normal");
          }}
          className="absolute top-[calc(var(--sa-top)+0.75rem)] left-1/2 z-[5] -translate-x-1/2 cursor-pointer rounded-full bg-black/60 px-3 py-1 text-xs font-semibold text-white"
        >
          2x{speed === "locked" ? " locked" : ""}
        </button>
      )}

      {/* YouTube's pause → mute sequence: once paused, muting is one tap away. */}
      {mounted && startedOnce && overlayReady && !st.playing && !st.failed && !clearScreen && (
        <div className="absolute inset-0 z-[4] flex items-center justify-center gap-5">
          <button
            type="button"
            aria-label="Play"
            onClick={(e) => {
              e.stopPropagation();
              handle?.current?.toggle();
            }}
            className="cursor-pointer rounded-full bg-black/45 p-4 text-white"
          >
            <Play className="h-8 w-8 fill-current" />
          </button>
          <button
            type="button"
            aria-label={muted ? "Unmute" : "Mute"}
            onClick={(e) => {
              e.stopPropagation();
              setMuted(!muted);
            }}
            className="cursor-pointer rounded-full bg-black/45 p-3.5 text-white"
          >
            {muted || volume === 0 ? <VolumeX className="h-6 w-6" /> : <Volume2 className="h-6 w-6" />}
          </button>
        </div>
      )}

      {active && clearScreen && (
        <button
          type="button"
          aria-label="Restore screen"
          title="Restore screen (c)"
          onClick={(e) => {
            e.stopPropagation();
            setClearScreen(false);
          }}
          className="absolute top-3 right-3 z-[5] cursor-pointer rounded-full bg-black/30 p-2 text-white/70 transition-opacity hover:text-white"
        >
          <Eye className="h-4 w-4" />
        </button>
      )}

      {wide && !clearScreen ? (
        /* computers: the video stays clean; the controls show only while
           the mouse is over it and go away the moment it leaves */
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/50 to-transparent p-2.5 pb-10 text-white opacity-0 group-hover/frame:opacity-100 has-[:focus-visible]:opacity-100">
          <div className="pointer-events-auto flex items-center gap-0.5">
            <button type="button" aria-label={st.playing ? "Pause" : "Play"} title={st.playing ? "Pause (k)" : "Play (k)"} onClick={() => handle?.current?.toggle()} className="rounded-full p-2 hover:bg-white/15">
              {st.playing ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 fill-current" />}
            </button>
            {/* sound: the slider opens beside the button while pointing at it */}
            <div className="group/vol flex items-center rounded-full pr-1 hover:bg-white/15">
              <button type="button" aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute (m)" : "Mute (m)"} onClick={() => setMuted(!muted)} className="rounded-full p-2">
                {muted || volume === 0 ? <VolumeX className="h-5 w-5" /> : volume < 0.5 ? <Volume1 className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                aria-label="Volume"
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const v = Number(e.currentTarget.value);
                  setVolume(v);
                  if (muted && v > 0) setMuted(false);
                }}
                className="ab-range h-1 w-0 cursor-pointer opacity-0 transition-[width,opacity] duration-200 group-hover/vol:w-20 group-hover/vol:opacity-100 focus-visible:w-20 focus-visible:opacity-100 accent-white"
              />
            </div>
          </div>
          <div className="pointer-events-auto flex items-center gap-0.5">
            <button type="button" aria-label="Clear screen" title="Clear screen (c)" onClick={() => setClearScreen(true)} className="rounded-full p-2 hover:bg-white/15">
              <EyeOff className="h-5 w-5" />
            </button>
            <button type="button" aria-label="Captions" aria-pressed={!!cc} title="Captions" onClick={toggleCc} className={cn("relative rounded-full p-2 hover:bg-white/15", cc && "after:absolute after:inset-x-2.5 after:bottom-1 after:h-0.5 after:rounded-full after:bg-accent")}>
              <Subtitles className="h-5 w-5" />
            </button>
            <button type="button" aria-label="More options" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())} className="rounded-full p-2 hover:bg-white/15">
              <MoreVertical className="h-5 w-5" />
            </button>
            <button type="button" aria-label={full ? "Exit full screen" : "Full screen"} title={full ? "Exit full screen (f)" : "Full screen (f)"} onClick={onFull} className="rounded-full p-2 hover:bg-white/15">
              {full ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
            </button>
          </div>
        </div>
      ) : !clearScreen ? (
        <>
          {/* phones: sound button, who / what and the buttons over the video, like the YouTube app */}
          <button
            type="button"
            aria-label={muted ? "Unmute" : "Mute"}
            onClick={() => setMuted(!muted)}
            className="absolute top-[calc(var(--sa-top)+0.75rem)] right-3 rounded-full bg-black/40 p-2.5 text-white"
          >
            {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
          </button>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-3 pt-16 pb-4 text-white">
            <div className="pointer-events-auto pr-16">
              <Who meta={meta} />
              {meta.title && <p className="mt-2 line-clamp-2 text-sm leading-snug">{meta.title}</p>}
              {/* YouTube's swipeable row of quick links under the title */}
              <div className="mt-2.5 flex snap-x gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <button type="button" onClick={save} className="flex shrink-0 snap-start cursor-pointer items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-[11px] font-semibold text-white">
                  <Bookmark className="h-3 w-3" /> Save
                </button>
                <a href={routeToPath(`watch:${s.id}`)} data-nav="true" className="flex shrink-0 snap-start items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-[11px] font-semibold text-white">
                  <Play className="h-3 w-3" /> Open video
                </a>
                <button type="button" onClick={() => onSkip(s.id)} className="flex shrink-0 snap-start cursor-pointer items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-[11px] font-semibold text-white">
                  <EyeOff className="h-3 w-3" /> Not interested
                </button>
              </div>
            </div>
          </div>
          <div className="absolute right-2 bottom-28 flex flex-col items-center gap-4 text-white">
            <Actions id={s.id} meta={meta} onComments={() => setComments(true)} onShare={share} onMore={setMenu} onClear={() => setClearScreen(true)} overlay />
          </div>
        </>
      ) : null}

      {/* progress */}
      {mounted && !clearScreen && <ShortSeekBar id={s.id} progress={progress} duration={st.duration} onSeek={(t) => handle?.current?.seekTo(t)} />}
    </div>
  );

  return (
    <section className={cn("relative flex h-full snap-start snap-always items-center justify-center select-none", wide && "gap-4 py-2 [container-type:size]")}>
      {wide ? (
        /* computers: the video sits in the middle; channel / title on the left
           and the action rail on the right, both hidden in Clear screen. */
        <div className={cn("grid w-full items-center gap-x-4", clearScreen ? "grid-cols-1" : "grid-cols-[1fr_auto_1fr]")}>
          {!clearScreen && (
            <div className="min-w-0 max-w-72 self-end justify-self-end pb-1 pl-4 text-ink">
              <Who meta={meta} />
              {meta.title && <p className="mt-2 line-clamp-3 text-sm leading-snug text-ink2">{meta.title}</p>}
              <OpenIn kind="short" id={s.id} className="mt-2" />
            </div>
          )}
          <div className="justify-self-center" style={{ height: frameH, aspectRatio: "9 / 16" }}>{frame}</div>
          {!clearScreen && (
            <div className="flex min-w-0 flex-col items-start justify-end gap-4 self-end pb-1 pr-16">
              <div className="flex shrink-0 flex-col items-center gap-4">
                <Actions id={s.id} meta={meta} onComments={() => setComments(true)} onShare={share} onMore={setMenu} onClear={() => setClearScreen(true)} />
              </div>
            </div>
          )}
        </div>
      ) : (
        frame
      )}

      {menu && active && (
        <ShortMenu
          handle={handle?.current ?? null}
          anchor={menu}
          sheet={!wide}
          onClose={() => setMenu(null)}
          info={{ id: s.id, title: meta.title, description: meta.description, author: meta.author }}
          actions={{
            onSave: save,
            onFull: wide ? onFull : undefined,
            full,
            onNotInterested: () => onSkip(s.id),
            onBlockChannel: meta.authorId ? () => onSkip(s.id, meta.authorId) : undefined,
          }}
        />
      )}
      {saveOpen && <SaveSheet videoId={s.id} onClose={() => setSaveOpen(false)} />}
      {meta.commentsToken && <CommentsSheet token={meta.commentsToken} count={meta.commentCount} open={comments} onClose={() => setComments(false)} side={wide} />}
      {!isNative && <ShareSheet open={shareOpen} onClose={() => setShareOpen(false)} target={{ title: meta.title, url: shareUrl }} />}
    </section>
  );
}

/** Channel picture, name and Subscribe. */
function Who({ meta, dark }: { meta: Meta; dark?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {meta.authorId ? (
        <a href={routeToPath(`channel:${meta.authorId}`)} data-nav="true" className="flex min-w-0 items-center gap-2">
          <Avatar name={meta.author ?? ""} src={meta.authorAvatar} channelId={meta.authorId} className="h-8 w-8 shrink-0" />
          <span className={cn("truncate text-sm font-bold", dark && "text-white")}>{meta.author}</span>
        </a>
      ) : (
        <span className="truncate text-sm font-bold">{meta.author}</span>
      )}
      {meta.authorId && <FollowButton ch={{ id: meta.authorId, name: meta.author ?? "", avatar: meta.authorAvatar }} className="h-8 shrink-0 px-3 text-xs" />}
    </div>
  );
}

/** The video's width / height (vertical until known). */
const thumb = (s: ShortItem) => s.thumbnail ?? `https://i.ytimg.com/vi/${s.id}/oar2.jpg`;

function Actions({
  id,
  meta,
  onComments,
  onShare,
  onMore,
  onClear,
  overlay,
  dark,
}: {
  id: string;
  meta: Meta;
  onComments: () => void;
  onShare: () => void;
  onMore: (r: DOMRect) => void;
  onClear: () => void;
  overlay?: boolean;
  /** computers, full screen: on black */
  dark?: boolean;
}) {
  const session = useYtSession();
  const liked = useSyncExternalStore(subscribeLikes, () => likedNow(id), () => likedNow(id));
  useEffect(() => {
    if (session) void loadLike(id).catch(() => undefined);
  }, [session, id]);
  const pill = cn("flex h-12 w-12 items-center justify-center rounded-full transition", overlay ? "bg-black/35" : dark ? "bg-white/10 text-white hover:bg-white/20" : "bg-ink/[0.08] hover:bg-ink/15");
  return (
    <>
      <button
        type="button"
        aria-label="Like"
        aria-pressed={!!liked}
        disabled={!session}
        onClick={() => void setLiked(id, !liked).then(() => dropYtLists("liked")).catch(() => undefined)}
        className="flex flex-col items-center gap-1 text-xs font-bold disabled:cursor-default"
      >
        <span className={pill}>
          <Heart className={cn("h-6 w-6", liked && "fill-current")} />
        </span>
        {meta.likes !== undefined ? formatCount(meta.likes) : "Like"}
      </button>
      {meta.commentsToken && (
        <button type="button" aria-label="Comments" onClick={onComments} className="flex flex-col items-center gap-1 text-xs font-bold">
          <span className={pill}>
            <MessageSquare className="h-6 w-6" />
          </span>
          {meta.commentCount ?? ""}
        </button>
      )}
      <button type="button" aria-label="Share" onClick={onShare} className="flex flex-col items-center gap-1 text-xs font-bold">
        <span className={pill}>
          <Share2 className="h-6 w-6" />
        </span>
        Share
      </button>
      <button type="button" aria-label="Clear screen" title="Clear screen (c)" onClick={onClear} className="flex flex-col items-center gap-1 text-xs font-bold">
        <span className={pill}>
          <EyeOff className="h-6 w-6" />
        </span>
      </button>
      <button type="button" aria-label="More options" onClick={(e) => onMore(e.currentTarget.getBoundingClientRect())} className="flex flex-col items-center gap-1 text-xs font-bold">
        <span className={pill}>
          <MoreVertical className="h-6 w-6" />
        </span>
      </button>
    </>
  );
}

/**
 * The Short's progress line, which can be used: hover (mouse) shows the time
 * under the pointer, click or drag (mouse or finger) moves the Short there.
 * It grows a little while hovered or held, like YouTube's.
 */
function ShortSeekBar({ id, progress, duration, onSeek }: { id: string; progress: number; duration: number; onSeek: (t: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null); // 0..1 under the mouse
  const [drag, setDrag] = useState<number | null>(null); // 0..1 while held
  const [pending, setPending] = useState<number | null>(null); // let go here, waiting for the player
  useEffect(() => {
    if (pending === null) return;
    if (Math.abs(progress - pending) < 0.03) {
      setPending(null);
      return;
    }
    const t = setTimeout(() => setPending(null), 1500);
    return () => clearTimeout(t);
  }, [progress, pending]);
  const at = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || !r.width) return 0;
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };
  const usable = duration > 0;
  const shown = drag ?? pending ?? progress;
  const tip = drag ?? hover;
  return (
    <div
      ref={ref}
      role="slider"
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(progress * duration)}
      className={cn("group/seek absolute inset-x-0 bottom-0 z-[3] flex h-4 touch-none items-end", usable && "cursor-pointer")}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (!usable) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(at(e.clientX));
      }}
      onPointerMove={(e) => {
        if (!usable) return;
        const x = at(e.clientX);
        if (drag !== null) setDrag(x);
        else if (e.pointerType === "mouse") setHover(x);
      }}
      onPointerUp={(e) => {
        if (drag === null) return;
        const x = at(e.clientX);
        onSeek(x * duration);
        setPending(x);
        setDrag(null);
        if (e.pointerType !== "mouse") setHover(null);
      }}
      onPointerCancel={() => setDrag(null)}
      onPointerLeave={() => setHover(null)}
    >
      <div className={cn("relative w-full bg-white/25 transition-[height] duration-150", drag !== null ? "h-[6px]" : "h-[3px] group-hover/seek:h-[5px]")}>
        {hover !== null && drag === null && <div className="absolute inset-y-0 left-0 bg-white/30" style={{ width: `${hover * 100}%` }} />}
        <div className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${shown * 100}%` }} />
        {usable && (
          <span
            className={cn(
              "absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow transition-transform duration-150",
              drag !== null ? "scale-125" : "scale-0 group-hover/seek:scale-100",
            )}
            style={{ left: `${shown * 100}%` }}
          />
        )}
      </div>
      {/* a small picture of that moment over the pointer, with the time */}
      {usable && tip !== null && <SeekPreview id={id} t={tip * duration} duration={duration} left={tip * (ref.current?.clientWidth ?? 0)} barWidth={ref.current?.clientWidth} />}
    </div>
  );
}
