/**
 * Shorts shelves, like YouTube's: one row of Shorts with a "Show more" arrow
 * that opens more rows (computers), a sideways row on phones. Home shows a
 * shelf at the top and more shelves further down the feed (`part` 1, 2, …),
 * each with different Shorts. A tap opens the Shorts player there.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Clapperboard } from "lucide-react";
import { Skeleton } from "@/components/ui";
import { ShortsSource, openShortsAt, type ShortItem } from "@/services/yt/shorts";
import { ytSession } from "@/services/yt/session";
import { routeToPath } from "@/routes";
import { cn } from "@/utils/cn";
import { fraction, useWatchProgress } from "@/services/video/progress";

const PER_SHELF = 18;

/** One growing list per account, shared by all the shelves on the page. */
let pool: { key: string; at: number; src: ShortsSource; list: ShortItem[]; loading: Promise<void> | null; done: boolean } | null = null;

async function shortsFor(part: number): Promise<ShortItem[]> {
  const key = ytSession()?.key ?? "anon";
  if (!pool || pool.key !== key || Date.now() - pool.at > 20 * 60 * 1000) {
    pool = { key, at: Date.now(), src: new ShortsSource(), list: [], loading: null, done: false };
  }
  const p = pool;
  const need = (part + 1) * PER_SHELF;
  for (let tries = 0; p.list.length < need && !p.done && tries < 6; tries++) {
    p.loading ??= p.src
      .more()
      .then((got) => {
        const ids = new Set(p.list.map((s) => s.id));
        const fresh = got.filter((s) => !ids.has(s.id));
        if (!got.length) p.done = true;
        p.list.push(...fresh);
      })
      .catch(() => void (p.done = true))
      .finally(() => (p.loading = null));
    await p.loading;
  }
  return p.list.slice(part * PER_SHELF, need);
}

export function ShortTile({ s, list, index, className }: { s: ShortItem; list: ShortItem[]; index: number; className?: string }) {
  // portrait-first fallbacks: a dead custom thumbnail or one hiccup must
  // not strand the tile on YouTube's grey placeholder
  const cands = [
    ...new Set([
      `https://i.ytimg.com/vi/${s.id}/oar2.jpg`,
      s.thumbnail?.startsWith("//") ? `https:${s.thumbnail}` : s.thumbnail,
      `https://i.ytimg.com/vi/${s.id}/hqdefault.jpg`,
      `https://i.ytimg.com/vi/${s.id}/mqdefault.jpg`,
    ]),
  ].filter((u): u is string => !!u);
  const [i, setI] = useState(0);
  useEffect(() => setI(0), [s.id]);
  // how much of this Short was watched
  const watched = useWatchProgress(s.id);
  const bar = fraction(watched, 0);
  return (
    <a href={routeToPath("video-shorts")} data-nav="true" onClick={() => openShortsAt(list, index)} className={cn("group block min-w-0", className)}>
      <span className="relative block aspect-[9/16] overflow-hidden rounded-2xl bg-ink/[0.06]">
        {i < cands.length && (
          <img
            src={cands[i]}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setI((v) => v + 1)}
            className="h-full w-full object-cover"
          />
        )}
        {/* the red bar: how much of this Short was watched */}
        {bar > 0.005 && bar < 0.98 && (
          <span className="absolute inset-x-0 bottom-0 h-1 bg-white/30">
            <span className="block h-full bg-red-600" style={{ width: `${Math.min(100, bar * 100)}%` }} />
          </span>
        )}
      </span>
      {s.title && <span className="mt-2 line-clamp-2 text-[14px] leading-snug font-semibold text-ink">{s.title}</span>}
      {s.views && <span className="mt-0.5 block text-[12px] text-ink3">{s.views}</span>}
    </a>
  );
}

/** How many tiles fit in one row of the computer grid (YouTube shows 6). */
function useColumns(ref: React.RefObject<HTMLElement | null>) {
  const [cols, setCols] = useState(6);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => setCols(Math.max(2, Math.min(6, Math.floor((el.clientWidth + 16) / (170 + 16)))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return cols;
}

/** A Shorts shelf for a ready list (search results, home). */
export function ShortsShelf({ list, title = "Shorts" }: { list: ShortItem[] | null; title?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const cols = useColumns(box);
  const [open, setOpen] = useState(false);
  if (list && !list.length) return null;
  const shown = list ? list.slice(0, open ? cols * 2 : cols) : [];
  const more = !!list && list.length > cols;
  return (
    <section>
      <div className="mb-3 flex items-center gap-2.5">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-red-600 text-white">
          <Clapperboard className="h-3.5 w-3.5" />
        </span>
        <h2 className="text-base font-semibold text-ink">{title}</h2>
        {more && (
          <button
            type="button"
            aria-label={open ? "Show fewer Shorts" : "Show more Shorts"}
            onClick={() => setOpen((o) => !o)}
            className="ml-auto cursor-pointer rounded-full p-1.5 text-ink3 transition-colors hover:bg-ink/[0.06] hover:text-ink"
          >
            <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
          </button>
        )}
      </div>
      {/* phones: a sideways row */}
      <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:hidden [&::-webkit-scrollbar]:hidden">
        {list
          ? list.map((s, i) => <ShortTile key={s.id} s={s} list={list} index={i} className="w-[42vw] max-w-[190px] shrink-0 snap-start" />)
          : Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="aspect-[9/16] w-[42vw] shrink-0 rounded-2xl!" />)}
      </div>
      {/* computers: one row, "Show more" opens two more */}
      <div ref={box} className="hidden sm:block">
        <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {list
            ? shown.map((s, i) => <ShortTile key={s.id} s={s} list={list} index={i} className="animate-fade-in" />)
            : Array.from({ length: cols }, (_, i) => <Skeleton key={i} className="aspect-[9/16] rounded-2xl!" />)}
        </div>
      </div>
    </section>
  );
}

/** Home: shelf number `part` (0 = the top one), each with different Shorts. */
export function ShortsRow({ part = 0 }: { part?: number }) {
  const [list, setList] = useState<ShortItem[] | null>(null);
  useEffect(() => {
    let alive = true;
    shortsFor(part)
      .then((l) => alive && setList(l))
      .catch(() => alive && setList([]));
    return () => {
      alive = false;
    };
  }, [part]);
  return <ShortsShelf list={list} />;
}
