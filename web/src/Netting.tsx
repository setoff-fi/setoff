// The netting picture: the scenario's payment providers (deployments/personas.json) on a ring, every sealed obligation
// of one epoch drawn as an arrow, then the few net transfers the members co-signed. The obligations are opened in the
// browser with the published observer key; the net transfers are public.
import { useEffect, useMemo, useState } from "react";
import { PERSONAS } from "./config.ts";
import { replayAs, useChain } from "./data.tsx";
import { DEMO_READER } from "./demo-reader.ts";
import { qor } from "./format.ts";
import { curve, latestPicture, pairs, type NettingPicture } from "./scenario.ts";

const R = PERSONAS.length > 4 ? 30 : 34;
/** Each member on an ellipse, two on top (with three members: two on top, one below, as before). */
const NODES = PERSONAS.map((p, i) => {
  const a = ((-90 - 180 / PERSONAS.length + (360 * i) / PERSONAS.length) * Math.PI) / 180;
  return { p, x: Math.round(280 + 196 * Math.cos(a)), y: Math.round(205 + 118 * Math.sin(a)) };
});
/** Position by account: every account a member traded from (its own seed, and the shared seed before epoch 44). */
const POS: Record<string, { x: number; y: number }> = Object.fromEntries(NODES.flatMap((n) => n.p.addresses.map((a) => [a, { x: n.x, y: n.y }])));

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight"];
/** How many members owe or are owed in the picture's epoch, in words. */
function providers(pic: NettingPicture): string {
  const n = new Set(pic.gross.flatMap((f) => [f.from, f.to]).map((a) => PERSONAS.find((p) => p.addresses.includes(a))?.member ?? a)).size;
  return WORDS[n] ?? String(n);
}

/** Shorten a curve's ends so arrows stop at the node rims. */
function trim(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const k = (R + 6) / len;
  return [{ x: a.x + dx * k, y: a.y + dy * k }, { x: b.x - dx * k, y: b.y - dy * k }] as const;
}

export function useNettingPicture(): NettingPicture | undefined {
  const { snapshot, entries } = useChain();
  const [pic, setPic] = useState<NettingPicture>();
  const key = entries?.length ?? 0;
  useEffect(() => {
    if (!snapshot || !entries || !DEMO_READER) return;
    let live = true;
    void replayAs(entries, snapshot.rollup.creator, { ...DEMO_READER, label: "Observer" })
      .then((r) => live && setPic(latestPicture(r.epochs.values())))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, snapshot?.rollup.creator]);
  return pic;
}

export function Netting({ pic }: { pic: NettingPicture }) {
  const [phase, setPhase] = useState<"gross" | "net">("gross");
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    if (!auto || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setPhase((p) => (p === "gross" ? "net" : "gross")), 4200);
    return () => clearInterval(id);
  }, [auto]);

  const grossArrows = useMemo(() => {
    const count = new Map<string, number>();
    return pic.gross.filter((f) => POS[f.from] && POS[f.to]).map((f, i) => {
      const k = [f.from, f.to].sort().join();
      const n = count.get(k) ?? 0;
      count.set(k, n + 1);
      const [a, b] = trim(POS[f.from], POS[f.to]);
      return { key: i, ...curve(a, b, 22 + n * 16) };
    });
  }, [pic]);
  const netArrows = useMemo(
    () => pairs(pic.net).filter((f) => POS[f.from] && POS[f.to]).map((f, i) => {
      const [a, b] = trim(POS[f.from], POS[f.to]);
      return { key: i, f, ...curve(a, b, 14) };
    }),
    [pic],
  );

  const choose = (p: "gross" | "net") => {
    setAuto(false);
    setPhase(p);
  };

  return (
    <figure className="nd" aria-label={`Epoch ${pic.epoch}: ${pic.gross.length} obligations netted into ${pic.net.length} transfers`}>
      <div className="nd-switch" role="tablist" aria-label="View">
        <button role="tab" aria-selected={phase === "gross"} onClick={() => choose("gross")}>
          {pic.gross.length} obligations · {qor(pic.grossTotal)} QOR
        </button>
        <button role="tab" aria-selected={phase === "net"} onClick={() => choose("net")}>
          {pic.net.length} net transfers · {qor(pic.netTotal)} QOR
        </button>
      </div>
      <svg viewBox="0 0 560 400" className={`nd-svg ${phase}`} role="img" aria-hidden="true">
        <defs>
          <marker id="ah-gross" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--seal)" />
          </marker>
          <marker id="ah-net" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--open)" />
          </marker>
        </defs>
        <g className="gross-layer">
          {grossArrows.map((g, i) => (
            <path key={g.key} d={g.path} className="nd-arrow gross" markerEnd="url(#ah-gross)" style={{ animationDelay: `${i * 90}ms` }} />
          ))}
        </g>
        <g className="net-layer">
          {netArrows.map((n) => (
            <g key={n.key}>
              <path d={n.path} className="nd-arrow net" markerEnd="url(#ah-net)" />
              <text x={n.cx} y={n.cy - 6} className="net-label" textAnchor="middle">
                {qor(n.f.amount)} QOR
              </text>
            </g>
          ))}
        </g>
        {NODES.map(({ p, x, y }) => {
          const below = y > 180;
          const ny = below ? y + R + 18 : y - R - 24;
          return (
            <g key={p.address} className="node">
              <circle cx={x} cy={y} r={R} />
              <text x={x} y={y + 5} textAnchor="middle" className="node-initials">{p.short}</text>
              <text x={x} y={ny} textAnchor="middle" className="node-name">{p.name}</text>
              <text x={x} y={ny + 16} textAnchor="middle" className="node-role">{p.role.split(",")[0]}</text>
            </g>
          );
        })}
      </svg>
      <figcaption>
        <strong>{pic.reduction.toFixed(0)}% of the value never moves.</strong> Epoch {String(pic.epoch)}: {pic.gross.length} sealed obligations
        between {providers(pic)} providers settle as {pic.net.length} transfer{pic.net.length === 1 ? "" : "s"}. The chain sees only the transfers;
        the obligations were opened here with the published observer key.
      </figcaption>
    </figure>
  );
}
