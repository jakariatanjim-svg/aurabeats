/**
 * The player inside one Short. Website: YouTube's official player (no
 * controls, looping). App: the ad-free streams in a plain <video> (HLS when
 * YouTube offers it, else one file, else picture + sound kept in step).
 */
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { storage } from "@/utils/storage";
import { getVideo } from "@/services/video/api";
import { audioFor, type StreamSet } from "@/services/video/types";
import { getVideoSettings } from "@/services/video/settings";
import { attachHls } from "./hls";

import type { ChunkTrack } from "./chunked";
import { chunkedOk, useChunkedSrc } from "./useChunked";
import { loadYT, YT_ERRORS, YTState, type YTPlayer } from "./yt";
import { allowAutoplay, createEmbedFrame } from "./embedFrame";

export interface ShortChoice {
  id: string;
  label: string;
}

/** What the ⋮ menu can change. */
export interface ShortOptions {
  qualities: ShortChoice[];
  quality: string;
  captions: ShortChoice[];
  caption: string | null;
  rates: number[];
  rate: number;
}

export interface ShortHandle {
  toggle: () => void;
  pause: () => void;
  seekBy: (s: number) => void;
  /** jump to a time (seconds) */
  seekTo: (t: number) => void;
  options: () => ShortOptions;
  setQuality: (id: string) => void;
  setCaption: (id: string | null) => void;
  setRate: (r: number) => void;
}

export interface ShortPlayerProps {
  id: string;
  muted: boolean;
  /** 0..1 */
  volume?: number;
  onState: (s: { playing: boolean; time: number; duration: number; failed?: string }) => void;
  ref?: Ref<ShortHandle>;
}

const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

/* --------------------------------- website -------------------------------- */

/**
 * Website Shorts: YouTube's official iframe in a strict 9:16 frame.
 * No zoom / size hacks — YouTube retired setPlaybackQuality() and chooses
 * quality from the real player size, so stretching the iframe made Shorts
 * look like letterboxed normal videos.
 */
