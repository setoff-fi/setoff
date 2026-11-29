// The judge tour panel: four steps over the six requirements and the netting STARK. It moves the app to the page that proves the requirement and
// brings the proof into view. The step survives reloads within the tab (sessionStorage).
import { useCallback, useEffect, useRef, useState } from "react";
import { TOUR, routePath } from "./tour.ts";

const KEY = "setoff-tour-step";
const EVENT = "setoff-tour";

export function startTour(step = 0) {
  sessionStorage.setItem(KEY, String(step));
  window.dispatchEvent(new CustomEvent(EVENT));
}

function readStep(): number | undefined {
  const v = sessionStorage.getItem(KEY);
  const n = v === null ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 && n < TOUR.length ? n : undefined;
}

/** Waits for `selector` to exist (pages render after their chain reads), then scrolls to it and outlines it. */
function focusTarget(selector: string) {
  let tries = 0;
  let moved = false;
  let focused: HTMLElement | undefined;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const stop = () => (moved = true);
  window.addEventListener("wheel", stop, { passive: true, once: true });
  window.addEventListener("touchmove", stop, { passive: true, once: true });
  const id = setInterval(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (el || ++tries > 40) clearInterval(id);
    if (!el) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const scroll = () => !moved && el.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    scroll();
    // Content above the target may still be arriving from the chain: settle the scroll again.
    timers.push(setTimeout(scroll, 1200), setTimeout(scroll, 2600));
    focused = el;
    el.classList.add("tour-focus");
    timers.push(setTimeout(() => el.classList.remove("tour-focus"), 3600));
  }, 150);
  return () => {
    clearInterval(id);
    timers.forEach(clearTimeout);
    focused?.classList.remove("tour-focus");
    window.removeEventListener("wheel", stop);
    window.removeEventListener("touchmove", stop);
  };
}

export function TourButton({ className = "ghost", label = "Judge tour" }: { className?: string; label?: string }) {
  return (
    <button type="button" className={className} onClick={() => startTour(0)}>
      {label}
    </button>
  );
}

export function Tour() {
  const [step, setStep] = useState<number | undefined>(readStep);
  // Small once the visitor works with the page (a click or a scroll of their own), full again on each new step.
  const [mini, setMini] = useState(false);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    const on = () => setStep(readStep());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);

  const go = useCallback((n: number | undefined) => {
    if (n === undefined) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, String(n));
    setStep(n);
  }, []);

  // Move to the step's page and bring its proof into view.
  useEffect(() => {
    document.body.classList.toggle("tour-on", step !== undefined);
    setMini(false);
    if (step === undefined) return;
    const s = TOUR[step];
    const current = window.location.hash.replace(/^#/, "") || "/";
    if (current !== s.route) window.location.hash = s.route;
    // The app scrolls to the top on a route change: focus after it.
    let cancel = () => {};
    const t = setTimeout(() => (cancel = focusTarget(s.target)), routePath(current) === routePath(s.route) ? 0 : 120);
    return () => {
      clearTimeout(t);
      cancel();
    };
  }, [step]);

  useEffect(() => {
    if (step === undefined) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") go(undefined);
    };
    const away = (e: Event) => {
      if (!panel.current?.contains(e.target as Node)) setMini(true);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", away);
    window.addEventListener("wheel", away, { passive: true });
    window.addEventListener("touchmove", away, { passive: true });
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("wheel", away);
      window.removeEventListener("touchmove", away);
    };
  }, [step, go]);

  if (step === undefined) return null;
  const s = TOUR[step];
  const last = step === TOUR.length - 1;
  const nav = (
    <div className="tour-nav">
      <button type="button" className="ghost" onClick={() => go(step - 1)} disabled={step === 0}>
        Back
      </button>
      <button type="button" onClick={() => (last ? go(undefined) : go(step + 1))}>
        {last ? "Finish" : mini ? "Next" : `Next: ${TOUR[step + 1].requirement}`}
      </button>
    </div>
  );
  return (
    <aside ref={panel} className={`tour ${s.side === "left" ? "left" : ""} ${mini ? "mini" : ""}`} aria-label="Judge tour" aria-live="polite">
      <div className="tour-top">
        {mini ? (
          <button type="button" className="tour-expand" onClick={() => setMini(false)} aria-expanded="false">
            <span className="tour-count">{step + 1}/{TOUR.length}</span> {s.requirement} <span aria-hidden="true">▴</span>
          </button>
        ) : (
          <span className="tour-count">
            Step {step + 1} of {TOUR.length} · {s.requirement}
          </span>
        )}
        {mini && nav}
        <button type="button" className="tour-close" onClick={() => go(undefined)} aria-label="Close the tour">
          ×
        </button>
      </div>
      {!mini && (
        <>
          <div className="tour-dots" aria-hidden="true">
            {TOUR.map((_, i) => (
              <span key={i} className={i < step ? "done" : i === step ? "now" : ""} />
            ))}
          </div>
          <h2>{s.title}</h2>
          <p className="tour-body">{s.body}</p>
          <p className="tour-do">{s.action}</p>
          <p className="tour-proof">
            Proof:{" "}
            <a href={s.proof.href} target="_blank" rel="noreferrer">
              {s.proof.label}
            </a>
          </p>
          {nav}
        </>
      )}
    </aside>
  );
}
