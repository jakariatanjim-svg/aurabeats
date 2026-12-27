/**
 * Video pages for a signed-in YouTube account: YouTube's recommendations on
 * Home, subscriptions on Following, and the account's library.
 */
import { Fragment, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowLeft, Bookmark, Clock, ListVideo, Pin, PinOff, Play, Plus, Shuffle, ThumbsUp, UserRound, X } from "lucide-react";
import { clearPinOpen, getPinOpen, getPins, refreshPins, togglePin, subscribePinOpen, subscribePins, type PinId } from "@/services/yt/pins";
import { hidesOtherReligious, useReligiousFilter } from "@/utils/religious";
import { useVideoLibrary } from "@/hooks/useVideoLibrary";
import { dropYtLists, useYtPaged } from "@/hooks/useYtPaged";
import { usePlayer } from "@/hooks/usePlayer";
import { Avatar, VideoCard, VideoGrid, VideoGridSkeleton, VideoRow, VideoRowSkeleton } from "@/components/video/VideoCards";
import { NewPlaylistForm } from "@/components/video/YtActions";
import { Button, Chip, Modal } from "@/components/ui";
import { EmptyState, ErrorState } from "@/components/states";
import { LoadMore } from "@/components/LoadMore";
import { ShortsRow } from "./ShortsRow";
export { LoadMore };
import { routeToPath } from "@/routes";
import { cn } from "@/utils/cn";
import { storage } from "@/utils/storage";
import { useBackHandler } from "@/utils/backStack";
import type { YtPage, YtPlaylist, YtVideo } from "@/services/yt/library";
import {
  loadSubscriptions,
  setInPlaylist,
  setSubscribed,
  useYtSubscriptions,
  setLiked,
  ytHistory,
  ytHome,
  ytLiked,
  ytPlaylists,
  ytPlaylistVideos,
  ytSubsFeed,
  ytWatchLater,
} from "@/services/yt/library";
import { useYtSession } from "@/services/yt/session";

const videosOf = (p: YtPage) => p.videos;

/** A Shorts shelf after every this many videos on home. */
const SHELF_EVERY = 16;
const chunks = <T,>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export function useProgressMap() {
  const lib = useVideoLibrary();
  return useMemo(() => {
    const m = new Map<string, number>();
    for (const h of lib.history) if (h.duration) m.set(h.id, h.position / h.duration);
    return m;
  }, [lib.history]);
}

/** Loads the next page when it scrolls into view (endless lists). */

/** One endless list of videos (cards or rows). */
function VideoList({
  name,
  load,
  rows,
  empty,
  action,
  shorts,
  filter,
}: {
  name: string;
  load: (cursor?: string) => Promise<YtPage>;
  rows?: boolean;
  empty: string;
  action?: (v: YtVideo, remove: () => void) => ReactNode;
  /** home: more Shorts shelves between the videos, like YouTube */
  shorts?: boolean;
  filter?: (v: YtVideo) => boolean;
}) {
  const progress = useProgressMap();
  const list = useYtPaged<YtVideo>(name, load, videosOf);
  const items = filter ? list.items.filter(filter) : list.items;
  if (!list.items.length) {
    if (list.error) return <ErrorState message={list.error} onRetry={list.refresh} />;
    if (list.loading || !list.started) return rows ? <VideoRowSkeleton /> : <VideoGridSkeleton />;
    return <EmptyState title={empty} action={<Button variant="outline" onClick={list.refresh}>Refresh</Button>} />;
  }
  const body = rows ? (
    <div className="grid gap-3 lg:grid-cols-2">
      {items.map((v) => (
        <VideoRow key={v.id} v={v} progress={progress.get(v.id)} action={action?.(v, () => list.remove((x) => x.id === v.id))} />
      ))}
    </div>
  ) : shorts ? (
    <div className="space-y-8">
      {chunks(items, SHELF_EVERY).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && i <= 3 && <ShortsRow part={i} />}
          <VideoGrid>
            {part.map((v) => (
              <VideoCard key={v.id} v={v} progress={progress.get(v.id)} />
            ))}
          </VideoGrid>
        </Fragment>
      ))}
    </div>
  ) : (
    <VideoGrid>
      {items.map((v) => (
        <VideoCard key={v.id} v={v} progress={progress.get(v.id)} />
      ))}
    </VideoGrid>
  );
  return (
    <>
      {body}
      <LoadMore st={list} onMore={list.more} />
    </>
  );
}

