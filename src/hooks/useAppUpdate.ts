import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { ToastMessage } from "@/types";
import { formatBytes } from "@/utils/format";
import { confirmAction } from "@/components/Confirm";
import {
  checkForUpdate,
  downloadAndInstallApk,
  installedVersionLabel,
  releaseVersionLabel,
  type UpdateCheck,
} from "@/utils/updater";

type Toast = (text: string, tone?: ToastMessage["tone"]) => void;

export interface AppUpdate {
  /** Result of the most recent check; null until one has finished. */
  check: UpdateCheck | null;
  checking: boolean;
  downloading: boolean;
  /** 0..1 while the APK downloads, null when idle. */
  progress: number | null;
  /** Button text for the current update state. */
  label: string;
  /** One-line explanation of that state, shown under the buttons. */
  hint: string;
  /** Manual "Check for updates": fetches the feed right away. */
  refresh: () => Promise<void>;
  /** Button flow: confirm, download in-app, hand over to the installer. */
  runUpdate: () => Promise<void>;
}

interface UpdateState {
  check: UpdateCheck | null;
  checking: boolean;
  downloading: boolean;
  progress: number | null;
}

let state: UpdateState = { check: null, checking: false, downloading: false, progress: null };
const listeners = new Set<() => void>();
const announced = new Set<string>();
let inFlight: Promise<UpdateCheck | null> | null = null;

function emit() {
  for (const listener of listeners) listener();
}

function patch(next: Partial<UpdateState>) {
  state = { ...state, ...next };
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return state;
}

/** Shared check so several mounted screens never run duplicate requests. */
function runCheck(manual: boolean, toast?: Toast): Promise<UpdateCheck | null> {
  if (inFlight) return inFlight;
  if (state.checking || state.downloading) return Promise.resolve(state.check);

  patch({ checking: true });
  inFlight = checkForUpdate({ manual })
    .then((result) => {
      if (result) {
        patch({ check: result });
        if (result.status === "available") {
          const published = releaseVersionLabel(result.release);
          if (!announced.has(published)) {
            announced.add(published);
            toast?.(`New version ${published} is available`, "info");
          }
        }
      } else if (manual) {
        toast?.("Couldn't check, try again later", "error");
      }
      return result;
    })
    .finally(() => {
      inFlight = null;
      patch({ checking: false });
    });
  return inFlight;
}

async function startUpdate(toast: Toast): Promise<void> {
  const current = getSnapshot();
  if (current.downloading) return;

  const result = current.check ?? (await runCheck(true));
  if (!result) {
    toast("Couldn't check, try again later", "error");
    return;
  }

  const published = releaseVersionLabel(result.release);
  const installed = installedVersionLabel();

  if (result.status === "current") {
    toast(`You are on the latest version (${installed})`, "success");
    return;
  }
  if (result.status === "preparing") {
    toast(`${published} is preparing — try again shortly`, "info");
    return;
  }
  if (!result.release.apkUrl) {
    toast(`No Android package for ${published} yet`, "info");
    return;
  }

  const question =
    result.status === "unknown"
      ? `Cannot compare versions (installed ${installed}, published ${published}). Download it anyway?`
      : `Update AuraBeats ${installed} → ${published}? It downloads inside the app and opens the installer when it finishes.`;
  if (!(await confirmAction({ title: "Update AuraBeats?", message: question, confirmLabel: "Update", always: true, tone: "normal" }))) return;

  patch({ downloading: true, progress: 0 });
  try {
    await downloadAndInstallApk(result.release.apkUrl, (fraction) => {
      patch({ progress: fraction });
    });
    toast("Download complete — opening the installer", "success");
  } catch {
    // Last resort on devices where the in-app pipeline is blocked.
    toast("In-app download failed — opening the browser instead", "error");
    window.open(result.release.apkUrl, "_blank");
  } finally {
    patch({ downloading: false, progress: null });
  }
}

/**
 * Native-only update flow, shared by the app shell, the home screen and
 * Settings. Automatic checks run on app open and when the home screen is shown
 * (at most once a minute within this run) and never report network errors.
 * The manual check fetches the release feed immediately.
 */
export function useAppUpdate(enabled: boolean, toast: Toast, autoCheck = true): AppUpdate {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const toastRef = useRef(toast);
  toastRef.current = toast;

  useEffect(() => {
    if (!enabled || !autoCheck) return;
    void runCheck(false, toastRef.current);
  }, [enabled, autoCheck]);

  const refresh = useCallback(async () => {
    if (!enabled || state.checking || state.downloading) return;
    await runCheck(true, toastRef.current);
  }, [enabled]);

  const runUpdate = useCallback(async () => {
    if (!enabled || state.downloading) return;
    await startUpdate(toastRef.current);
  }, [enabled]);

  const installed = installedVersionLabel();
  const release = current.check?.release ?? null;
  const published = release ? releaseVersionLabel(release) : "";

  let label = "Download update";
  let hint = `Installed ${installed}. A newer version is checked through the GitHub release feed.`;

  if (current.downloading) {
    label = `Downloading update… ${current.progress !== null ? `${Math.round(current.progress * 100)}%` : ""}`;
    hint = "Downloading inside the app — Android's installer opens by itself when it finishes.";
  } else if (current.check?.status === "available" && release) {
    const size = formatBytes(release.apkBytes);
    label = `Update to ${published}`;
    hint = `${installed} installed → ${published} available${size ? ` · ${size}` : ""}. Downloads inside the app, then opens the installer.`;
  } else if (current.check?.status === "preparing" && release) {
    label = `${published} is preparing`;
    hint = `${published} is published but its Android package is still being attached. Try again in a few minutes.`;
  } else if (current.check?.status === "current") {
    label = `Up to date · ${installed}`;
    hint = `${installed} is the newest release. Playlists, history and downloads stay untouched.`;
  } else if (current.check?.status === "unknown" && release) {
    label = "Download update";
    hint = `Installed ${installed}, published ${published} — the two could not be compared, but you can still download it.`;
  }

  return {
    check: current.check,
    checking: current.checking,
    downloading: current.downloading,
    progress: current.progress,
    label,
    hint,
    refresh,
    runUpdate,
  };
}
