/**
 * What a player shows when the video is over (both players), like YouTube:
 *  - autoplay on and a next video → "Up next" with a short countdown,
 *    Cancel / Play now;
 *  - otherwise → Replay plus the next video as a card you can tap.
 * The small player (miniplayer) gets just the two round buttons.
 */
import { useEffect, useState } from "react";
import { Play, RotateCcw, SkipForward } from "lucide-react";
import { cn } from "@/utils/cn";
import { formatTime } from "@/utils/format";
import type { VideoItem } from "@/services/video/types";
import { routeToPath } from "@/routes";

const stop = {
  onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  onPointerUp: (e: React.PointerEvent) => e.stopPropagation(),
  onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
};

function RoundBtn({ label, onClick, children, big }: { label: string; onClick: () => void; children: React.ReactNode; big?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "flex items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/15 transition hover:bg-black/75 active:opacity-80",
        big ? "h-14 w-14" : "h-10 w-10",
      )}
    >
      {children}
    </button>
  );
}

export function EndScreen({
  next,
  suggestions,
  autoplay,
  onReplay,
  onNext,
  compact,
  touch,
}: {
  next: VideoItem | null | undefined;
  /** older YouTube style: a grid of suggestions over the player */
  suggestions?: VideoItem[];
  /** count down and play the next video by itself */
  autoplay: boolean;
  onReplay: () => void;
  onNext: () => void;
  /** miniplayer / tiny box: buttons only */
  compact?: boolean;
  touch?: boolean;
}) {
  const total = touch ? 5 : 8;
  const counting = autoplay && !!next && !compact;
  const [left, setLeft] = useState<number | null>(counting ? total : null);

  useEffect(() => {
    setLeft(counting ? total : null);
  }, [counting, next?.id, total]);
  useEffect(() => {
    if (left === null) return;
    if (left <= 0) {
      onNext();
      return;
    }
    const t = setTimeout(() => setLeft((s) => (s === null ? null : s - 1)), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);

  if (compact) {
    return (
      <div className="absolute inset-0 z-[6] flex items-center justify-center gap-3 bg-black/55" {...stop}>
        <RoundBtn label="Replay" onClick={onReplay}>
          <RotateCcw className="h-5 w-5" />
        </RoundBtn>
        {next && (
          <RoundBtn label="Next video" onClick={onNext}>
            <SkipForward className="h-5 w-5 fill-current" />
          </RoundBtn>
        )}
      </div>
    );
  }

  // suggestions grid over the player (the older YouTube end screen):
  // tap any of them to go there; autoplay still counts down to `next`
  const grid = (suggestions ?? []).slice(0, 8);
  if (grid.length) {
    return (
      <div className="absolute inset-0 z-[6] flex animate-fade-in flex-col overflow-hidden bg-black/85 [container-type:size]" {...stop}>
        {next?.thumbnail && <img src={next.thumbnail} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-20 blur-2xl" />}
        <div className="relative flex items-center justify-between gap-2 px-[4cqw] pt-[3.5cqh]">
          <p className="text-[clamp(0.7rem,4cqh,0.85rem)] font-semibold text-white/75">
            {left !== null ? (
              <>
                Up next in <span className="font-semibold text-white tabular-nums">{left}</span>
              </>
            ) : (
              "Up next"
            )}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            {left !== null && (
              <button type="button" onClick={() => setLeft(null)} className="rounded-full bg-white/15 px-3.5 py-1.5 text-[clamp(0.7rem,3.6cqh,0.85rem)] font-bold text-white transition hover:bg-white/25">
                Cancel
              </button>
            )}
            <button
              type="button"
              onClick={onReplay}
              className="flex items-center gap-1.5 rounded-full bg-white/15 px-3.5 py-1.5 text-[clamp(0.7rem,3.6cqh,0.85rem)] font-bold text-white transition hover:bg-white/25"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Replay
            </button>
          </div>
        </div>
        <div className="relative grid min-h-0 flex-1 grid-cols-2 content-start gap-[2.5cqw] overflow-y-auto px-[4cqw] py-[3cqh] sm:grid-cols-4">
          {grid.map((v) => (
            <a key={v.id} href={routeToPath(`watch:${v.id}`)} data-nav="true" className="group/sug block min-w-0" aria-label={v.title}>
              <span className="relative block aspect-video overflow-hidden rounded-lg bg-black ring-1 ring-white/20 transition group-hover/sug:ring-2 group-hover/sug:ring-white">
                {v.thumbnail && <img src={v.thumbnail} alt="" loading="lazy" className="h-full w-full object-cover transition duration-300 group-hover/sug:scale-105" />}
                {next && v.id === next.id && (
                  <span className="absolute top-1.5 left-1.5 rounded bg-accent px-1.5 py-px text-[10px] font-bold text-black">NEXT</span>
                )}
                {v.duration > 0 && (
                  <span className="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1 py-px text-[11px] font-bold tabular-nums">{formatTime(v.duration)}</span>
                )}
              </span>
              <span className="mt-1 line-clamp-2 text-[clamp(0.65rem,3.4cqh,0.8rem)] leading-snug font-semibold text-white">{v.title}</span>
              {v.author && <span className="block truncate text-[clamp(0.6rem,3cqh,0.72rem)] text-white/60">{v.author}</span>}
            </a>
          ))}
        </div>
      </div>
    );
  }

  const ring = 2 * Math.PI * 22;
  return (
    <div className="absolute inset-0 z-[6] flex animate-fade-in items-center justify-center overflow-hidden [container-type:size]" {...stop}>
      {/* the next video's picture, blurred, hides YouTube's own end screen */}
      <div className="absolute inset-0 bg-black/80" />
      {next?.thumbnail && <img src={next.thumbnail} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-25 blur-2xl" />}

      {next ? (
        <div className="relative flex w-full max-w-[34rem] flex-col items-center gap-[min(0.75rem,3cqh)] px-4 pb-[min(3rem,10cqh)] text-center">
          <p className="text-[clamp(0.7rem,4cqh,0.85rem)] font-semibold text-white/75">
            {left !== null ? (
              <>
                Up next in <span className="font-semibold text-white tabular-nums">{left}</span>
              </>
            ) : (
              "Up next"
            )}
          </p>
          <button
            type="button"
            onClick={onNext}
            aria-label={`Play next: ${next.title}`}
            className="group/next relative block aspect-video h-[min(9.5rem,30cqh)] overflow-hidden rounded-xl bg-black shadow-2xl ring-1 ring-white/20 transition hover:ring-2 hover:ring-white"
          >
            <img src={next.thumbnail} alt="" className="h-full w-full object-cover transition duration-300 group-hover/next:scale-105" />
            <span className="absolute inset-0 flex items-center justify-center bg-black/25">
              <span className="relative flex h-12 w-12 items-center justify-center">
                {left !== null && (
                  <svg viewBox="0 0 48 48" className="absolute inset-0 h-full w-full -rotate-90">
                    <circle cx="24" cy="24" r="22" fill="none" stroke="rgb(255 255 255 / 0.25)" strokeWidth="3" />
                    <circle
                      cx="24"
                      cy="24"
                      r="22"
                      fill="none"
                      stroke="white"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeDasharray={ring}
                      strokeDashoffset={ring * (left / total)}
                      style={{ transition: "stroke-dashoffset 1s linear" }}
                    />
                  </svg>
                )}
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60">
                  <Play className="ml-0.5 h-5 w-5 fill-current" />
                </span>
              </span>
            </span>
            {next.duration > 0 && (
              <span className="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1 py-px text-[11px] font-bold tabular-nums">{formatTime(next.duration)}</span>
            )}
          </button>
          <div className="w-full min-w-0">
            <p className="line-clamp-2 text-[clamp(0.8rem,5cqh,1rem)] leading-snug font-bold text-white">{next.title}</p>
            {next.author && <p className="truncate text-[clamp(0.7rem,4cqh,0.8rem)] text-white/65">{next.author}</p>}
          </div>
          <div className="flex items-center gap-2">
            {left !== null ? (
              <>
                <button type="button" onClick={() => setLeft(null)} className="rounded-full bg-white/15 px-4 py-2 text-sm font-bold text-white transition hover:bg-white/25">
                  Cancel
                </button>
                <button type="button" onClick={onNext} className="rounded-full bg-white px-4 py-2 text-sm font-bold text-black transition hover:bg-white/85">
                  Play now
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onReplay}
                  className="flex items-center gap-1.5 rounded-full bg-white/15 px-4 py-2 text-sm font-bold text-white transition hover:bg-white/25"
                >
                  <RotateCcw className="h-4 w-4" /> Replay
                </button>
                <button
                  type="button"
                  onClick={onNext}
                  className="flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-bold text-black transition hover:bg-white/85"
                >
                  <SkipForward className="h-4 w-4 fill-current" /> Next
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="relative flex flex-col items-center gap-2">
          <RoundBtn label="Replay" onClick={onReplay} big>
            <RotateCcw className="h-7 w-7" />
          </RoundBtn>
          <span className="text-sm font-bold text-white/80">Replay</span>
        </div>
      )}
    </div>
  );
}
