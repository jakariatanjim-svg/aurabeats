import { Fragment, memo, useEffect, useState, useSyncExternalStore } from "react";
import {
  Bookmark,
  ChevronDown,
  ChevronLeft,
  Clock,
  Heart,
  Home,
  Info,
  Library,
  ListVideo,
  Pin,
  PinOff,
  Plus,
  Settings,
  DownloadCloud,
  Rss,
  Smartphone,
  UserRound,
} from "lucide-react";
import { AppModeSwitch, modeOf } from "@/components/video/AppModeSwitch";
import { Avatar } from "@/components/video/VideoCards";
import { useVideoLibrary } from "@/hooks/useVideoLibrary";
import { useYtSession } from "@/services/yt/session";
import { useSavedSongs } from "@/hooks/useSavedSongs";
import { Clapperboard, ThumbsUp } from "lucide-react";
import { getPins, refreshPins, requestPinOpen, subscribePins, togglePin } from "@/services/yt/pins";
import { useYtSubscriptions } from "@/services/yt/library";
import { cn } from "@/utils/cn";
import { usePlayer } from "@/hooks/usePlayer";
import { Artwork, IconButton, WaveformLogo } from "@/components/ui";
import type { RouteKey } from "@/routes";
import { deviceMusicAvailable } from "@/services/deviceMusic";

interface NavItem {
  key: RouteKey;
  label: string;
  icon: typeof Home;
}

const MAIN: NavItem[] = [
  { key: "home", label: "Discover", icon: Home },
  { key: "library", label: "Your Library", icon: Library },
];

const VIDEO_MAIN: NavItem[] = [
  { key: "video", label: "Home", icon: Home },
  { key: "video-shorts", label: "Shorts", icon: Clapperboard },
];

/** YouTube's "You" group: the account's libraries, in one expandable list. */
const VIDEO_YOU: NavItem[] = [
  { key: "video-history", label: "History", icon: Clock },
  { key: "video-playlists", label: "Playlists", icon: ListVideo },
  { key: "video-later", label: "Watch later", icon: Bookmark },
  { key: "video-liked", label: "Liked videos", icon: ThumbsUp },
  { key: "video-subs", label: "Subscriptions", icon: Rss },
];

const VIDEO_COLLECTION: NavItem[] = [
  { key: "settings", label: "Settings", icon: Settings },
  { key: "about", label: "About", icon: Info },
];

const COLLECTION: NavItem[] = [
  { key: "favorites", label: "Favourites", icon: Heart },
  { key: "downloads", label: "Downloads", icon: DownloadCloud },
  ...(deviceMusicAvailable ? [{ key: "device" as const, label: "On this device", icon: Smartphone }] : []),
  { key: "history", label: "Recently Played", icon: Clock },
  { key: "settings", label: "Settings", icon: Settings },
  { key: "about", label: "About", icon: Info },
];

/**
 * Menu button — deliberately hoisted to module scope and memoized.
 *
 * Defining a component INSIDE <Sidebar> gives it a brand-new identity on every
 * render, so React unmounts and remounts every menu button whenever the player
 * context ticks. That remount churn destroyed hover/focus state and restarted
 * CSS transitions — the visible "menu flicker". A stable, memoized component
 * keeps the same DOM nodes alive across renders, so nothing ever flickers.
 */
const NavItemButton = memo(function NavItemButton({
  item,
  active,
  collapsed,
  badge,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  badge?: number;
  onNavigate: (r: RouteKey) => void;
}) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={() => onNavigate(item.key)}
      title={item.label}
      data-tour={`nav-${item.key}`}
      data-active={active ? "true" : undefined}
      className={cn(
        "ab-nav-item focus-ring relative flex items-center gap-3 rounded-2xl text-sm font-semibold transition-colors duration-150",
        active ? "bg-accent/15 text-accent" : "text-ink2 hover:bg-ink/[0.06] hover:text-ink",
        collapsed ? "mx-auto h-12 w-12 justify-center p-0" : "w-full px-4 py-3"
      )}
    >
      {active && !collapsed && <span className="ab-nav-mark absolute top-1/2 left-1 h-5 w-1 -translate-y-1/2 rounded-full bg-accent" />}
      <Icon className="h-5 w-5 shrink-0" strokeWidth={1.75} />
      {!collapsed && (
        <>
          <span className="flex-1 truncate text-left">{item.label}</span>
          {badge !== undefined && badge > 0 && (
            <span className="ab-badge rounded-full bg-ink/10 px-2 py-0.5 text-[10px] font-bold tabular-nums text-ink">{badge}</span>
          )}
        </>
      )}
    </button>
  );
});