/* --------------------------------- Home ---------------------------------- */

export function YtHome() {
  // Settings → Content: other faiths' recitations stay out of the home feed.
  // Subscriptions and search never filter — they are the user's own picks.
  const religiousFilter = useReligiousFilter();
  return (
    <div className="space-y-8">
      <ShortsRow />
      <VideoList
        name="home"
        load={ytHome}
        empty="No recommendations yet"
        shorts
        filter={religiousFilter ? (v) => !hidesOtherReligious(v.title, v.author) : undefined}
      />
    </div>
  );
}

/* ------------------------------- Following ------------------------------- */

const importKey = (sessionKey: string) => `ytacct:followsImported:${sessionKey}`;

/** One-time offer: subscribe to the channels followed on this device. */
function ImportFollows() {
  const session = useYtSession();
  const lib = useVideoLibrary();
  const subs = useYtSubscriptions();
  const { toast } = usePlayer();
  const [done, setDone] = useState(() => !!session && storage.get<boolean>(importKey(session.key), false));
  const [busy, setBusy] = useState<number | null>(null);
  if (!session || done || !subs.list) return null;
  const todo = lib.follows.filter((c) => !subs.list!.some((s) => s.id === c.id));
  if (!todo.length) return null;

  const finish = () => {
    storage.set(importKey(session.key), true);
    setDone(true);
  };
  const run = async () => {
    let ok = 0;
    for (let i = 0; i < todo.length; i++) {
      setBusy(i + 1);
      try {
        await setSubscribed({ id: todo[i].id, name: todo[i].name, avatar: todo[i].avatar }, true);
        ok++;
      } catch {
        /* keep going */
      }
    }
    setBusy(null);
    finish();
    dropYtLists("subs-feed");
    toast(ok === todo.length ? `Subscribed to ${ok} channels` : `Subscribed to ${ok} of ${todo.length} channels`, ok ? "success" : "error");
  };

  return (
    <section className="blur-panel flex flex-wrap items-center gap-3 rounded-2xl p-4">
      <div className="flex -space-x-2">
        {todo.slice(0, 4).map((c) => (
          <Avatar key={c.id} name={c.name} src={c.avatar} channelId={c.id} className="h-8 w-8 ring-2 ring-black/20" />
        ))}
      </div>
      <p className="min-w-0 flex-1 text-[13px] font-semibold text-ink">
        Subscribe to the {todo.length} channel{todo.length === 1 ? "" : "s"} you follow here?
      </p>
      <div className="flex gap-2">
        <Button variant="ghost" disabled={busy !== null} onClick={finish}>
          No thanks
        </Button>
        <Button disabled={busy !== null} onClick={() => void run()}>
          {busy !== null ? `${busy}/${todo.length}` : "Subscribe all"}
        </Button>
      </div>
    </section>
  );
}

export function YtFollowing() {
  const subs = useYtSubscriptions();
  const [manage, setManage] = useState(false);
  return (
    <div className="space-y-6">
      <ImportFollows />
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm font-bold text-ink">{subs.list ? `${subs.list.length} subscription${subs.list.length === 1 ? "" : "s"}` : "Subscriptions"}</p>
        <Chip active={manage} onClick={() => setManage((m) => !m)}>
          {manage ? "Done" : "Manage"}
        </Chip>
        <Chip
          onClick={() => {
            void loadSubscriptions(true);
            dropYtLists("subs-feed");
          }}
        >
          Refresh
        </Chip>
      </div>
      {manage && <ManageSubs />}
      <VideoList name="subs-feed" load={ytSubsFeed} empty="No new videos from your subscriptions" />
    </div>
  );
}

function ManageSubs() {
  const subs = useYtSubscriptions();
  const { toast } = usePlayer();
  if (!subs.list) return subs.error ? <ErrorState message={subs.error} onRetry={() => void loadSubscriptions(true)} /> : <VideoRowSkeleton count={3} />;
  if (!subs.list.length) return null;
  return (
    <div className="blur-panel max-h-[60vh] divide-y divide-line overflow-y-auto rounded-2xl">
      {subs.list.map((c) => (
        <div key={c.id} className="flex items-center gap-3 px-3.5 py-2.5">
          <a href={routeToPath(`channel:${c.id}`)} data-nav="true" className="flex min-w-0 flex-1 items-center gap-3">
            <Avatar name={c.name} src={c.avatar} channelId={c.id} className="h-9 w-9" />
            <span className="truncate text-sm font-semibold text-ink">{c.name}</span>
          </a>
          <Button
            variant="outline"
            className="px-3 py-1.5 text-xs"
            onClick={() => void setSubscribed(c, false).then(() => dropYtLists("subs-feed"), (e) => toast((e as Error)?.message || "Couldn't reach YouTube", "error"))}
          >
            Unsubscribe
          </Button>
        </div>
      ))}
    </div>
  );
}