export function EmbedShort({ id, muted, volume = 1, onState, ref }: ShortPlayerProps) {
  const host = useRef<HTMLDivElement>(null);
  const p = useRef<YTPlayer | null>(null);
  const cb = useRef({ onState });
  cb.current = { onState };
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const volRef = useRef(volume);
  volRef.current = volume;
  const rateRef = useRef(1);
  const [cc, setCc] = useState<string | null>(null);
  const ccRef = useRef(cc);
  ccRef.current = cc;
  const tracks = useRef<ShortChoice[]>([]);

  useEffect(() => {
    let alive = true;
    let probed = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let stopAllow: (() => void) | undefined;
    const hostEl = host.current;
    if (!hostEl) return;
    // our own frame with the autoplay permission before it loads, so a
    // Short opened by a swipe/click starts with sound (see YouTubeDock)
    const el = createEmbedFrame(id, {
      autoplay: 1,
      controls: 0,
      rel: 0,
      playsinline: 1,
      iv_load_policy: 3,
      disablekb: 1,
      fs: 0,
      cc_load_policy: 0,
    });
    hostEl.appendChild(el);
    stopAllow = allowAutoplay(hostEl);
    loadYT()
      .then((YT) => {
        if (!alive) return;
        new YT.Player(el, {
          host: "https://www.youtube-nocookie.com",
          videoId: id,
          width: "100%",
          height: "100%",
          // no playlist / loop parameters: they turn the embed into a playlist
          // with its own previous / next buttons. Looping is done below.
          playerVars: { autoplay: 1, controls: 0, rel: 0, playsinline: 1, iv_load_policy: 3, disablekb: 1, fs: 0, cc_load_policy: 0, enablejsapi: 1, origin: window.location.origin },
          events: {
            onReady: (e) => {
              if (!alive) return;
              p.current = e.target;
              e.target.setVolume(Math.round(volRef.current * 100));
              e.target.setPlaybackRate(rateRef.current);
              if (mutedRef.current) e.target.mute();
              else e.target.unMute();
              e.target.playVideo();
              timer = setInterval(() => {
                const pl = p.current;
                if (!pl) return;
                try {
                  cb.current.onState({ playing: pl.getPlayerState() === 1, time: pl.getCurrentTime() || 0, duration: pl.getDuration() || 0 });
                } catch {
                  /* player gone */
                }
              }, 250);
            },
            onStateChange: (e) => {
              // captions are only listed once their part is loaded: load it
              // quietly once, note the tracks, hide them again (unless chosen)
              if (e.data === YTState.PLAYING && !probed) {
                probed = true;
                e.target.loadModule("captions");
                setTimeout(() => {
                  if (!alive || !p.current) return;
                  try {
                    const list = p.current.getOption("captions", "tracklist");
                    if (Array.isArray(list) && list.length) tracks.current = (list as { languageCode: string; displayName: string }[]).map((t) => ({ id: t.languageCode, label: t.displayName }));
                    if (!ccRef.current) p.current.unloadModule?.("captions");
                  } catch {
                    /* no captions */
                  }
                }, 1500);
              }
              // a Short loops, like on YouTube
              if (e.data === YTState.ENDED) {
                e.target.seekTo(0, true);
                e.target.playVideo();
              }
            },
            // the browser wants a tap before sound: start right away and turn
            // the sound on by itself at the very first touch / click / key
            // (the sound button never flips to muted)
            onAutoplayBlocked: () => {
              if (!alive || !p.current) return;
              p.current.mute();
              p.current.playVideo();
              const unmute = () => {
                for (const t of ["pointerdown", "keydown", "wheel", "touchstart"]) window.removeEventListener(t, unmute, true);
                if (alive && !mutedRef.current) p.current?.unMute();
              };
              for (const t of ["pointerdown", "keydown", "wheel", "touchstart"]) window.addEventListener(t, unmute, true);
            },
            onApiChange: () => {
              try {
                const list = p.current?.getOption("captions", "tracklist");
                if (Array.isArray(list)) tracks.current = (list as { languageCode: string; displayName: string }[]).map((t) => ({ id: t.languageCode, label: t.displayName }));
              } catch {
                /* no captions */
              }
            },
            onError: (e) => alive && cb.current.onState({ playing: false, time: 0, duration: 0, failed: YT_ERRORS[e.data] ?? `YouTube error ${e.data}` }),
          },
        });
      })
      .catch(() => alive && cb.current.onState({ playing: false, time: 0, duration: 0, failed: "Couldn't load the YouTube player" }));
    return () => {
      alive = false;
      clearInterval(timer);
      stopAllow?.();
      try {
        p.current?.destroy();
      } catch {
        /* already gone */
      }
      p.current = null;
      el.remove();
    };
  }, [id]);

  useEffect(() => {
    const pl = p.current;
    if (!pl) return;
    if (muted) {
      pl.mute();
      return;
    }
    pl.unMute();
    // the iframe may refuse sound until a touch lands in the page:
    // keep retrying on the next gestures while sound is wanted
    const go = () => {
      if (!mutedRef.current) p.current?.unMute();
    };
    for (const t of ["pointerdown", "keydown", "touchstart"]) window.addEventListener(t, go, true);
    return () => {
      for (const t of ["pointerdown", "keydown", "touchstart"]) window.removeEventListener(t, go, true);
    };
  }, [muted]);
  useEffect(() => {
    try {
      p.current?.setVolume(Math.round(volume * 100));
    } catch {
      /* not ready */
    }
  }, [volume]);

  useImperativeHandle(ref, () => ({
    toggle: () => {
      const pl = p.current;
      if (!pl) return;
      try {
        const state = pl.getPlayerState();
        if (state === 1) pl.pauseVideo();
        else {
          // ended players stay ended on a bare playVideo(): restart them
          if (state === 0) pl.seekTo(0, true);
          pl.playVideo();
          if (!mutedRef.current) pl.unMute();
        }
      } catch {
        /* player not ready */
      }
    },
    pause: () => p.current?.pauseVideo(),
    seekBy: (s) => {
      const pl = p.current;
      if (!pl) return;
      const d = pl.getDuration() || 0;
      pl.seekTo(Math.max(0, Math.min(d ? d - 0.3 : Infinity, (pl.getCurrentTime() || 0) + s)), true);
    },
    seekTo: (t) => {
      const pl = p.current;
      if (!pl) return;
      const d = pl.getDuration() || 0;
      pl.seekTo(Math.max(0, Math.min(d ? d - 0.3 : Infinity, t)), true);
    },
    options: () => {
      const pl = p.current;
      let rates = RATES;
      let rate = 1;
      try {
        rates = pl?.getAvailablePlaybackRates()?.length ? pl.getAvailablePlaybackRates() : RATES;
        rate = pl?.getPlaybackRate() || 1;
        const list = pl?.getOption("captions", "tracklist");
        if (Array.isArray(list) && list.length) tracks.current = (list as { languageCode: string; displayName: string }[]).map((t) => ({ id: t.languageCode, label: t.displayName }));
      } catch {
        /* not ready */
      }
      return {
        // YouTube's IFrame API no longer supports choosing a quality.
        qualities: [{ id: "auto", label: "Auto" }],
        quality: "auto",
        captions: tracks.current,
        caption: cc,
        rates,
        rate,
      };
    },
    setQuality: () => {},
    setCaption: (lang) => {
      const pl = p.current;
      if (!pl) return;
      if (lang) {
        pl.loadModule("captions");
        pl.setOption("captions", "track", { languageCode: lang });
      } else pl.setOption("captions", "track", {});
      setCc(lang);
    },
    setRate: (r) => {
      rateRef.current = r;
      p.current?.setPlaybackRate(r);
    },
  }));

  return (
    <div className="absolute inset-0 overflow-hidden">
      <div ref={host} className="absolute inset-0 [&>iframe]:h-full [&>iframe]:w-full" />
    </div>
  );
}