export const Sidebar = memo(function Sidebar({
  route,
  onNavigate,
  collapsed,
  onToggleCollapse,
}: {
  route: RouteKey;
  onNavigate: (r: RouteKey) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
}) {
  const { playlists, createPlaylist, history } = usePlayer();
  const saved = useSavedSongs();
  const favorites = saved.tracks;
  const { follows: localFollows } = useVideoLibrary();
  // Settings / About are shared: keep the mode you came from.
  const video = modeOf(route) === "video";
  // signed in: Follow = Subscribe, so list the account's subscriptions
  const session = useYtSession();
  const subs = useYtSubscriptions(video && !!session);
  const follows = session ? (subs.list ?? []) : localFollows;
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [youOpen, setYouOpen] = useState(true);
  const [moreOpen, setMoreOpen] = useState(false);
  const [subsOpen, setSubsOpen] = useState(true);
  const pins = useSyncExternalStore(subscribePins, getPins, getPins);
  useEffect(() => {
    if (video) refreshPins();
  }, [video, session?.key]);

  const badgeFor = (key: RouteKey): number | undefined =>
    key === "favorites" ? favorites.length : key === "history" ? history.length : undefined;

  return (
    <aside
      className={cn(
        "ab-sidebar shell-panel relative z-30 hidden h-full shrink-0 flex-col transition-[width] duration-300 md:flex",
        collapsed ? "w-[5rem]" : "w-[clamp(13rem,20vw,17.5rem)]",
      )}
    >
      <div className={cn("relative flex items-center pt-6 pb-4", collapsed ? "justify-center px-0" : "justify-between px-5")}>
        <div className={cn("flex items-center gap-3 min-w-0", collapsed && "hidden")}>
          <div className="ab-season-logo relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-2xl text-white">
            <WaveformLogo className="h-full w-full" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-base leading-tight font-semibold tracking-tight text-ink drop-shadow-sm">AuraBeats</p>
 <p className="truncate text-[10px] font-medium st text-ink3 opacity-80">Music &amp; Video</p>
          </div>
        </div>

        {/* Simplified Toggle Button - Centers perfectly when collapsed */}
        <div className={cn(collapsed && "flex w-full justify-center")}>
          <IconButton
            size="sm"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={cn(
              "border border-line/50 transition-colors hover:border-accent/50",
              collapsed && "h-10 w-10 rounded-2xl bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-[0_8px_20px_-6px_#3b82f6] border-none"
            )}
          >
            {collapsed ? (
               <WaveformLogo className="h-6 w-6 rounded-lg" />
            ) : (
               <ChevronLeft className="h-4 w-4" />
            )}
          </IconButton>
        </div>
      </div>

      <AppModeSwitch
        route={route}
        onNavigate={onNavigate}
        compact={collapsed}
        vertical={collapsed}
        className={cn("mb-4", collapsed ? "mb-3 mx-auto" : "mx-3")}
      />

      <nav className={cn("flex-1 overflow-y-auto scroll-area pb-24", collapsed ? "space-y-4 px-2" : "space-y-6 px-3")}>
        <div className="space-y-1" data-tour="nav-main">
          {(video ? VIDEO_MAIN : MAIN).map((item) => (
            <NavItemButton
              key={item.key}
              item={item}
              active={route === item.key}
              collapsed={collapsed}
              badge={badgeFor(item.key)}
              onNavigate={onNavigate}
            />
          ))}
        </div>

        {video && (
          <div className="space-y-1">
            {!collapsed && (
              <button
                type="button"
                onClick={() => setYouOpen((o) => !o)}
                className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold text-ink transition-colors hover:bg-ink/[0.06]"
              >
                <UserRound className="h-5 w-5 shrink-0" strokeWidth={1.75} />
                <span className="flex-1 text-left">You</span>
                <ChevronDown className={cn("h-4 w-4 text-ink3 transition-transform", !youOpen && "-rotate-90")} />
              </button>
            )}
            {(collapsed || youOpen) && (
              <div className={cn("space-y-0.5", collapsed && "space-y-1")}>
                {VIDEO_YOU.map((item) => (
                  <Fragment key={item.key}>
                    <NavItemButton
                      item={item}
                      active={route === item.key}
                      collapsed={collapsed}
                      onNavigate={onNavigate}
                    />
                    {/* pinned videos sit right under Playlists, above Watch later */}
                    {item.key === "video-playlists" && !collapsed && pins.length > 0 && (
                      <div className="mt-0.5 mb-1 space-y-0.5">
                        <p className="flex items-center gap-1 px-3 py-1 text-[10px] font-medium text-ink3">
                          <Pin className="h-3 w-3" /> Pinned
                        </p>
                        {pins.map((p) => (
                          <div key={p.id} className="flex items-center gap-0.5 pr-1">
                            <button
                              type="button"
                              onClick={() => {
                                // The library screen consumes this and opens the
                                // pinned playlist (or tab) directly.
                                requestPinOpen(p.id);
                                onNavigate("video-playlists");
                              }}
                              data-active={route === "video-playlists" ? "true" : undefined}
                              className={cn(
                                "ab-nav-item focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors duration-150 hover:bg-ink/[0.06]",
                                route === "video-playlists" && "bg-ink/[0.08]",
                              )}
                            >
                              <Pin className="h-3.5 w-3.5 shrink-0 text-ink3" />
                              <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink2">{p.title}</span>
                            </button>
                            <button
                              type="button"
                              aria-label={`Unpin ${p.title}`}
                              onClick={() => togglePin(p.id, p.title)}
                              className="cursor-pointer rounded-full p-1 text-ink3 hover:text-ink"
                            >
                              <PinOff className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </Fragment>
                ))}
                {!collapsed && follows.length > 0 && (
                  <div className="space-y-0.5 border-t border-line pt-2">
                    <button
                      type="button"
                      onClick={() => setSubsOpen((o) => !o)}
                      aria-expanded={subsOpen}
                      className="flex w-full cursor-pointer items-center gap-1 rounded-lg px-3 py-1 text-[10px] font-medium text-ink3 transition-colors hover:bg-ink/[0.06] hover:text-ink"
                    >
                      <span className="flex-1 text-left">{session ? "Subscriptions" : "Channels you follow"}</span>
                      <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", !subsOpen && "-rotate-90")} />
                    </button>
                    {subsOpen &&
                      follows.slice(0, 12).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => onNavigate(`channel:${c.id}`)}
                        data-active={route === `channel:${c.id}` ? "true" : undefined}
                        className={cn(
                          "ab-nav-item focus-ring flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors duration-150 hover:bg-ink/[0.06]",
                          route === `channel:${c.id}` && "bg-ink/[0.08]",
                        )}
                      >
                        <Avatar name={c.name} src={c.avatar} channelId={c.id} className="h-7 w-7" />
                        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink2">{c.name}</span>
                      </button>
                    ))}
                  </div>
                )}
                {!collapsed && (
                  <div className="border-t border-line pt-2">
                    <button
                      type="button"
                      onClick={() => setMoreOpen((o) => !o)}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 text-xs font-semibold text-ink2 hover:bg-ink/[0.06]"
                    >
                      <span className="flex-1 text-left">More</span>
                      <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", !moreOpen && "-rotate-90")} />
                    </button>
                    {(moreOpen || route === "settings" || route === "about") &&
                      VIDEO_COLLECTION.map((item) => (
                        <NavItemButton key={item.key} item={item} active={route === item.key} collapsed={false} onNavigate={onNavigate} />
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {!collapsed && !video && (
          <div>
            <div className="mb-2 flex items-center justify-between px-3">
 <p className="text-[10px] font-medium text-ink3 ">Your playlists</p>
              <IconButton
                size="sm"
                aria-label="Create playlist"
                onClick={() => {
                  const n = `My playlist ${playlists.length + 1}`;
                  createPlaylist(n);
                  onNavigate("library");
                }}
              >
                <Plus className="h-3.5 w-3.5" />
              </IconButton>
            </div>
            <div className="space-y-0.5">
              {playlists.length === 0 && !creating && (
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className="w-full rounded-xl border border-dashed border-line px-3 py-2.5 text-left text-xs text-ink3 transition hover:border-accent hover:text-accent"
                >
                  + Create your first playlist
                </button>
              )}
              {creating && (
                <form
                  className="px-1 pb-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!name.trim()) return;
                    createPlaylist(name.trim());
                    setName("");
                    setCreating(false);
                    onNavigate("library");
                  }}
                >
                  <input
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => {
                      if (!name.trim()) setCreating(false);
                    }}
                    placeholder="Playlist name"
                    className="w-full rounded-lg border border-accent/60 bg-ink/5 px-2.5 py-1.5 text-xs text-ink outline-none placeholder:text-ink3"
                  />
                </form>
              )}
              {playlists.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onNavigate(`playlist:${p.id}` as RouteKey)}
                  data-active={route === `playlist:${p.id}` ? "true" : undefined}
                  className={cn(
                    "ab-nav-item focus-ring flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors duration-150 hover:bg-ink/[0.06]",
                    route === `playlist:${p.id}` && "bg-ink/[0.08]",
                  )}
                >
                  <Artwork alt={p.name} src={p.tracks[0]?.artwork} className="h-8 w-8 shrink-0" rounded="rounded-lg" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-ink2 group-hover:text-ink">{p.name}</span>
                    <span className="block truncate text-[10px] text-ink3">{p.tracks.length} tracks</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-1">
          {!collapsed && (
 <p className="mb-1 px-3 text-[10px] font-medium text-ink3 ">Collection</p>
          )}
          {(video ? VIDEO_COLLECTION : saved.signedIn ? COLLECTION.map((i) => (i.key === "favorites" ? { ...i, label: "Liked songs", icon: ThumbsUp } : i)) : COLLECTION).map((item) => (
            <NavItemButton
              key={item.key}
              item={item}
              active={route === item.key}
              collapsed={collapsed}
              badge={badgeFor(item.key)}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      </nav>
    </aside>
  );
});