/* -------------------------------- Library -------------------------------- */

type Tab = "history" | "later" | "liked" | "playlists";
type Filter = "all" | "videos" | "shorts";
type LibNav = (r: import("@/routes").RouteKey) => void;

const PIN_LABELS: Record<string, string> = { history: "Your videos", later: "Watch later", liked: "Liked videos" };
const pinTitle = (id: PinId) => (id.startsWith("pl:") ? id.slice(3) : PIN_LABELS[id] ?? id);
const pinTab = (id: PinId): Tab => (id === "later" ? "later" : id === "liked" ? "liked" : id === "history" ? "history" : "playlists");

function RemoveBtn({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Remove"
      onClick={onClick}
      className="shrink-0 self-start cursor-pointer rounded-full p-2 text-ink3 transition hover:bg-ink/[0.07] hover:text-ink"
    >
      <X className="h-4 w-4" />
    </button>
  );
}

/** X button: runs the YouTube edit, hides the row at once, puts it back on failure. */
function useRemover() {
  const { toast } = usePlayer();
  return (run: () => Promise<void>, hide: () => void, refresh: () => void) => () => {
    hide();
    run().catch((e) => {
      toast((e as Error)?.message || "Couldn't reach YouTube", "error");
      refresh();
    });
  };
}

/** YouTube-style collection page: summary card on the left, filterable rows on the right. */
function CollectionList({
  name,
  load,
  title,
  subtitle,
  pinId,
  empty,
  action,
  onNavigate,
}: {
  name: string;
  load: (cursor?: string) => Promise<YtPage>;
  title: string;
  subtitle?: string;
  pinId?: PinId;
  empty: string;
  action?: (v: YtVideo, remove: () => void) => ReactNode;
  onNavigate?: LibNav;
}) {
  const progress = useProgressMap();
  const list = useYtPaged<YtVideo>(name, load, videosOf);
  const pins = useSyncExternalStore(subscribePins, getPins, getPins);
  const [filter, setFilter] = useState<Filter>("all");
  const shown = filter === "all" ? list.items : list.items.filter((v) => (filter === "shorts" ? v.duration > 0 && v.duration <= 60 : v.duration === 0 || v.duration > 60));
  const pinned = pinId ? pins.some((x) => x.id === pinId) : false;
  const first = shown[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
      <div className="rounded-2xl bg-gradient-to-b from-ink/[0.09] to-ink/[0.03] p-4">
        <div className="flex aspect-video items-center justify-center rounded-xl bg-gradient-to-br from-red-500/25 to-accent/20 text-ink3">
          <ListVideo className="h-10 w-10" />
        </div>
        <h2 className="mt-3 line-clamp-2 text-lg font-semibold text-ink">{title}</h2>
        <p className="mt-1 text-xs text-ink3">
          {list.started && !list.loading ? `${list.items.length} video${list.items.length === 1 ? "" : "s"}` : subtitle || "Loading…"}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {first && (
            <a
              href={routeToPath(`watch:${first.id}`)}
              data-nav="true"
              className="flex cursor-pointer items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-xs font-semibold text-[var(--shell-bg)]"
            >
              <Play className="h-3.5 w-3.5 fill-current" /> Play all
            </a>
          )}
          {shown.length > 1 && onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate(`watch:${shown[Math.floor(Math.random() * shown.length)].id}`)}
              className="flex cursor-pointer items-center gap-1.5 rounded-full bg-ink/[0.08] px-4 py-2 text-xs font-semibold text-ink transition-colors hover:bg-ink/[0.14]"
            >
              <Shuffle className="h-3.5 w-3.5" /> Shuffle
            </button>
          )}
          {pinId && (
            <button
              type="button"
              onClick={() => togglePin(pinId, title)}
              className="flex cursor-pointer items-center gap-1.5 rounded-full bg-ink/[0.08] px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:bg-ink/[0.14]"
            >
              {pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
              {pinned ? "Unpin" : "Pin"}
            </button>
          )}
        </div>
      </div>

      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {(["all", "videos", "shorts"] as Filter[]).map((f) => (
            <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
              {f === "all" ? "All" : f === "videos" ? "Videos" : "Shorts"}
            </Chip>
          ))}
        </div>
        {list.error ? (
          <ErrorState message={list.error} onRetry={list.refresh} />
        ) : list.loading || !list.started ? (
          <VideoRowSkeleton />
        ) : !shown.length ? (
          <EmptyState title={filter === "all" ? empty : `No ${filter} here`} />
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {shown.map((v) => (
              <VideoRow key={v.id} v={v} progress={progress.get(v.id)} action={action?.(v, () => list.remove((x) => x.id === v.id))} />
            ))}
          </div>
        )}
        <LoadMore st={list} onMore={list.more} />
      </div>
    </div>
  );
}