/* ----------------------------------- app ---------------------------------- */

type Pick = { hls: string } | { src: string } | { video: ChunkTrack; audio: ChunkTrack } | null;
type Level = { height: number; avc: boolean; pick: Exclude<Pick, null> };

/** Playable heights, best first: picture + sound files, else single files; HLS last. */
function levelsOf(s: StreamSet): Level[] {
  // Include every codec/height the video offers; canPlayType() rejects 5K/8K
  // AV1/VP9 on some Android WebViews even when playback works.
  const audio = audioFor(s.audio).sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
  // the level is the label's number ("1080p"), which is right for upright videos too
  const lv = (x: { label: string; height: number }) => parseInt(x.label, 10) || x.height;
  const byH = new Map<number, Level & { avc: boolean }>();
  if (audio) {
    for (const v of s.video) {
      const h = lv(v);
      if (!h) continue;
      const avc = /avc1/.test(v.mime);
      const cur = byH.get(h);
      // H.264 first (hardware decoding on every phone)
      if (!cur || (avc && !cur.avc)) byH.set(h, { height: h, avc, pick: { video: { url: v.url, mime: v.mime, layout: v.layout }, audio: { url: audio.url, mime: audio.mime, layout: audio.layout } } });
    }
  }
  for (const m of s.muxed) {
    const h = lv(m);
    if (h && !byH.has(h)) byH.set(h, { height: h, avc: /avc1/.test(m.mime), pick: { src: m.url } });
  }
  const out: Level[] = [...byH.values()].sort((a, b) => b.height - a.height);
  if (!out.length && s.hls) out.push({ height: 0, avc: false, pick: { hls: s.hls } });
  return out;
}

