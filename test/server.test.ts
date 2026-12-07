import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, COOKIE, type App } from "../src/app";
import { adminCommand } from "../src/cli";
import { openDb, setAdmin } from "../src/db";
import { ipKey, sha256 } from "../src/security";
import { Database } from "bun:sqlite";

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

  test("échecs par compte et par client : 8 échecs bloquent ce client seulement", async () => {
    await signup("cible");
    const a = "198.51.100.7";
    for (let i = 0; i < 8; i++) expect((await post("/connexion", { username: "cible", password: "pas le bon mot" }, {}, a)).status).toBe(401);
    expect((await post("/connexion", { username: "cible", password: PW }, {}, a)).status).toBe(429);
    // The owner, from another connection, still gets in.
    expect((await post("/connexion", { username: "cible", password: PW }, {}, "203.0.113.50")).status).toBe(303);
  });

  test("échecs par compte et par client : une même /64 IPv6 compte comme un seul client", async () => {
    await signup("cible6");
    for (let i = 1; i <= 8; i++) expect((await post("/connexion", { username: "cible6", password: "pas le bon mot" }, {}, `2001:db8:5:5::${i}`)).status).toBe(401);
    expect((await post("/connexion", { username: "cible6", password: PW }, {}, "2001:db8:5:5:ffff:1:2:3")).status).toBe(429);
    expect((await post("/connexion", { username: "cible6", password: PW }, {}, "2001:db8:5:6::1")).status).toBe(303);
  });

  test("plafond global par compte : 100 échecs par heure, tous clients confondus", async () => {
    await signup("victime");
    for (let i = 0; i < 100; i++) expect((await post("/connexion", { username: "victime", password: "pas le bon mot" })).status).toBe(401);
    expect((await post("/connexion", { username: "victime", password: PW })).status).toBe(429);
  }, 60_000);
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
    const patron = await signup("patron");
    expect((await call("/admin", { headers: auth(patron) })).status).toBe(403);
    expect((await adminCommand(app.db, ["admin", "patron"])).code).toBe(0);
    const ok = await call("/admin", { headers: auth(patron) });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("eleve");
  });

  test("le calque d'annotation n'est servi qu'aux admins, jamais mis en cache public", async () => {
    const eleve = await signup("eleve2");
    for (const f of ["/admin/app.js", "/admin/annot.js", "/admin/annot.css"]) {
      expect((await call(f)).status).toBe(401);
      expect((await call(f, { headers: auth(eleve) })).status).toBe(403);
    }
    const chef = cookieOf(await post("/connexion", { username: "patron", password: "correct horse battery" }));
    const r = await call("/admin/annot.js", { headers: auth(chef) });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
  });

  test("remarques : création par l'admin, 403 pour un élève, export par jeton", async () => {
    const chef = cookieOf(await post("/connexion", { username: "patron", password: "correct horse battery" }));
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

describe("droits d'administration", () => {
  const nUsers = (name: string) => app.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM users WHERE username = ?").get(name)!.n;
  const meAdmin = async (c: string): Promise<boolean> => (await (await call("/api/me", { headers: auth(c) })).json()).user.admin;

  test("l'inscription refuse un nom de ADMIN_USERS, sans créer de compte, que le compte existe ou non", async () => {
    const r = await post("/inscription", { username: "Chef", password: PW });
    expect(r.status).toBe(403);
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(nUsers("chef")).toBe(0);
    const made = await adminCommand(app.db, ["admin", "chef"]);
    expect(made.code).toBe(0);
    const pw = /: (\S+)$/.exec(made.out)![1]!;
    expect((await post("/inscription", { username: "chef", password: PW })).status).toBe(403);
    expect(nUsers("chef")).toBe(1);
    const c = cookieOf(await post("/connexion", { username: "chef", password: pw }));
    expect(await meAdmin(c)).toBe(true);
  });

  test("un compte créé par l'inscription n'est jamais admin ; la CLI donne et retire le droit", async () => {
    const c = await signup("simple");
    expect(await meAdmin(c)).toBe(false);
    expect((await adminCommand(app.db, ["admin", "simple"])).code).toBe(0);
    expect(await meAdmin(c)).toBe(true);
    expect((await adminCommand(app.db, ["unadmin", "simple"])).code).toBe(0);
    expect(await meAdmin(c)).toBe(false);
    expect((await adminCommand(app.db, ["unadmin", "personne"])).code).toBe(1);
  });

  test("un admin ne peut pas supprimer un autre admin, seulement un élève", async () => {
    const patron = cookieOf(await post("/connexion", { username: "patron", password: PW }));
    const del = (name: string) => post(`/admin/u/${name}/supprimer`, { confirmer: "oui" }, auth(patron));
    expect((await del("chef")).status).toBe(403);
    expect(nUsers("chef")).toBe(1);
    await signup("jetable");
    expect((await del("jetable")).status).toBe(303);
    expect(nUsers("jetable")).toBe(0);
  });

  test("migration : la colonne is_admin reprend une seule fois les comptes de ADMIN_USERS", () => {
    const path = join(dir, "old.db");
    const old = new Database(path, { create: true });
    old.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL)");
    old.exec("INSERT INTO users (username, pass_hash, created_at, last_seen_at) VALUES ('william', 'h', 1, 1), ('eve', 'h', 1, 1)");
    old.close();
    const flags = (db: Database) => Object.fromEntries(db.query<{ username: string; is_admin: number }, []>("SELECT username, is_admin FROM users").all().map((r) => [r.username, r.is_admin]));
    let db = openDb(path, ["william"]);
    expect(flags(db)).toEqual({ william: 1, eve: 0 });
    setAdmin(db, "william", false);
    db.close();
    db = openDb(path, ["william", "eve"]);
    expect(flags(db)).toEqual({ william: 0, eve: 0 });
    db.close();
  });
});

describe("limites par adresse", () => {
  test("IPv6 ramenée à sa /64, IPv4 telle quelle", () => {
    expect(ipKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(ipKey("2001:0DB8:0001:0002:ffff:1:2:3")).toBe("2001:db8:1:2::/64");
    expect(ipKey("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(ipKey("::1")).toBe("0:0:0:0::/64");
    expect(ipKey("2001:db8:1:3::1")).not.toBe(ipKey("2001:db8:1:2::1"));
    expect(ipKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(ipKey(" 203.0.113.9 ")).toBe("203.0.113.9");
  });

  test("inscriptions : 20 par heure pour toute une /64", async () => {
    // Invalid names: counted by the per-client limit, no account created.
    for (let i = 1; i <= 20; i++) expect((await post("/inscription", { username: "x", password: PW }, {}, `2001:db8:77:1::${i.toString(16)}`)).status).toBe(400);
    expect((await post("/inscription", { username: "x", password: PW }, {}, "2001:db8:77:1:9:9:9:9")).status).toBe(429);
    expect((await post("/inscription", { username: "x", password: PW }, {}, "2001:db8:77:2::1")).status).toBe(400);
  });

  test("inscriptions : 30 comptes par jour au total ; les refus ne comptent pas", async () => {
    const d2 = mkdtempSync(join(tmpdir(), "cap35-cap-"));
    const app2 = await createApp({ dbPath: join(d2, "g.db"), publicDir: join(root, "public"), adminDir: join(root, "admin"), origin: ORIGIN, adminUsers: new Set() });
    let n = 0;
    const up = (username: string) =>
      app2.fetch(
        new Request(ORIGIN + "/inscription", {
          method: "POST",
          body: form({ username, password: PW }),
          headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN, "cf-connecting-ip": `192.0.2.${++n}` },
        }),
      );
    try {
      for (let i = 0; i < 5; i++) expect((await up("x")).status).toBe(400);
      for (let i = 0; i < 30; i++) expect((await up(`eleve${i}`)).status).toBe(303);
      expect((await up("eleve30")).status).toBe(429);
      expect(app2.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM users").get()!.n).toBe(30);
    } finally {
      app2.close();
      rmSync(d2, { recursive: true, force: true });
    }
  }, 60_000);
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
