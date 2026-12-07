import { readdir } from "node:fs/promises";
import { join, extname } from "node:path";
import type { Database } from "bun:sqlite";
import { openDb } from "./db";
import { loadBank, grade, type Bank } from "./bank";
import { Busy, Limiter, clientIp, hashPassword, randomToken, sameSecret, secure, sha256, verifyPassword } from "./security";
import { html, loginPage, messagePage, signupPage } from "./html";
import { json, redirect } from "./http";
import { adminRoutes } from "./admin";

export type Config = {
  dbPath: string;
  publicDir: string;
  adminDir: string;
  /** Exact origin the browser sends on our own POSTs, e.g. https://cap35.alysis.cat */
  origin: string;
  /**
   * ADMIN_USERS: names public signup refuses, so nobody can register an admin's
   * name. Admin rights themselves live in users.is_admin (granted by src/cli.ts);
   * this list only seeds that column once, when an older database is migrated.
   */
  adminUsers: Set<string>;
  /** Bearer token for GET /api/admin/annotations (disabled when shorter than 32 characters). */
  annotationsToken?: string;
};

export type User = { id: number; username: string; admin: boolean; token: string };

export type App = {
  fetch(req: Request, peer?: string): Promise<Response>;
  db: Database;
  close(): void;
};

export const COOKIE = "__Host-cap35";
/** 400 days: the longest lifetime Chrome accepts; renewed on every visit. */
export const MAX_AGE = 400 * 24 * 3600;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const USERNAME_RE = /^[a-z0-9àâäçéèêëîïôöùûüÿœæñ._-]{3,24}$/;
const CID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MIN_TIME = Date.UTC(2026, 0, 1);
const SYNC_MAX_BYTES = 256 * 1024;
const FORM_MAX_BYTES = 16 * 1024;
const STATE_MAX_BYTES = 200 * 1024;
const MAX_SESSIONS_PER_USER = 20;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

type StaticFile = { path: string; type: string };

/** Whitelist of servable files, built once: nothing outside these directories can ever be served. */
async function indexFiles(dir: string): Promise<Map<string, StaticFile>> {
  const out = new Map<string, StaticFile>();
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const full = join(e.parentPath, e.name);
    const rel = full.slice(dir.length).replace(/\\/g, "/");
    const type = TYPES[extname(e.name).toLowerCase()];
    if (type) out.set(rel.startsWith("/") ? rel : `/${rel}`, { path: full, type });
  }
  return out;
}

export const sessionCookie = (token: string) => `${COOKIE}=${token}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax`;
const CLEAR_COOKIE = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

export function normUsername(v: unknown): string {
  return typeof v === "string" ? v.normalize("NFC").trim().toLowerCase() : "";
}

/** ADMIN_USERS: comma-separated names, normalised like usernames. */
export function parseAdminUsers(v: string | undefined): Set<string> {
  return new Set((v ?? "").split(",").map(normUsername).filter(Boolean));
}

/** Only our own paths: no scheme, no host, no "//". */
function safeNext(v: unknown): string {
  return typeof v === "string" && /^\/(admin(\/[A-Za-z0-9/_.-]*)?)?$/.test(v) ? v : "/";
}

function readCookie(req: Request): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE) {
      const v = part.slice(i + 1).trim();
      return TOKEN_RE.test(v) ? v : null;
    }
  }
  return null;
}

