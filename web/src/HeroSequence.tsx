// The landing's hero picture, in three beats: obligations arrive sealed, a STARK folds the netting, QoreChain's EVM
// stamps it verified. It loops while on screen; with prefers-reduced-motion it shows the last beat and stays still.
import { useEffect, useRef, useState } from "react";
import { PERSONAS, personaNames } from "./config.ts";
import { friRows, phaseAt, type Phase } from "./landing.ts";

/** The trading members (deployments/personas.json), spread evenly across the top of the picture. */
const MEMBERS = PERSONAS.map((p, i) => ({ x: PERSONAS.length === 1 ? 240 : 40 + (400 * i) / (PERSONAS.length - 1), short: p.short, name: p.name }));
/** Six sealed obligations, one from each member in turn, and each drawn length (sealed posts are all about 4.8 KB). */
const SEALED = [196, 188, 200, 192, 184, 198].map((w, i) => ({ from: (i * 2 + Math.floor((i * 2) / MEMBERS.length)) % MEMBERS.length, w }));
const ROWS = friRows();
/** Query positions highlighted on each FRI layer (a drawing, not the real query set). */
const QUERIES = [[3, 11, 20, 27], [3, 11], [3, 4], [1, 3], [1], [0]];

function useReducedMotion(): boolean {
  const q = typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : undefined;
  const [reduced, set] = useState(Boolean(q?.matches));
  useEffect(() => {
    if (!q) return;
    const on = () => set(q.matches);
    q.addEventListener?.("change", on);
    return () => q.removeEventListener?.("change", on);
  }, [q]);
  return reduced;
}

export function useHeroPhase(): { phase: Phase; ref: React.RefObject<HTMLElement>; reduced: boolean } {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<Phase>(reduced ? 3 : 0);
  useEffect(() => {
    if (reduced) {
      setPhase(3);
      return;
    }
    let visible = true;
    let elapsed = 0;
    let last = performance.now();
    const io = typeof IntersectionObserver !== "undefined" && ref.current
      ? new IntersectionObserver(([e]) => (visible = e.isIntersecting), { threshold: 0.15 })
      : undefined;
    if (io && ref.current) io.observe(ref.current);
    const id = setInterval(() => {
      const now = performance.now();
      // The clock only runs while the picture is on screen and the tab is visible.
      if (visible && document.visibilityState === "visible") elapsed += now - last;
      last = now;
      setPhase(phaseAt(elapsed));
    }, 100);
    return () => {
      clearInterval(id);
      io?.disconnect();
    };
  }, [reduced]);
  return { phase, ref, reduced };
}

export function HeroSequence({ phase, epoch, verifier }: { phase: Phase; epoch: number; verifier: string }) {
  const cell = 8;
  const gap = 2;
  return (
    <svg className="hs" data-phase={phase} viewBox="0 0 480 540" role="img" aria-labelledby="hs-t hs-d">
      <title id="hs-t">Sealed obligations, proven by a STARK, verified on QoreChain</title>
      <desc id="hs-d">
        {personaNames()} post obligations sealed with ML-KEM-1024. A hash-based STARK folds
        the netting of them layer by layer. {verifier} on QoreChain's EVM verifies the proof: epoch {epoch} verified.
      </desc>
      <defs>
        <pattern id="hs-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="5" fill="#7e1d2a" />
          <rect width="1.2" height="5" fill="rgba(255,255,255,0.22)" />
        </pattern>
        <radialGradient id="hs-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#7e1d2a" stopOpacity="0.1" />
          <stop offset="1" stopColor="#7e1d2a" stopOpacity="0" />
        </radialGradient>
        {/* rubber-stamp ink: a speckled mask so the seal-red impression looks pressed, not printed */}
        <filter id="hs-ink" x="-10%" y="-10%" width="120%" height="120%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="noise" />
          <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.7 1.95" result="speck" />
          <feComposite in="SourceGraphic" in2="speck" operator="in" />
        </filter>
        <path id="hs-arc-top" d="M 180 444 A 60 60 0 0 1 300 444" />
        <path id="hs-arc-bottom" d="M 171 444 A 69 69 0 0 0 309 444" />
      </defs>

      {/* members */}
      <g className="hs-members">
        {MEMBERS.map((m) => (
          <g key={m.short} transform={`translate(${m.x} 46)`}>
            <title>{m.name}</title>
            <circle r="23" className="hs-member" />
            <text className="hs-initials" y="5" textAnchor="middle">{m.short}</text>
            <text className="hs-name" y="38" textAnchor="middle">{m.name.split(" ")[0]}</text>
          </g>
        ))}
      </g>

      {/* the sealed obligations, falling from their member into the inbox */}
      <g className="hs-inbox">
        <rect x="128" y="100" width="224" height="92" rx="2" className="hs-inbox-frame" />
        {SEALED.map((s, i) => {
          const y = 110 + i * 13;
          const dx = MEMBERS[s.from].x - 240;
          return (
            <g key={i} className="hs-sealed" style={{ ["--dx" as string]: `${dx}px`, ["--dy" as string]: `${46 - y}px`, ["--i" as string]: i }}>
              <rect x={240 - s.w / 2} y={y} width={s.w} height="7" fill="url(#hs-hatch)" />
            </g>
          );
        })}
      </g>

      {/* funnel into the proof */}
      <g className="hs-funnel">
        {[150, 195, 240, 285, 330].map((x) => (
          <line key={x} x1={x} y1="198" x2={240 + (x - 240) * 0.45} y2="236" />
        ))}
      </g>

      {/* the STARK: FRI folds the codeword by halves */}
      <g className="hs-fri">
        {ROWS.map((n, r) => {
          const width = n * cell + (n - 1) * gap;
          const x0 = 240 - width / 2;
          const y = 246 + r * 22;
          return (
            <g key={n} className="hs-row" style={{ ["--r" as string]: r }}>
              {Array.from({ length: n }, (_, k) => (
                <rect key={k} x={x0 + k * (cell + gap)} y={y} width={cell} height={cell} className={QUERIES[r]?.includes(k) ? "q" : undefined} />
              ))}
            </g>
          );
        })}
      </g>

      {/* the stamp: verified on chain */}
      <g className="hs-stamp-wrap">
        <circle cx="240" cy="444" r="96" fill="url(#hs-glow)" className="hs-glow" />
        <circle cx="240" cy="444" r="76" className="hs-slot" />
        <g className="hs-stamp" filter="url(#hs-ink)">
          <circle cx="240" cy="444" r="76" className="hs-ring-outer" />
          <circle cx="240" cy="444" r="52" className="hs-ring-inner" />
          <text className="hs-ring-text" textAnchor="middle">
            <textPath href="#hs-arc-top" startOffset="50%">VERIFIED ON QORECHAIN</textPath>
          </text>
          <text className="hs-ring-text" textAnchor="middle">
            <textPath href="#hs-arc-bottom" startOffset="50%">HASH-BASED · NO SETUP</textPath>
          </text>
          <circle cx="173" cy="440" r="2" className="hs-dot" />
          <circle cx="307" cy="440" r="2" className="hs-dot" />
          <path className="hs-check" d="M 220 438 l 14 14 l 28 -32" pathLength={1} />
          <text className="hs-epoch" x="240" y="478" textAnchor="middle">EPOCH {epoch}</text>
        </g>
      </g>
    </svg>
  );
}
