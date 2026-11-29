import { useEffect, useRef, useState } from "react";
import { ChainProvider, useChain } from "./data.tsx";
import { relative } from "./format.ts";
import { Batches } from "./pages/Batches.tsx";
import { Court } from "./pages/Court.tsx";
import { Demo } from "./pages/Demo.tsx";
import { Epochs } from "./pages/Epochs.tsx";
import { Inbox } from "./pages/Inbox.tsx";
import { Landing } from "./pages/Landing.tsx";
import { Network } from "./pages/Network.tsx";
import { Overview } from "./pages/Overview.tsx";
import { Proofs } from "./pages/Proofs.tsx";
import { Trust } from "./pages/Trust.tsx";
import { Verify } from "./pages/Verify.tsx";
import { HistoryPage } from "./pages/History.tsx";
import { REPO } from "./config.ts";
import { Tour, TourButton } from "./Tour.tsx";
import { TOUR, routePath } from "./tour.ts";
import { dataSource, fallbackActive, onFallback, snapshotTime } from "./net.ts";

/** The masthead's five pages: the judge's path. */
const NAV = [
  { path: "/", label: "Home", page: Landing },
  { path: "/proofs", label: "Proofs", page: Proofs },
  { path: "/court", label: "Court", page: Court },
  { path: "/network", label: "Network", page: Network },
  { path: "/verify", label: "Verify it yourself", page: Verify },
] as const;

/** Every other page, linked from the footer's "More" section. */
const MORE = [
  { path: "/demo", label: "Demo: one clearing cycle", page: Demo },
  { path: "/overview", label: "The rollup right now", page: Overview },
  { path: "/inbox", label: "Two views of the inbox", page: Inbox },
  { path: "/epochs", label: "Epochs", page: Epochs },
  { path: "/batches", label: "Batches and receipts", page: Batches },
  { path: "/trust", label: "Threats, drills and limits", page: Trust },
  { path: "/history", label: "History: earlier courts and verifiers", page: HistoryPage },
] as const;

const ROUTES = [...NAV, ...MORE];

/** Older links that now live elsewhere. */
const REDIRECTS: Record<string, string> = { "/judge": "/verify", "/requirements": "/verify", "/courts": "/history" };

function useRoute(): string {
  const read = () => {
    const r = window.location.hash.replace(/^#/, "") || "/";
    const to = REDIRECTS[routePath(r)];
    if (to) {
      window.history.replaceState(null, "", `#${to}`);
      return to;
    }
    return r;
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

function Masthead({ route }: { route: string }) {
  const { snapshot, updatedAt, error, freshness, headline } = useChain();
  // The live headline (it lands first), else what the pages show; a recorded number is always labelled as recorded.
  const live = freshness?.source === "live" && snapshot ? { snapshot, at: updatedAt ?? Date.now() } : undefined;
  const newest = headline && (!live || headline.at >= live.at) ? headline : live;
  const shown = newest?.snapshot ?? snapshot;
  const liveAt = newest?.at;
  const [, force] = useState(0);
  const [recordedAt, setRecordedAt] = useState<string>();
  // When the node keeps refusing live reads (rate limit), some answers come from the recording shipped with the page.
  const [fallbackAt, setFallbackAt] = useState<string>();
  const head = useRef<HTMLElement>(null);
  useEffect(() => {
    void snapshotTime().then(setRecordedAt).catch(() => undefined);
    return onFallback(setFallbackAt);
  }, []);
  // Sticky elements below the masthead (the demo's player) need its height.
  useEffect(() => {
    const el = head.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--mast-h", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const id = setInterval(() => force((x) => x + 1), 5000);
    return () => clearInterval(id);
  }, []);
  return (
    <header className="masthead" ref={head}>
      <div className="masthead-inner">
        <a href="#/" className="wordmark" aria-label="Setoff, home">
          <img className="mark-logo" src={`${import.meta.env.BASE_URL}brand/setoff-mark-ink.svg`} alt="" aria-hidden="true" />
          Setoff
        </a>
        <p className="live" aria-live="polite">
          <span className={`pulse ${error ? "down" : ""}`} aria-hidden="true" />
          <span>
          {shown ? (
            <>
              setoff-1 on qorechain-diana, inbox {shown.inbox.headSequence}, block {shown.height.toLocaleString()}
              {dataSource() === "snapshot" ? (
                <span className="muted" data-freshness="recorded">, recorded {recordedAt ? relative(recordedAt) : ""} (static copy)</span>
              ) : liveAt ? (
                <span className="muted" data-freshness="live">, live, read {relative(new Date(liveAt).toISOString())}</span>
              ) : (
                <span className="muted" data-freshness="recorded">
                  , recorded {freshness?.recordedAt ? relative(freshness.recordedAt) : ""}
                  {error ? "; the live read failed" : "; reading live…"}
                </span>
              )}
              {dataSource() !== "snapshot" && fallbackAt && fallbackActive() && (
                <span className="muted" role="status">
                  ; some reads come from the recording of {relative(fallbackAt)} while the node is busy
                </span>
              )}
            </>
          ) : error ? (
            "The testnet did not answer"
          ) : (
            "Connecting to qorechain-diana"
          )}
          </span>
        </p>
      </div>
      <nav aria-label="Pages">
        <ul>
          {NAV.map((r) => (
            <li key={r.path}>
              <a href={`#${r.path}`} aria-current={route === r.path ? "page" : undefined}>
                {r.label}
              </a>
            </li>
          ))}
          <li className="nav-tour">
            <TourButton className="tour-start ghost" label={`Judge tour, ${TOUR.length} steps`} />
          </li>
        </ul>
      </nav>
    </header>
  );
}

export function App() {
  const full = useRoute();
  const route = routePath(full);
  const Page = (ROUTES.find((r) => r.path === route) ?? ROUTES[0]).page;
  return (
    <ChainProvider>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Masthead route={route} />
      <main id="main" tabIndex={-1} className={route === "/" || route === "/network" ? "main-landing" : undefined}>
        <Page key={full} />
      </main>
      <Tour />
      <footer className="footer">
        <nav aria-label="More pages" className="footer-more">
          <p className="footer-more-h">More</p>
          <ul>
            {MORE.map((r) => (
              <li key={r.path}>
                <a href={`#${r.path}`} aria-current={route === r.path ? "page" : undefined}>
                  {r.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <p>
          Setoff runs on the QoreChain testnet. Built for Build Before Q-Day, Protocol Builders.{" "}
          <a href={REPO} target="_blank" rel="noreferrer">
            Source on GitHub
          </a>
          .
        </p>
      </footer>
    </ChainProvider>
  );
}
