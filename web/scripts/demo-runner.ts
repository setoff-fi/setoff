// "Run a clearing cycle live": a Vite dev-server plugin (never part of the static build) that runs `npm run demo` in
// ../ops on this machine and streams its log to the Demo page with server-sent events.
//
//   GET  /api/demo/status   { available, reason?, running, startedAt?, lines, exitCode? }
//   POST /api/demo/run      starts one run (409 while one runs); same-origin localhost requests only
//   GET  /api/demo/stream   SSE: every line so far, then each new one ("line"), then "end" with the exit code
//
// It refuses to start while the operations daemon holds ~/.config/setoff/cycle.lock.
// The run uses the operator's own keys from ~/.config/setoff, read by ops itself: this plugin only checks that the
// file exists, never opens it, and redacts anything shaped like a key or a mnemonic before a line leaves the process.
// After a successful run the log is saved to public/demo/last-run.json, the run the static build replays.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const OPS = join(WEB, "..", "ops");
const RECORD = join(WEB, "public", "demo", "last-run.json");
const KEY_FILE = join(homedir(), ".config", "setoff", "testnet.mnemonic");
/** Created by the operations daemon while a cycle runs: two runs with the same operator account would collide
 * (account sequence mismatches, members paying the wrong epoch). */
export const CYCLE_LOCK = join(homedir(), ".config", "setoff", "cycle.lock");
const MAX_LINES = 500;
const TIMEOUT_MS = 6 * 60_000;

/** Removes anything that could be secret material: BIP-39-like word runs, lowercase 32-byte hex, 0x-prefixed 32-byte hex. */
export function redact(line: string): string {
  return line
    .replace(/\b(?:[a-z]{3,8}\s+){11,}[a-z]{3,8}\b/g, "[redacted]")
    .replace(/\b0x[0-9a-fA-F]{64}\b/g, "[redacted]")
    .replace(/\b[0-9a-f]{64}\b/g, "[redacted]");
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Only a page served by this dev server on localhost may start a run (no other site, no DNS rebinding). */
export function sameLocalOrigin(host: string | undefined, origin: string | undefined): boolean {
  if (!host || !origin) return false;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  const hostname = host.replace(/:\d+$/, "");
  return LOCAL_HOSTS.has(hostname) && o.host === host && (o.protocol === "http:" || o.protocol === "https:");
}

export function isLoopback(addr: string | undefined): boolean {
  return !!addr && (addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1");
}

interface RunState {
  child?: ChildProcess;
  startedAt?: string;
  lines: string[];
  exitCode?: number | null;
  clients: Set<ServerResponse>;
}

function availability(): { available: boolean; reason?: string } {
  if (!existsSync(join(OPS, "src", "demo.ts"))) return { available: false, reason: "ops/src/demo.ts is not next to this app" };
  if (!existsSync(KEY_FILE) && !process.env.SETOFF_MNEMONIC) return { available: false, reason: "no operator key on this machine" };
  return { available: true };
}

/** Why a run cannot start right now, if it cannot. */
function busyReason(): string | undefined {
  if (existsSync(CYCLE_LOCK)) return "the operations daemon is running a clearing cycle with the same operator account; try again in a few minutes";
  return undefined;
}

function send(res: ServerResponse, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

export function demoRunner(): Plugin {
  const s: RunState = { lines: [], clients: new Set() };

  const push = (raw: string) => {
    const line = redact(raw.replace(/\s+$/, ""));
    if (!line.trim() || s.lines.length >= MAX_LINES) return;
    s.lines.push(line);
    for (const c of s.clients) send(c, "line", { text: line });
  };

  const start = () => {
    s.lines = [];
    s.exitCode = undefined;
    s.startedAt = new Date().toISOString();
    const child = spawn("npx", ["tsx", "src/demo.ts"], { cwd: OPS, env: { ...process.env, FORCE_COLOR: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    s.child = child;
    const timer = setTimeout(() => child.kill("SIGTERM"), TIMEOUT_MS);
    for (const stream of [child.stdout, child.stderr]) {
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (d: string) => {
        buf += d;
        const parts = buf.split("\n");
        buf = parts.pop() ?? "";
        parts.forEach(push);
      });
      stream.on("end", () => buf && push(buf));
    }
    child.on("close", (code) => {
      clearTimeout(timer);
      s.child = undefined;
      s.exitCode = code;
      if (code === 0) {
        try {
          mkdirSync(dirname(RECORD), { recursive: true });
          writeFileSync(RECORD, JSON.stringify({ recordedAt: s.startedAt, source: "npm run demo (ops/src/demo.ts), recorded by the dev server", lines: s.lines }, null, 1) + "\n");
        } catch {
          // the replay keeps the previous run
        }
      }
      for (const c of s.clients) {
        send(c, "end", { code });
        c.end();
      }
      s.clients.clear();
    });
  };

  return {
    name: "setoff-demo-runner",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/api/demo", (req: IncomingMessage, res: ServerResponse) => {
        const path = (req.url ?? "/").split("?")[0];
        if (!isLoopback(req.socket.remoteAddress)) return json(res, 403, { error: "local only" });
        if (req.method === "GET" && path === "/status") {
          return json(res, 200, { ...availability(), busy: busyReason(), running: !!s.child, startedAt: s.startedAt, lines: s.lines.length, exitCode: s.exitCode });
        }
        if (req.method === "POST" && path === "/run") {
          if (!sameLocalOrigin(req.headers.host, req.headers.origin)) return json(res, 403, { error: "same-origin localhost requests only" });
          const a = availability();
          if (!a.available) return json(res, 503, { error: a.reason });
          if (s.child) return json(res, 409, { error: "a run is already in progress", startedAt: s.startedAt });
          const busy = busyReason();
          if (busy) return json(res, 423, { error: `Not started: ${busy}.` });
          start();
          return json(res, 202, { startedAt: s.startedAt });
        }
        if (req.method === "GET" && path === "/stream") {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
          send(res, "hello", { running: !!s.child, startedAt: s.startedAt });
          for (const line of s.lines) send(res, "line", { text: line });
          if (!s.child) {
            send(res, "end", { code: s.exitCode ?? null });
            return res.end();
          }
          s.clients.add(res);
          req.on("close", () => s.clients.delete(res));
          return;
        }
        json(res, 404, { error: "not found" });
      });
    },
  };
}
