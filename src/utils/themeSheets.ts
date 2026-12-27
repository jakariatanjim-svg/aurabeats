/**
 * Material UI and Liquid Glass each live in their own stylesheet. Both stay
 * loaded (the inactive one is prepared once the app is idle, so first paint
 * only pays for the active look), and every rule in both sheets is scoped
 * under [data-theme="material"] or [data-theme="liquid"] on <html> — so
 * only the active look ever matches, and switching is just the attribute.
 * (Sheets used to sleep via media="not all"; that left the wrong look
 * showing in some WebViews, so the attribute scoping carries it alone.)
 */
import materialCss from "@/themes/material.css?inline";
import liquidCss from "@/themes/liquid.css?inline";
import type { ThemeName } from "@/types";

const CSS: Record<ThemeName, string> = { material: materialCss, liquid: liquidCss };
const sheets: Partial<Record<ThemeName, HTMLStyleElement>> = {};
let active: ThemeName | null = null;
let idleQueued = false;

function sheet(name: ThemeName): HTMLStyleElement {
  let el = sheets[name];
  if (!el) {
    el = document.createElement("style");
    el.dataset.theme = name;
    el.textContent = CSS[name];
    document.head.appendChild(el);
    sheets[name] = el;
  }
  return el;
}

export function applyThemeSheet(name: ThemeName): void {
  if (active === name) return;
  sheet(name); // make sure the look being switched to is loaded
  active = name;
  // The attribute is what actually picks the look (all rules are scoped by
  // it), so set it here together with the sheet — never one without the other.
  document.documentElement.dataset.theme = name;
  glassLight(name === "liquid");
  if (idleQueued) return;
  idleQueued = true;
  const prepare = () => (Object.keys(CSS) as ThemeName[]).forEach(sheet);
  if ("requestIdleCallback" in window) window.requestIdleCallback(prepare, { timeout: 8000 });
  else setTimeout(prepare, 3000);
}

/* Liquid Glass, mouse only: the glass under the pointer catches the light
   where the pointer is (a soft highlight that follows it). One element at a
   time, at most once per frame; nothing runs in Material or on touch. */
let lit: HTMLElement | null = null;
let frame = 0;
let last: PointerEvent | null = null;
const unlight = () => {
  lit?.removeAttribute("data-lg-lit");
  lit = null;
};
const paint = () => {
  frame = 0;
  const e = last;
  if (!e) return;
  const el = (e.target as Element | null)?.closest?.<HTMLElement>(".blur-panel") ?? null;
  if (el !== lit) {
    unlight();
    lit = el;
  }
  if (!el) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty("--lg-x", `${Math.round(e.clientX - r.left)}px`);
  el.style.setProperty("--lg-y", `${Math.round(e.clientY - r.top)}px`);
  el.setAttribute("data-lg-lit", "");
};
const onMove = (e: PointerEvent) => {
  if (e.pointerType !== "mouse") return;
  last = e;
  if (!frame) frame = requestAnimationFrame(paint);
};
const onLeave = () => {
  last = null;
  unlight();
};
let lightOn = false;
function glassLight(on: boolean) {
  if (on === lightOn || typeof window === "undefined") return;
  if (on && !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  lightOn = on;
  if (on) {
    document.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
  } else {
    document.removeEventListener("pointermove", onMove);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    onLeave();
  }
}