const isInt = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export async function createApp(cfg: Config): Promise<App> {
  const db: Database = openDb(cfg.dbPath, cfg.adminUsers);
  const bank: Bank = await loadBank(join(cfg.publicDir, "bank.json"));
  const files = await indexFiles(cfg.publicDir);
  const adminFiles = await indexFiles(cfg.adminDir);
  // Verified against when the username does not exist, so both cases cost one argon2id.
  const dummyHash = await hashPassword(randomToken());
  const bearerOn = !!cfg.annotationsToken && cfg.annotationsToken.length >= 32;

  // Every IP key is already collapsed to its /64 for IPv6 (clientIp).
  const limits = {
    loginIp: new Limiter(30, 15 * 60_000),
    // Strict failure counter per (account, client): a stranger elsewhere cannot lock the owner out.
    loginUserIp: new Limiter(8, 15 * 60_000),
    // Wide failure cap per account across all clients, against distributed guessing.
    loginUser: new Limiter(100, 60 * 60_000),
    signupIp: new Limiter(20, 60 * 60_000),
    // Accounts created per day, all clients together (the audience is a handful of people).
    signupAll: new Limiter(30, 24 * 60 * 60_000),
    sync: new Limiter(600, 60 * 60_000),
    bearerFail: new Limiter(20, 15 * 60_000),
  };
  const pruner = setInterval(() => Object.values(limits).forEach((l) => l.prune()), 10 * 60_000);

  const st = {
    session: db.query<{ user_id: number; last_seen_at: number; username: string; is_admin: number }, [string]>(
      "SELECT s.user_id, s.last_seen_at, u.username, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
    ),
    touchSession: db.query("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?"),
    touchUser: db.query("UPDATE users SET last_seen_at = ? WHERE id = ?"),
    deleteSession: db.query("DELETE FROM sessions WHERE token_hash = ?"),
    insertSession: db.query("INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)"),
    trimSessions: db.query(
      "DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC LIMIT ?)",
    ),
    userByName: db.query<{ id: number; pass_hash: string }, [string]>("SELECT id, pass_hash FROM users WHERE username = ?"),
    insertUser: db.query<{ id: number }, [string, string, number, number]>(
      "INSERT INTO users (username, pass_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?) RETURNING id",
    ),
    insertExam: db.query<{ id: number }, [number, string, number, number, number, number, number, number]>(
      "INSERT INTO exams (user_id, cid, started_at, ended_at, score, total, timer, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, cid) DO NOTHING RETURNING id",
    ),
    insertItem: db.query("INSERT INTO exam_items (exam_id, pos, qid, img, sel, ok, ms) VALUES (?, ?, ?, ?, ?, ?, ?)"),
    insertAnswer: db.query(
      "INSERT INTO answers (user_id, cid, answered_at, mode, qid, img, sel, ok, ms, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, cid) DO NOTHING",
    ),
    upsertState: db.query(
      "INSERT INTO user_state (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
    ),
    getState: db.query<{ data: string }, [number]>("SELECT data FROM user_state WHERE user_id = ?"),
    myExams: db.query<{ id: number; cid: string; started_at: number; ended_at: number; score: number; total: number; timer: number }, [number]>(
      "SELECT id, cid, started_at, ended_at, score, total, timer FROM exams WHERE user_id = ? ORDER BY ended_at DESC LIMIT 60",
    ),
    examItems: db.query<{ qid: string; sel: string; ok: number; ms: number }, [number]>(
      "SELECT qid, sel, ok, ms FROM exam_items WHERE exam_id = ? ORDER BY pos",
    ),
  };

  /* ---------- sessions ---------- */

  function currentUser(req: Request): User | null {
    const token = readCookie(req);
    if (!token) return null;
    const hash = sha256(token);
    const row = st.session.get(hash);
    if (!row) return null;
    const now = Date.now();
    if (now - row.last_seen_at > MAX_AGE * 1000) {
      st.deleteSession.run(hash);
      return null;
    }
    if (now - row.last_seen_at > 3_600_000) {
      st.touchSession.run(now, hash);
      st.touchUser.run(now, row.user_id);
    }
    return { id: row.user_id, username: row.username, admin: row.is_admin === 1, token };
  }

  /** New random token on every login or signup; the browser's previous one is revoked. */
  function openSession(req: Request, userId: number): string {
    const old = readCookie(req);
    if (old) st.deleteSession.run(sha256(old));
    const token = randomToken(32);
    const now = Date.now();
    st.insertSession.run(sha256(token), userId, now, now);
    st.trimSessions.run(userId, userId, MAX_SESSIONS_PER_USER);
    st.touchUser.run(now, userId);
    return token;
  }

  /* ---------- request guards ---------- */

  const sameOrigin = (req: Request) => req.headers.get("origin") === cfg.origin;
  const bodyTooBig = (req: Request, max: number) => Number(req.headers.get("content-length") ?? "0") > max;
  const isForm = (req: Request) => /^(application\/x-www-form-urlencoded|multipart\/form-data)\b/i.test(req.headers.get("content-type") ?? "");
  const isJson = (req: Request) => /^application\/json\b/i.test(req.headers.get("content-type") ?? "");

  async function readJson(req: Request, max: number): Promise<unknown> {
    if (bodyTooBig(req, max)) return undefined;
    const text = await req.text();
    if (text.length > max) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }

  async function readForm(req: Request): Promise<FormData | null> {
    if (!isForm(req) || bodyTooBig(req, FORM_MAX_BYTES)) return null;
    try {
      return await req.formData();
    } catch {
      return null;
    }
  }

  function bearerOk(req: Request, ip: string): boolean {
    if (!bearerOn) return false;
    const m = /^Bearer (\S{1,512})$/.exec(req.headers.get("authorization") ?? "");
    if (!m) return false;
    if (limits.bearerFail.blocked(ip)) return false;
    if (sameSecret(m[1]!, cfg.annotationsToken!)) return true;
    limits.bearerFail.take(ip);
    return false;
  }

  /* ---------- account forms ---------- */

  async function signup(req: Request, ip: string) {
    if (!sameOrigin(req)) return messagePage("Requête refusée", "Ce formulaire doit être envoyé depuis Cap 35.", 403);
    if (!limits.signupIp.take(ip)) return html(signupPage({ error: "Trop de comptes créés depuis cette connexion. Réessaie dans une heure." }), 429);
    if (limits.signupAll.blocked("all")) return html(signupPage({ error: "Trop de comptes créés aujourd'hui. Réessaie demain." }), 429);
    const form = await readForm(req);
    if (!form) return html(signupPage({ error: "Formulaire illisible, réessaie." }), 400);
    const username = normUsername(form.get("username"));
    const password = String(form.get("password") ?? "");
    const again = (error: string, status = 400) => html(signupPage({ error, username: username.slice(0, 24) }), status);
    if (!USERNAME_RE.test(username)) return again("Nom d'utilisateur : 3 à 24 caractères, lettres, chiffres, point, tiret ou tiret bas.");
    // Admin names are never open to signup, whether or not the account exists yet.
    if (cfg.adminUsers.has(username)) return again("Ce nom d'utilisateur est réservé.", 403);
    const len = [...password].length;
    if (len < 10) return again("Mot de passe trop court : 10 caractères minimum.");
    if (len > 256) return again("Mot de passe trop long : 256 caractères maximum.");
    if (password.trim().toLowerCase() === username) return again("Le mot de passe ne peut pas être ton nom d'utilisateur.");
    if (st.userByName.get(username)) return again("Ce nom d'utilisateur est déjà pris.", 409);
    const hash = await hashPassword(password);
    const now = Date.now();
    let id: number;
    try {
      id = st.insertUser.get(username, hash, now, now)!.id;
    } catch {
      return again("Ce nom d'utilisateur est déjà pris.", 409);
    }
    limits.signupAll.take("all");
    return redirect("/", { "Set-Cookie": sessionCookie(openSession(req, id)) });
  }

  async function login(req: Request, ip: string) {
    if (!sameOrigin(req)) return messagePage("Requête refusée", "Ce formulaire doit être envoyé depuis Cap 35.", 403);
    const form = await readForm(req);
    if (!form) return html(loginPage({ error: "Formulaire illisible, réessaie." }), 400);
    const username = normUsername(form.get("username")).slice(0, 64);
    const password = String(form.get("password") ?? "").slice(0, 1024);
    const next = safeNext(form.get("suite"));
    const shown = username.slice(0, 24);
    if (!limits.loginIp.take(ip)) return html(loginPage({ error: "Trop d'essais depuis cette connexion. Réessaie dans 15 minutes.", username: shown, next }), 429);
    const pair = `${username}\n${ip}`;
    if (limits.loginUserIp.blocked(pair) || limits.loginUser.blocked(username)) {
      return html(loginPage({ error: "Trop d'essais pour ce compte. Réessaie plus tard.", username: shown, next }), 429);
    }
    const row = USERNAME_RE.test(username) ? st.userByName.get(username) : null;
    const good = (await verifyPassword(password, row?.pass_hash ?? dummyHash)) && !!row;
    if (!good || !row) {
      limits.loginUserIp.take(pair);
      limits.loginUser.take(username);
      return html(loginPage({ error: "Nom d'utilisateur ou mot de passe incorrect.", username: shown, next }), 401);
    }
    limits.loginUserIp.clear(pair);
    return redirect(next, { "Set-Cookie": sessionCookie(openSession(req, row.id)) });
  }

  function logout(req: Request) {
    if (!sameOrigin(req)) return messagePage("Requête refusée", "Ce formulaire doit être envoyé depuis Cap 35.", 403);
    const token = readCookie(req);
    if (token) st.deleteSession.run(sha256(token));
    return redirect("/connexion", { "Set-Cookie": CLEAR_COOKIE });
  }

  /* ---------- results ---------- */

  function cleanSel(v: unknown, letters: string[]): string | null {
    if (!Array.isArray(v) || v.length > letters.length) return null;
    const out: string[] = [];
    for (const l of v) {
      if (typeof l !== "string" || !letters.includes(l) || out.includes(l)) return null;
      out.push(l);
    }
    return out.sort().join("");
  }

  function saveExam(userId: number, e: Record<string, unknown>, now: number): "ok" | "dup" | "bad" {
    if (typeof e.cid !== "string" || !CID_RE.test(e.cid)) return "bad";
    if (!isInt(e.t0, MIN_TIME, now + 86_400_000) || !isInt(e.t1, e.t0 as number, now + 86_400_000)) return "bad";
    if (!isInt(e.timer, 5, 600) || !Array.isArray(e.items) || e.items.length < 1 || e.items.length > 60) return "bad";
    const items: { qid: string; img: string; sel: string; ok: number; ms: number }[] = [];
    for (const it of e.items) {
      if (!isObj(it) || typeof it.id !== "string") return "bad";
      const q = bank.byId.get(it.id);
      if (!q || !isInt(it.ms, 0, 3_600_000)) return "bad";
      const sel = cleanSel(it.sel, q.letters);
      if (sel === null) return "bad";
      items.push({ qid: q.id, img: q.img, sel, ok: grade(q, sel.split("")) ? 1 : 0, ms: it.ms as number });
    }
    const score = items.reduce((a, i) => a + i.ok, 0);
    const row = st.insertExam.get(userId, e.cid, e.t0 as number, e.t1 as number, score, items.length, e.timer as number, now);
    if (!row) return "dup";
    items.forEach((i, pos) => st.insertItem.run(row.id, pos, i.qid, i.img, i.sel, i.ok, i.ms));
    return "ok";
  }

  function saveAnswer(userId: number, e: Record<string, unknown>, now: number): "ok" | "dup" | "bad" {
    if (typeof e.cid !== "string" || !CID_RE.test(e.cid) || typeof e.id !== "string") return "bad";
    if (!isInt(e.at, MIN_TIME, now + 86_400_000) || !isInt(e.ms, 0, 3_600_000)) return "bad";
    if (e.mode !== "theme" && e.mode !== "chantier") return "bad";
    const q = bank.byId.get(e.id);
    if (!q) return "bad";
    const sel = cleanSel(e.sel, q.letters);
    if (sel === null) return "bad";
    const ok = grade(q, sel.split("")) ? 1 : 0;
    const r = st.insertAnswer.run(userId, e.cid, e.at as number, e.mode, q.id, q.img, sel, ok, e.ms as number, now);
    return r.changes ? "ok" : "dup";
  }

  const STATE_KEYS = ["seq", "q", "ch", "flags", "set", "days", "reset"];

  const applySync = db.transaction((userId: number, events: unknown[], state: unknown) => {
    const now = Date.now();
    const out = { accepted: 0, duplicates: 0, rejected: 0 };
    for (const e of events) {
      const r = !isObj(e) ? "bad" : e.type === "exam" ? saveExam(userId, e, now) : e.type === "answer" ? saveAnswer(userId, e, now) : "bad";
      if (r === "ok") out.accepted++;
      else if (r === "dup") out.duplicates++;
      else out.rejected++;
    }
    if (isObj(state)) {
      const kept: Record<string, unknown> = {};
      for (const k of STATE_KEYS) if (k in state) kept[k] = state[k];
      const data = JSON.stringify(kept);
      if (data.length <= STATE_MAX_BYTES) st.upsertState.run(userId, data, now);
      else out.rejected++;
    }
    return out;
  });

  async function sync(req: Request, user: User) {
    if (!sameOrigin(req)) return json({ error: "Origine refusée" }, 403);
    if (!isJson(req)) return json({ error: "JSON attendu" }, 415);
    if (!limits.sync.take(String(user.id))) return json({ error: "Trop de requêtes" }, 429);
    const body = await readJson(req, SYNC_MAX_BYTES);
    if (!isObj(body) || !Array.isArray(body.events) || body.events.length > 50) return json({ error: "Requête invalide" }, 400);
    return json({ ok: true, ...applySync(user.id, body.events, body.state) });
  }

  function myState(user: User) {
    const row = st.getState.get(user.id);
    let state: unknown = null;
    if (row) state = JSON.parse(row.data);
    const exams = st.myExams.all(user.id).map((e) => ({
      cid: e.cid,
      t0: e.started_at,
      t1: e.ended_at,
      score: e.score,
      total: e.total,
      timer: e.timer,
      items: st.examItems.all(e.id).map((i) => ({ id: i.qid, sel: i.sel.split("").filter(Boolean), ms: i.ms })),
    }));
    return json({ state, exams });
  }

  /* ---------- admin ---------- */

  const admin = adminRoutes({ db, bank, cfg, hashPassword, sameOrigin, readForm, readJson, isJson, bearerOk });

  async function serveFile(f: StaticFile, cache: string) {
    return new Response(Bun.file(f.path), { headers: { "Content-Type": f.type, "Cache-Control": cache } });
  }

  /* ---------- routing ---------- */

  async function route(req: Request, ip: string): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const m = req.method;

    if (path === "/healthz") {
      db.query("SELECT 1").get();
      return new Response("ok", { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
    }

    if (path === "/connexion" || path === "/inscription") {
      if (m === "POST") return path === "/connexion" ? login(req, ip) : signup(req, ip);
      if (m !== "GET" && m !== "HEAD") return json({ error: "Méthode refusée" }, 405);
      const next = safeNext(url.searchParams.get("suite"));
      if (currentUser(req)) return redirect(next);
      return html(path === "/connexion" ? loginPage({ next }) : signupPage());
    }
    if (path === "/deconnexion") return m === "POST" ? logout(req) : json({ error: "Méthode refusée" }, 405);

    if (path.startsWith("/api/admin/") || path === "/admin" || path.startsWith("/admin/")) {
      const user = currentUser(req);
      if (path.startsWith("/admin/") && m === "GET") {
        const f = adminFiles.get(path.slice("/admin".length));
        if (f) return user?.admin ? serveFile(f, "private, no-store") : json({ error: "Accès refusé" }, user ? 403 : 401);
      }
      return admin.route(req, url, user, ip);
    }

    if (path.startsWith("/api/")) {
      const user = currentUser(req);
      if (!user) return json({ error: "Non connecté" }, 401);
      if (path === "/api/me" && m === "GET") {
        return json({ user: { name: user.username, admin: user.admin } }, 200, { "Set-Cookie": sessionCookie(user.token) });
      }
      if (path === "/api/state" && m === "GET") return myState(user);
      if (path === "/api/sync" && m === "POST") return sync(req, user);
      return json({ error: "Introuvable" }, 404);
    }

    if (m !== "GET" && m !== "HEAD") return json({ error: "Méthode refusée" }, 405);
    const f = files.get(path === "/" ? "/index.html" : path);
    if (!f) return messagePage("Page introuvable", "Cette adresse n'existe pas.", 404);
    const longLived = /^\/(img|fonts|icons)\//.test(path);
    return serveFile(f, longLived ? "public, max-age=604800" : "no-cache");
  }

  async function fetch(req: Request, peer?: string): Promise<Response> {
    const ip = clientIp(req, peer);
    try {
      return secure(await route(req, ip));
    } catch (e) {
      if (e instanceof Busy) return secure(json({ error: "Serveur occupé, réessaie dans un instant." }, 503, { "Retry-After": "5" }));
      // Message only: never the request, its body or a stack trace.
      console.error("request failed:", req.method, new URL(req.url).pathname, e instanceof Error ? e.message : "error");
      return secure(json({ error: "Erreur serveur" }, 500));
    }
  }

  return {
    fetch,
    db,
    close() {
      clearInterval(pruner);
      db.close();
    },
  };
}
