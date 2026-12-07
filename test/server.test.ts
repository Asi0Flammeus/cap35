import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, COOKIE, type App } from "../src/app";
import { sha256 } from "../src/security";

const ORIGIN = "https://cap35.test";
/** Sample password used by the test accounts (not a secret). */
const PW = "correct horse battery";
const TOKEN = "t".repeat(48);
const root = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "cap35-test-"));
let app: App;
let ipSeq = 0;

type Bank = { questions: { id: string; ok: string[]; ans: [string, string][] }[] };
const bank: Bank = await Bun.file(join(root, "public", "bank.json")).json();
const q0 = bank.questions[0]!;
const q1 = bank.questions[1]!;
const wrong = q0.ans.map((a) => a[0]).find((l) => !q0.ok.includes(l))!;

beforeAll(async () => {
  app = await createApp({
    dbPath: join(dir, "t.db"),
    publicDir: join(root, "public"),
    adminDir: join(root, "admin"),
    origin: ORIGIN,
    adminUsers: new Set(["chef"]),
    annotationsToken: TOKEN,
  });
});
afterAll(() => {
  app.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Each call gets its own client IP unless one is given, so per-IP limits stay out of the way. */
function call(path: string, init: RequestInit & { ip?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set("cf-connecting-ip", init.ip ?? `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`);
  return app.fetch(new Request(ORIGIN + path, { ...init, headers }), "127.0.0.1");
}
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const post = (path: string, body: Record<string, string>, extra: Record<string, string> = {}, ip?: string) =>
  call(path, { method: "POST", body: form(body), headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN, ...extra }, ip });
const cookieOf = (r: Response) => /__Host-cap35=([^;]*)/.exec(r.headers.get("set-cookie") ?? "")?.[1] ?? "";
const auth = (c: string, extra: Record<string, string> = {}) => ({ Cookie: `${COOKIE}=${c}`, ...extra });
const syncBody = (events: unknown[], state: unknown = null) => JSON.stringify({ events, state });
const sync = (c: string, events: unknown[], state: unknown = null) =>
  call("/api/sync", { method: "POST", body: syncBody(events, state), headers: auth(c, { "Content-Type": "application/json", Origin: ORIGIN }) });

async function signup(username: string, password = "correct horse battery") {
  const r = await post("/inscription", { username, password });
  expect(r.status).toBe(303);
  return cookieOf(r);
}

describe("comptes", () => {
  test("création : cookie long, HttpOnly, Secure, SameSite=Lax, jeton stocké haché, argon2id", async () => {
    const r = await post("/inscription", { username: "Élodie", password: "une phrase de passe assez longue" });
    expect(r.status).toBe(303);
    const sc = r.headers.get("set-cookie")!;
    expect(sc).toMatch(/^__Host-cap35=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax$/);
    const token = cookieOf(r);
    const u = app.db.query<{ pass_hash: string }, [string]>("SELECT pass_hash FROM users WHERE username = ?").get("élodie")!;
    expect(u.pass_hash.startsWith("$argon2id$")).toBe(true);
    expect(app.db.query("SELECT 1 FROM sessions WHERE token_hash = ?").get(sha256(token))).toBeTruthy();
    expect(app.db.query("SELECT 1 FROM sessions WHERE token_hash = ?").get(token)).toBeNull();
    const me = await call("/api/me", { headers: auth(token) });
    expect(await me.json()).toEqual({ user: { name: "élodie", admin: false } });
  });

  test("règles : nom invalide, mot de passe court, nom déjà pris", async () => {
    expect((await post("/inscription", { username: "a b", password: PW })).status).toBe(400);
    expect((await post("/inscription", { username: "court", password: "123456789" })).status).toBe(400);
    await signup("doublon");
    expect((await post("/inscription", { username: "Doublon", password: PW })).status).toBe(409);
  });

  test("connexion : erreur générique, rotation du jeton, déconnexion révoque", async () => {
    const first = await signup("rotation");
    const bad1 = await post("/connexion", { username: "rotation", password: "mauvais mot de passe" });
    const bad2 = await post("/connexion", { username: "inconnu", password: "mauvais mot de passe" });
    expect(bad1.status).toBe(401);
    expect(bad2.status).toBe(401);
    const msg = (t: string) => /<p class="auth-err"[^>]*>([^<]*)</.exec(t)?.[1];
    expect(msg(await bad1.text())).toBe(msg(await bad2.text()));
    const ok = await post("/connexion", { username: "rotation", password: "correct horse battery" }, auth(first));
    expect(ok.status).toBe(303);
    const second = cookieOf(ok);
    expect(second).not.toBe(first);
    expect((await call("/api/me", { headers: auth(first) })).status).toBe(401);
    expect((await call("/api/me", { headers: auth(second) })).status).toBe(200);
    const out = await post("/deconnexion", {}, auth(second));
    expect(out.status).toBe(303);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call("/api/me", { headers: auth(second) })).status).toBe(401);
  });

  test("Origin étrangère refusée sur les POST", async () => {
    const r = await post("/inscription", { username: "pirate", password: PW }, { Origin: "https://evil.test" });
    expect(r.status).toBe(403);
    const c = await signup("origine");
    const s = await call("/api/sync", { method: "POST", body: syncBody([]), headers: auth(c, { "Content-Type": "application/json", Origin: "https://evil.test" }) });
    expect(s.status).toBe(403);
  });

  test("limite par nom d'utilisateur : 429 après 8 échecs", async () => {
    await signup("cible");
    for (let i = 0; i < 8; i++) expect((await post("/connexion", { username: "cible", password: "pas le bon mot" })).status).toBe(401);
    expect((await post("/connexion", { username: "cible", password: "correct horse battery" })).status).toBe(429);
  });
});