export function YtLibrary({ initialTab = "history", onNavigate }: { initialTab?: Tab; onNavigate?: LibNav }) {
  const session = useYtSession();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [openPl, setOpenPl] = useState<YtPlaylist | null>(null);
  const pins = useSyncExternalStore(subscribePins, getPins, getPins);
  const remover = useRemover();
  useEffect(() => refreshPins(), [session?.key]);

  const open = (t: Tab) => {
    setTab(t);
    setOpenPl(null);
  };
  const openPin = (id: PinId) => {
    if (id.startsWith("pl:")) {
      setTab("playlists");
      setOpenPl({ id: id.slice(3), title: pinTitle(id), videos: [], playlists: [] } as YtPlaylist);
    } else open(pinTab(id));
  };

  // A sidebar pin click hands its target over here — consume it whether the
  // library is mounting fresh or already open behind the click.
  const pendingReq = useSyncExternalStore(subscribePinOpen, getPinOpen, getPinOpen);
  useEffect(() => {
    if (!pendingReq) return;
    openPin(pendingReq);
    clearPinOpen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingReq]);

  const chip = (t: Tab, icon: ReactNode, label: string) => (
    <Chip active={tab === t && !openPl} onClick={() => open(t)}>
      <span className="flex items-center gap-1.5">
        {icon} {label}
      </span>
    </Chip>
  );

  return (
    <div className="space-y-5">
      {pins.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line pb-4">
          <span className="flex items-center gap-1 text-xs font-semibold text-ink3">
            <Pin className="h-3.5 w-3.5" /> Pinned
          </span>
          {pins.map((p) => {
            const active = (p.id.startsWith("pl:") && openPl?.id === p.id.slice(3)) || (!p.id.startsWith("pl:") && !openPl && tab === pinTab(p.id));
            return (
              <span
                key={p.id}
                className={cn(
                  "flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold",
                  active ? "border-transparent bg-accent text-white" : "border-line text-ink2",
                )}
              >
                <button type="button" onClick={() => openPin(p.id)} className="cursor-pointer truncate">
                  {p.title}
                </button>
                <button
                  type="button"
                  aria-label={`Unpin ${p.title}`}
                  onClick={() => togglePin(p.id, p.title)}
                  className="cursor-pointer rounded-full p-0.5 opacity-70 hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {chip("history", <Clock className="h-3.5 w-3.5" />, "Your videos")}
        {chip("later", <Bookmark className="h-3.5 w-3.5" />, "Watch later")}
        {chip("liked", <ThumbsUp className="h-3.5 w-3.5" />, "Liked videos")}
        {chip("playlists", <ListVideo className="h-3.5 w-3.5" />, "Playlists")}
        {session?.channelId && (
          <a
            href={routeToPath(`channel:${session.channelId}`)}
            data-nav="true"
            className="ab-chip focus-ring glass-inset flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-ink/[0.03] px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap text-ink2 transition-colors duration-200 hover:border-accent/60 hover:text-ink"
          >
            <UserRound className="h-3.5 w-3.5" /> Your channel
          </a>
        )}
      </div>

      {tab === "history" && (
        <CollectionList
          key="history"
          name="history"
          load={ytHistory}
          title="Your videos"
          pinId="history"
          empty="Nothing watched yet"
          onNavigate={onNavigate}
        />
      )}
      {tab === "later" && (
        <CollectionList
          key="later"
          name="later"
          load={ytWatchLater}
          title="Watch later"
          pinId="later"
          empty="No saved videos"
          action={(v, hide) => <RemoveBtn onClick={remover(() => setInPlaylist("WL", v.id, false), hide, () => dropYtLists("later"))} />}
          onNavigate={onNavigate}
        />
      )}
      {tab === "liked" && (
        <CollectionList
          key="liked"
          name="liked"
          load={ytLiked}
          title="Liked videos"
          pinId="liked"
          empty="No liked videos"
          action={(v, hide) => <RemoveBtn onClick={remover(() => setLiked(v.id, false), hide, () => dropYtLists("liked"))} />}
          onNavigate={onNavigate}
        />
      )}
      {tab === "playlists" &&
        (openPl ? (
          <PlaylistDetail pl={openPl} onBack={() => setOpenPl(null)} onNavigate={onNavigate} />
        ) : (
          <Playlists onOpen={setOpenPl} />
        ))}
    </div>
  );
}

function Playlists({ onOpen }: { onOpen: (p: YtPlaylist) => void }) {
  const list = useYtPaged<YtPlaylist>("playlists", async () => ({ videos: [], playlists: await ytPlaylists(), channels: [] }), (p) => p.playlists);
  const pins = useSyncExternalStore(subscribePins, getPins, getPins);
  const [creating, setCreating] = useState(false);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <p className="mr-auto text-sm font-semibold text-ink">{list.started && !list.loading ? `${list.items.length} playlist${list.items.length === 1 ? "" : "s"}` : ""}</p>
        <Button variant="outline" className="text-xs" onClick={() => setCreating(true)}>
          <Plus className="h-3.5 w-3.5" /> New playlist
        </Button>
      </div>
      {list.items.length ? (
        <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4">
          {list.items.map((p) => {
            const pinId = `pl:${p.id}` as PinId;
            const pinned = pins.some((x) => x.id === pinId);
            return (
              <div key={p.id} className="group relative text-left">
                <button type="button" onClick={() => onOpen(p)} className="focus-ring block w-full text-left">
                  <div className="relative aspect-video overflow-hidden rounded-2xl bg-ink/10">
                    {p.thumbnail && (
                      <img src={p.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                    )}
                    <span className="absolute inset-y-0 right-0 flex w-2/5 flex-col items-center justify-center gap-1 bg-black/65 text-[11px] font-bold text-white">
                      <ListVideo className="h-4 w-4" />
                      {p.countText}
                    </span>
                  </div>
                  <p className="mt-2 line-clamp-2 text-[13px] font-semibold text-ink">{p.title}</p>
                </button>
                <button
                  type="button"
                  aria-label={pinned ? `Unpin ${p.title}` : `Pin ${p.title}`}
                  title={pinned ? "Unpin playlist" : "Pin playlist"}
                  onClick={() => togglePin(pinId, p.title)}
                  className={cn(
                    "absolute top-2 left-2 cursor-pointer rounded-full p-1.5 transition-opacity",
                    pinned ? "bg-accent text-white opacity-100" : "bg-black/60 text-white opacity-0 group-hover:opacity-100 focus:opacity-100",
                  )}
                >
                  {pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                </button>
              </div>
            );
          })}
        </div>
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.refresh} />
      ) : list.loading || !list.started ? (
        <VideoGridSkeleton count={4} />
      ) : (
        <EmptyState title="No playlists" />
      )}
      <Modal open={creating} onClose={() => setCreating(false)} title="New playlist">
        {creating && <NewPlaylistForm onDone={() => setCreating(false)} />}
      </Modal>
    </div>
  );
}

function PlaylistDetail({ pl, onBack, onNavigate }: { pl: YtPlaylist; onBack: () => void; onNavigate?: LibNav }) {
  const remover = useRemover();
  useBackHandler(true, onBack);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" onClick={onBack} className="-ml-2" aria-label="Back">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <p className="truncate text-base font-semibold text-ink">{pl.title}</p>
      </div>
      <CollectionList
        name={`pl:${pl.id}`}
        load={(c) => ytPlaylistVideos(pl.id, c)}
        title={pl.title}
        pinId={`pl:${pl.id}`}
        empty="This playlist is empty"
        action={(v, hide) => <RemoveBtn onClick={remover(() => setInPlaylist(pl.id, v.id, false), hide, () => dropYtLists(`pl:${pl.id}`))} />}
        onNavigate={onNavigate}
      />
    </div>
  );
}