/**
 * Auto: the best hardware-decoded (H.264) level up to 1080p — a Short
 * fills a phone screen, and AV1/VP9 can end up software-decoded, which
 * heats the phone. Data-saver, slow connections and very low-memory
 * phones start lower, like the main player; a manual pick still wins.
 */
const autoLevel = (l: Level[]) => {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const conn = (nav as Navigator & { connection?: { saveData?: boolean; effectiveType?: string; type?: string } }).connection;
  let cap = 1080;
  if (conn?.saveData || (getVideoSettings().dataSaver && conn?.type === "cellular")) cap = 480;
  else if (/2g/.test(conn?.effectiveType ?? "")) cap = 360;
  else if (conn?.effectiveType === "3g") cap = 480;
  else if (nav.deviceMemory && nav.deviceMemory <= 2) cap = 720;
  const under = l.filter((x) => x.height <= cap);
  const pool = under.length ? under : l;
  return pool.find((x) => x.avc) ?? pool[0];
};

export function NativeShort({ id, muted, volume = 1, onState, ref }: ShortPlayerProps) {
  const v = useRef<HTMLVideoElement>(null);
  const a = useRef<HTMLAudioElement>(null);
  const [levels, setLevels] = useState<Level[] | null>(null);
  const [qPref, setQPref] = useState<string>(() => storage.get<string>("shorts:quality:app", "auto"));
  const [rate, setRateState] = useState(1);
  const startAt = useRef(0);
  // bumped on every toggle: stale play-recovery listeners check it
  const playToken = useRef(0);
  const cb = useRef(onState);
  cb.current = onState;

  useEffect(() => {
    let alive = true;
    setLevels(null);
    getVideo(id)
      .then((d) => {
        if (!alive) return;
        const l = levelsOf(d.streams);
        setLevels(l);
        if (!l.length) cb.current({ playing: false, time: 0, duration: 0, failed: "No playable stream" });
      })
      .catch((e: unknown) => alive && cb.current({ playing: false, time: 0, duration: 0, failed: e instanceof Error ? e.message : "Couldn't load" }));
    return () => {
      alive = false;
    };
  }, [id]);

  const level = levels?.length ? (qPref === "auto" ? autoLevel(levels) : (levels.find((l) => l.height <= Number(qPref)) ?? levels[levels.length - 1])) : undefined;
  const pick = level?.pick ?? null;
  // Picture + sound go piece by piece into ONE <video> (one clock, like
  // YouTube): no second sound player to keep in step — that drift and the
  // re-syncing was the stuck sound / frozen Short. A Short needs no
  // background play, so this is fine in the app. Falls back to the two
  // players with plain file addresses when it can't work.
  const [comboOff, setComboOff] = useState(false);
  useEffect(() => setComboOff(false), [id]);
  const comboTracks = pick && "audio" in pick && !comboOff ? [pick.video, pick.audio] : [];
  const combo = comboTracks.length === 2 && chunkedOk(comboTracks);
  const dual = !!pick && "audio" in pick && !combo;
  useChunkedSrc(v, combo ? comboTracks : [], {
    startHint: () => startAt.current,
    onPlain: (at) => {
      startAt.current = at;
      setComboOff(true);
    },
  });

  // attach the picked streams (again after a quality change, at the same moment)
  useEffect(() => {
    const el = v.current;
    if (!el || !pick) return;
    let stop = () => {};
    let alive = true;
    if ("hls" in pick) {
      attachHls(el, pick.hls, (why) => alive && cb.current({ playing: false, time: 0, duration: 0, failed: why })).then((s) => (alive ? (stop = s) : s()));
    } else if (!combo) {
      el.src = "src" in pick ? pick.src : pick.video.url;
      if (a.current && dual) a.current.src = pick.audio.url;
    }
    const master = () => (dual ? a.current : el);
    const m0 = master();
    const resume = startAt.current;
    const onMeta = () => {
      if (resume && m0 && Math.abs(m0.currentTime - resume) > 0.5) m0.currentTime = resume;
      if (dual && resume) el.currentTime = resume;
    };
    m0?.addEventListener("loadedmetadata", onMeta, { once: true });
    // plays straight away with sound (the app allows it, see MainActivity);
    // should the phone still refuse, it starts at the very next touch
    let retry = () => {};
    const play = () =>
      m0?.play().catch((e: unknown) => {
        if (!alive || !m0 || (e as { name?: string })?.name !== "NotAllowedError") return;
        retry = () => {
          for (const t of ["pointerdown", "keydown"]) window.removeEventListener(t, go, true);
        };
        const go = () => {
          retry();
          if (alive && m0.paused) void m0.play().catch(() => {});
        };
        for (const t of ["pointerdown", "keydown"]) window.addEventListener(t, go, true);
      });
    void play();
    if (dual) el.play().catch(() => {});

    // two players (fallback only): the picture follows the sound; if either
    // has to wait for data, the other waits too instead of running ahead
    let heldForPicture = false;
    // brief stalls are normal while loading: hold the other player only
    // if the wait lasts, instead of pausing on every hiccup
    let soundWaitTimer: ReturnType<typeof setTimeout> | undefined;
    let pictureWaitTimer: ReturnType<typeof setTimeout> | undefined;
    const onSoundWait = () => {
      if (!dual) return;
      clearTimeout(soundWaitTimer);
      soundWaitTimer = setTimeout(() => {
        if (dual && !m0?.paused) el.pause();
      }, 700);
    };
    const onSoundPlaying = () => {
      clearTimeout(soundWaitTimer);
      if (!dual || !m0) return;
      if (Math.abs(el.currentTime - m0.currentTime) > 0.15) el.currentTime = m0.currentTime;
      el.play().catch(() => {});
    };
    const onPictureWait = () => {
      if (!dual || !m0 || m0.paused) return;
      clearTimeout(pictureWaitTimer);
      pictureWaitTimer = setTimeout(() => {
        if (dual && m0 && !m0.paused) {
          heldForPicture = true;
          m0.pause();
        }
      }, 700);
    };
    const onPictureReady = () => {
      clearTimeout(pictureWaitTimer);
      if (!heldForPicture || !m0) return;
      heldForPicture = false;
      void m0.play().catch(() => {});
    };
    if (dual && m0) {
      m0.addEventListener("waiting", onSoundWait);
      m0.addEventListener("playing", onSoundPlaying);
      el.addEventListener("waiting", onPictureWait);
      el.addEventListener("canplay", onPictureReady);
    }
    const t0 = performance.now();
    const timer = setInterval(() => {
      if (document.hidden) return;
      const m = master();
      if (!m) return;
      // Combo picture playing with zero decoded audio bytes: the sound
      // lane never produced sound — fall back to the plain two players.
      if (combo && !m.paused && performance.now() - t0 > 3000) {
        const decoded = (el as unknown as { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount;
        if (decoded === 0) {
          setComboOff(true);
          return;
        }
      }
      // only a real drift is corrected (each correction makes the picture skip)
      if (dual && !m.paused && !el.seeking && Math.abs(el.currentTime - m.currentTime) > 0.4) el.currentTime = m.currentTime;
      startAt.current = m.currentTime;
      cb.current({ playing: !m.paused || heldForPicture, time: m.currentTime, duration: Number.isFinite(m.duration) ? m.duration : 0 });
    }, 250);
    const onEnd = () => {
      const m = master();
      if (!m) return;
      m.currentTime = 0;
      if (dual) el.currentTime = 0;
      void m.play().catch(() => {});
      if (dual) void el.play().catch(() => {});
    };
    m0?.addEventListener("ended", onEnd);
    return () => {
      alive = false;
      retry();
      clearInterval(timer);
      clearTimeout(soundWaitTimer);
      clearTimeout(pictureWaitTimer);
      m0?.removeEventListener("ended", onEnd);
      m0?.removeEventListener("loadedmetadata", onMeta);
      if (m0) {
        m0.removeEventListener("waiting", onSoundWait);
        m0.removeEventListener("playing", onSoundPlaying);
      }
      el.removeEventListener("waiting", onPictureWait);
      el.removeEventListener("canplay", onPictureReady);
      stop();
      el.pause();
      if (!combo) el.removeAttribute("src");
      a.current?.pause();
      a.current?.removeAttribute("src");
    };
  }, [pick, combo, dual]);

  useEffect(() => {
    if (a.current) a.current.muted = muted;
    if (v.current) v.current.muted = dual || muted;
  }, [muted, dual, pick, combo]);
  useEffect(() => {
    if (a.current) a.current.volume = volume;
    if (v.current) v.current.volume = volume;
  }, [volume, dual, pick, combo]);

  useEffect(() => {
    if (v.current) v.current.playbackRate = rate;
    if (a.current) a.current.playbackRate = rate;
  }, [rate, pick, combo]);

  useImperativeHandle(ref, () => ({
    toggle: () => {
      const el = v.current;
      const m = dual ? a.current : el;
      if (!el || !m) return;
      // sound playing but picture held paused counts as "needs play":
      // deciding on the master alone toggled the wrong way on stalls
      const pictureStuck = dual && el.paused && !m.paused;
      playToken.current++;
      if (!m.paused && !pictureStuck) {
        m.pause();
        if (dual) el.pause();
        return;
      }
      // Play, and recover if it refuses: an ended element restarts, a
      // drifted picture re-seats on the sound, and a blocked play
      // retries on the next touch instead of staying frozen until
      // the next Short.
      if (m.ended) m.currentTime = 0;
      if (dual && el.ended) el.currentTime = m.currentTime;
      const token = playToken.current;
      const attempt = () => {
        if (dual && Math.abs(el.currentTime - m.currentTime) > 0.3) el.currentTime = m.currentTime;
        void m.play().catch(() => {});
        if (dual) void el.play().catch(() => {});
      };
      attempt();
      setTimeout(() => {
        if (playToken.current !== token || !m.paused) return;
        const go = () => {
          window.removeEventListener("pointerdown", go, true);
          window.removeEventListener("keydown", go, true);
          if (playToken.current === token) attempt();
        };
        window.addEventListener("pointerdown", go, true);
        window.addEventListener("keydown", go, true);
      }, 350);
    },
    pause: () => {
      a.current?.pause();
      v.current?.pause();
    },
    seekBy: (s) => {
      const el = v.current;
      const m = dual ? a.current : el;
      if (!el || !m) return;
      const t = Math.max(0, Math.min((m.duration || Infinity) - 0.3, m.currentTime + s));
      m.currentTime = t;
      if (dual) el.currentTime = t;
    },
    seekTo: (to) => {
      const el = v.current;
      const m = dual ? a.current : el;
      if (!el || !m) return;
      const t = Math.max(0, Math.min((m.duration || Infinity) - 0.3, to));
      m.currentTime = t;
      if (dual) el.currentTime = t;
    },
    options: () => ({
      qualities: [{ id: "auto", label: "Auto" }, ...(levels ?? []).filter((l) => l.height).map((l) => ({ id: String(l.height), label: `${l.height}p` }))],
      quality: qPref,
      captions: [],
      caption: null,
      rates: RATES,
      rate,
    }),
    setQuality: (q) => {
      setQPref(q);
      storage.set("shorts:quality:app", q);
    },
    setCaption: () => {},
    setRate: (r) => setRateState(r),
  }));

  return (
    <>
      <video ref={v} playsInline muted={dual || muted} loop={!dual && !combo} className="absolute inset-0 h-full w-full object-contain" />
      {dual && <audio ref={a} preload="auto" />}
    </>
  );
}