describe("résultats", () => {
  test("le serveur recorrige, ignore les doublons et isole les comptes", async () => {
    const a = await signup("alice");
    const b = await signup("bruno");
    const now = Date.now();
    const exam = {
      type: "exam", cid: "exam-0001-alice", t0: now - 60_000, t1: now, timer: 30,
      items: [{ id: q0.id, sel: q0.ok, ms: 1200 }, { id: q1.id, sel: [], ms: 30000 }],
    };
    const answer = { type: "answer", cid: "ans-0001-alice", at: now, mode: "theme", id: q0.id, sel: [wrong], ms: 900 };
    const forged = { ...exam, cid: "exam-0002-alice", score: 40, items: [{ id: q0.id, sel: ["Z"], ms: 1 }] };
    const r1 = await (await sync(a, [exam, answer, forged], { seq: 3, flags: { [q1.id]: now } })).json();
    expect(r1).toMatchObject({ accepted: 2, duplicates: 0, rejected: 1 });
    const r2 = await (await sync(a, [exam, answer])).json();
    expect(r2).toMatchObject({ accepted: 0, duplicates: 2, rejected: 0 });

    const sa = await (await call("/api/state", { headers: auth(a) })).json();
    expect(sa.exams).toHaveLength(1);
    expect(sa.exams[0].score).toBe(1);
    expect(sa.exams[0].total).toBe(2);
    expect(sa.state.seq).toBe(3);
    const ans = app.db.query<{ ok: number }, []>("SELECT ok FROM answers WHERE cid = 'ans-0001-alice'").get()!;
    expect(ans.ok).toBe(0);

    const sb = await (await call("/api/state", { headers: auth(b) })).json();
    expect(sb).toEqual({ state: null, exams: [] });
  });
});

describe("administration", () => {
  test("/admin : 303 sans compte, 403 pour un élève, 200 pour un admin", async () => {
    const r = await call("/admin");
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/connexion?suite=%2Fadmin");
    const eleve = await signup("eleve");
    expect((await call("/admin", { headers: auth(eleve) })).status).toBe(403);
    const chef = await signup("chef");
    const ok = await call("/admin", { headers: auth(chef) });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("eleve");
  });

  test("le calque d'annotation n'est servi qu'aux admins, jamais mis en cache public", async () => {
    const eleve = await signup("eleve2");
    for (const f of ["/admin/app.js", "/admin/annot.js", "/admin/annot.css"]) {
      expect((await call(f)).status).toBe(401);
      expect((await call(f, { headers: auth(eleve) })).status).toBe(403);
    }
    const chef = cookieOf(await post("/connexion", { username: "chef", password: "correct horse battery" }));
    const r = await call("/admin/annot.js", { headers: auth(chef) });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
  });

  test("remarques : création par l'admin, 403 pour un élève, export par jeton", async () => {
    const chef = cookieOf(await post("/connexion", { username: "chef", password: "correct horse battery" }));
    const eleve = await signup("eleve3");
    const note = { page: "/infos", selector: "main > section", hint: "section", elementText: "Ton compte", elementTag: "section", rect: { x: 1, y: 2, w: 3, h: 4 }, viewport: { w: 390, h: 844, device: "mobile", pointer: "coarse" }, comment: "Texte à revoir" };
    const json = (c: string) => auth(c, { "Content-Type": "application/json", Origin: ORIGIN });
    expect((await call("/api/admin/feedback", { method: "POST", body: JSON.stringify(note), headers: json(eleve) })).status).toBe(403);
    const created = await call("/api/admin/feedback", { method: "POST", body: JSON.stringify(note), headers: json(chef) });
    expect(created.status).toBe(200);
    expect((await call("/api/admin/annotations?since=2026-01-01T00:00:00Z", { headers: auth(eleve) })).status).toBe(403);
    expect((await call("/api/admin/annotations?since=2026-01-01T00:00:00Z", { headers: { Authorization: "Bearer " + "x".repeat(48) } })).status).toBe(401);
    const ex = await call("/api/admin/annotations?since=2026-01-01T00:00:00Z", { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(ex.status).toBe(200);
    const body = await ex.json();
    expect(body.annotations.map((a: { comment: string }) => a.comment)).toContain("Texte à revoir");
  });
});

describe("serveur", () => {
  test("en-têtes de sécurité sur chaque réponse", async () => {
    for (const p of ["/", "/connexion", "/api/me", "/nope"]) {
      const h = (await call(p)).headers;
      expect(h.get("content-security-policy")).toContain("script-src 'self'");
      expect(h.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(h.get("x-content-type-options")).toBe("nosniff");
      expect(h.get("referrer-policy")).toBe("same-origin");
      expect(h.get("strict-transport-security")).toContain("max-age=");
    }
  });

  test("seuls les fichiers de public/ sont servis", async () => {
    for (const p of ["/../src/app.ts", "/data/cap35.db", "/t.db", "/%2e%2e/package.json", "/src/app.ts"]) {
      expect((await call(p)).status).toBe(404);
    }
    expect((await call("/app.js")).status).toBe(200);
  });

  test("pas de script inline dans les pages servies", async () => {
    for (const p of ["/", "/connexion", "/inscription"]) {
      const t = await (await call(p)).text();
      expect(t).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    }
  });
});
