import { timingSafeEqual } from "node:crypto";

/* ---------- headers sent with every response ---------- */

// No inline script anywhere: every script is a same-origin file. Inline style
// attributes stay allowed (progress bars are sized with style="width:..").
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function secure(res: Response): Response {
  const h = res.headers;
  h.set("Content-Security-Policy", CSP);
  h.set("X-Content-Type-Options", "nosniff");
  // "same-origin", not "no-referrer": with no-referrer Chrome sends `Origin: null`
  // on form POSTs, which the Origin check (CSRF guard) would then refuse.
  h.set("Referrer-Policy", "same-origin");
  h.set("X-Frame-Options", "DENY");
  h.set("Strict-Transport-Security", "max-age=63072000");
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set("Cross-Origin-Resource-Policy", "same-origin");
  h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  if (!h.has("Cache-Control")) h.set("Cache-Control", "no-store");
  return res;
}

/* ---------- passwords ---------- */

// argon2id with the OWASP minimum (19 MiB, 2 passes): the container has 192 MB,
// so hashes run one at a time and a queue that grows past MAX_PENDING is refused.
const ARGON = { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 } as const;
const MAX_PENDING = 16;
let chain: Promise<unknown> = Promise.resolve();
let pending = 0;

export class Busy extends Error {}

function serial<T>(fn: () => Promise<T>): Promise<T> {
  if (pending >= MAX_PENDING) return Promise.reject(new Busy());
  pending++;
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run.finally(() => pending--);
}

export const hashPassword = (pw: string) => serial(() => Bun.password.hash(pw, ARGON));
export const verifyPassword = (pw: string, hash: string) => serial(() => Bun.password.verify(pw, hash));

/* ---------- tokens ---------- */

export function randomToken(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

export function sha256(s: string): string {
  return new Bun.CryptoHasher("sha256").update(s).digest("hex");
}

/** Constant-time string comparison (both sides hashed first, so lengths match). */
export function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a), "hex"), Buffer.from(sha256(b), "hex"));
}

/* ---------- rate limits ---------- */

/** Fixed-window counter per key, in memory (one container). */
export class Limiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(
    readonly max: number,
    readonly windowMs: number,
  ) {}
  /** Counts one hit; false when the key is over its budget for this window. */
  take(key: string, now = Date.now()): boolean {
    let e = this.hits.get(key);
    if (!e || now >= e.reset) {
      e = { n: 0, reset: now + this.windowMs };
      this.hits.set(key, e);
    }
    e.n++;
    return e.n <= this.max;
  }
  /** True when the key is already over budget, without counting a hit. */
  blocked(key: string, now = Date.now()): boolean {
    const e = this.hits.get(key);
    return !!e && now < e.reset && e.n >= this.max;
  }
  clear(key: string) {
    this.hits.delete(key);
  }
  prune(now = Date.now()) {
    for (const [k, e] of this.hits) if (now >= e.reset) this.hits.delete(k);
  }
}

/** Client address: Cloudflare's header first (awp sits behind Cloudflare), then the proxy chain. */
export function clientIp(req: Request, fallback?: string): string {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf.trim().slice(0, 64);
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim().slice(0, 64);
  return fallback ?? "unknown";
}
