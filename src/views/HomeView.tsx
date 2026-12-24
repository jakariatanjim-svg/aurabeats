import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Heart, History, Loader2, Play, RefreshCw, ThumbsUp } from "lucide-react";
import { useSavedSongs } from "@/hooks/useSavedSongs";
import { useDiscoverFeed } from "@/hooks/useDiscoverFeed";
import { FeedCard, FeedCardSkeleton, FeedRow, FeedRowSkeleton, SquareCard } from "@/components/FeedCard";
import { IconButton } from "@/components/ui";
import { ErrorState } from "@/components/states";
import { usePlayer } from "@/hooks/usePlayer";
import { useAppUpdate } from "@/hooks/useAppUpdate";
import { isNative } from "@/services/video/net";

/** One column on phones (like the YouTube app), more as the screen grows. */
const GRID = "ab-stagger grid grid-cols-1 gap-x-4 gap-y-7 min-[560px]:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4";

export function HomeView(_props: { onNavigate?: (r: "search") => void }) {
  const { playAll, history, toast } = usePlayer();
  // Installed app: check the release feed whenever the home screen is shown.
  useAppUpdate(isNative, toast);
  // signed in to YouTube: built from your YouTube Music likes
  const saved = useSavedSongs();
  const favorites = saved.tracks;
  const Fav = saved.signedIn ? ThumbsUp : Heart;

  const feed = useDiscoverFeed(favorites, history);
  const hasFavourites = favorites.length > 0;
  // phones: YouTube Music's look — songs as lines, recent ones as covers
  const phone = usePhone();
  const recent = useMemo(() => {
    const seen = new Set<string>();
    return history.filter((t) => !seen.has(t.id) && seen.add(t.id)).slice(0, 15);
  }, [history]);

  // Infinite scroll: load the next page when the end of the feed comes near.
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef(feed.loadMore);
  loadMoreRef.current = feed.loadMore;
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMoreRef.current();
      },
      { rootMargin: "900px 0px" },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [feed.done]);

  return (
    <div className="space-y-8 pb-12 sm:space-y-10">
      {phone && recent.length >= 3 && (
        <section>
          <FeedHeader icon={<History className="h-5 w-5 text-accent" />} title="Listen again" subtitle="Songs you played recently" />
          <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {recent.map((t) => (
              <SquareCard key={t.id} track={t} context={recent} />
            ))}
          </div>
        </section>
      )}
      {/* For you — infinite, from favourites (= subscriptions) + listening */}
      <section>
        <FeedHeader
          icon={<Fav className="h-5 w-5 fill-current text-rose-500" />}
          title="For you"
          subtitle={hasFavourites ? `Songs like the ones you ${saved.signedIn ? "liked" : "hearted"}` : `Built only from songs you ${saved.signedIn ? "like" : "heart"}`}
          onPlayAll={feed.items.length ? () => playAll(feed.items, 0) : undefined}
          onRefresh={hasFavourites ? feed.refresh : undefined}
        />

        {!hasFavourites && !saved.loading && (
          <div className="blur-panel glass-inset mb-6 flex items-center gap-3 p-4">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-500/12 text-rose-500">
              <Fav className="h-5 w-5" />
            </span>
            <p className="text-[13px] leading-snug text-ink2 sm:text-sm">
              Tap <Fav className="inline h-3.5 w-3.5 -translate-y-px text-rose-500" /> on songs you like. For you then fills up with
              songs like them and more from those artists — nothing else.
            </p>
          </div>
        )}

        {feed.error && feed.items.length === 0 ? (
          <ErrorState message={feed.error} onRetry={feed.refresh} />
        ) : (
          <>
            {phone ? (
              <div className="space-y-0.5">
                {feed.items.map((t) => (
                  <FeedRow key={t.id} track={t} context={feed.items} />
                ))}
                {(feed.loading || (hasFavourites && !feed.done && feed.items.length === 0)) &&
                  Array.from({ length: feed.items.length ? 3 : 8 }).map((_, i) => <FeedRowSkeleton key={`s${i}`} />)}
              </div>
            ) : (
              <div className={GRID}>
                {feed.items.map((t) => (
                  <FeedCard key={t.id} track={t} context={feed.items} />
                ))}
                {(feed.loading || (hasFavourites && !feed.done && feed.items.length === 0)) &&
                  Array.from({ length: feed.items.length ? 3 : 6 }).map((_, i) => <FeedCardSkeleton key={`s${i}`} />)}
              </div>
            )}
            {hasFavourites && !feed.loading && feed.done && feed.items.length === 0 && (
              <div className="flex flex-col items-center gap-3 py-16 text-ink3">
                <p className="text-sm font-semibold">Nothing new right now</p>
                <button
                  type="button"
                  onClick={feed.refresh}
                  className="flex items-center gap-1.5 rounded-full border border-line px-4 py-2 text-sm font-semibold text-ink2 transition hover:border-accent hover:text-accent"
                >
                  <RefreshCw className="h-4 w-4" /> Refresh
                </button>
              </div>
            )}
            <div ref={sentinelRef} className="h-px" />
            {!feed.loading && !feed.done && feed.items.length > 0 && (
              <div className="mt-8 flex justify-center">
                <button
                  type="button"
                  onClick={() => void feed.loadMore()}
                  className="rounded-full border border-line px-5 py-2 text-sm font-semibold text-ink2 transition hover:border-accent hover:text-accent"
                >
                  Load more
                </button>
              </div>
            )}
            {feed.loading && feed.items.length > 0 && (
              <div className="mt-6 flex justify-center text-ink3">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            )}
            {feed.done && feed.items.length > 0 && (
              <p className="mt-10 text-center text-xs text-ink3">
                You're all caught up
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function FeedHeader({
  icon,
  title,
  subtitle,
  onPlayAll,
  onRefresh,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  onPlayAll?: () => void;
  onRefresh?: () => void;
}) {
  return (
    <div className="mb-4 flex items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-ink sm:text-2xl">
          {icon}
          <span data-tip={subtitle}>{title}</span>
        </h2>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {onRefresh && (
          <IconButton onClick={onRefresh} aria-label={`Refresh ${title}`} size="sm">
            <RefreshCw className="h-4 w-4" />
          </IconButton>
        )}
        {onPlayAll && (
          <button
            type="button"
            onClick={onPlayAll}
            className="inline-flex items-center gap-1.5 ab-primary rounded-full px-3.5 py-1.5 text-xs font-bold transition hover:opacity-90 active:opacity-80"
          >
            <Play className="h-3 w-3 fill-current" />
            Play all
          </button>
        )}
      </div>
    </div>
  );
}

function usePhone() {
  const q = "(max-width: 559px)";
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const f = () => setOn(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return on;
}
