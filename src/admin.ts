import type { Database } from "bun:sqlite";
import type { Bank } from "./bank";
import type { Config, User } from "./app";
import { json, redirect } from "./http";
import { esc, html, htmlPage, messagePage } from "./html";

// Everything under /admin and /api/admin. Authorisation is decided here on
// every request, from the session cookie (users.is_admin) or, for the two
// annotation export routes only, a bearer token (ANNOTATIONS_TOKEN).

type Deps = {
  db: Database;
  bank: Bank;
  cfg: Config;
  hashPassword: (pw: string) => Promise<string>;
  sameOrigin: (req: Request) => boolean;
  readForm: (req: Request) => Promise<FormData | null>;
  readJson: (req: Request, max: number) => Promise<unknown>;
  isJson: (req: Request) => boolean;
  bearerOk: (req: Request, ip: string) => boolean;
};

const PASS = 35;
const fmt = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "short", year: "numeric" });
const when = (t: number | null | undefined) => (t ? fmt.format(new Date(t)) : ".");
const dur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`;
};
const pct = (k: number, n: number) => (n ? `${Math.round((k / n) * 100)} %` : ".");
const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : undefined);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number, min = 0): v is string => typeof v === "string" && v.length >= min && v.length <= max;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Readable generated password: 4 groups of 4 from 56 unambiguous characters (about 93 bits). */
export function generatePassword(): string {
  const A = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const out: string[] = [];
  while (out.length < 16) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 224 && out.length < 16) out.push(A[b % 56]!); // 224 = 4 * 56: no modulo bias
    }
  }
  return [0, 4, 8, 12].map((i) => out.slice(i, i + 4).join("")).join("-");
}

/** Score line, y from 0 to 40, dashed line at 35. */
function chart(scores: number[], w: number, h: number, big = false): string {
  if (!scores.length) return "";
  const pad = big ? 22 : 3;
  const x = (i: number) => (scores.length === 1 ? w / 2 : pad + (i / (scores.length - 1)) * (w - 2 * pad));
  const y = (s: number) => h - pad - (s / 40) * (h - 2 * pad);
  const pts = scores.map((s, i) => `${x(i).toFixed(1)},${y(s).toFixed(1)}`).join(" ");
  const grid = big
    ? `<g font-size="10" fill="#5d6470">${[0, 20, 40].map((v) => `<text x="2" y="${(y(v) + 3).toFixed(1)}">${v}</text>`).join("")}</g>`
    : "";
  const dots = big ? scores.map((s, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(s).toFixed(1)}" r="3" fill="${s >= PASS ? "#17804a" : "#16181d"}"/>`).join("") : "";
  return `<svg class="${big ? "adm-chart" : "spark"}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Scores des examens, du plus ancien au plus récent">${grid}<path d="M${pad} ${y(PASS).toFixed(1)}H${w - pad}" stroke="#1f4fae" stroke-dasharray="4 3"/><polyline fill="none" stroke="#16181d" stroke-width="${big ? 2.5 : 1.6}" points="${pts}"/>${dots}</svg>`;
}

export function adminRoutes(d: Deps) {
  const { db, bank } = d;
  const q = {
    totals: db.query<{ users: number; exams: number; answers: number; active: number }, [number]>(
      "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM exams) AS exams, (SELECT COUNT(*) FROM answers) AS answers, (SELECT COUNT(*) FROM users WHERE last_seen_at >= ?) AS active",
    ),
    users: db.query<{ id: number; username: string; created_at: number; last_seen_at: number; exams: number; best: number | null; passed: number; answers: number; answers_ok: number | null }, [number]>(
      `SELECT u.id, u.username, u.created_at, u.last_seen_at,
        (SELECT COUNT(*) FROM exams e WHERE e.user_id = u.id) AS exams,
        (SELECT MAX(score) FROM exams e WHERE e.user_id = u.id) AS best,
        (SELECT COUNT(*) FROM exams e WHERE e.user_id = u.id AND e.score >= ?) AS passed,
        (SELECT COUNT(*) FROM answers a WHERE a.user_id = u.id) AS answers,
        (SELECT SUM(ok) FROM answers a WHERE a.user_id = u.id) AS answers_ok
       FROM users u ORDER BY u.last_seen_at DESC`,
    ),
    allScores: db.query<{ user_id: number; score: number }, []>("SELECT user_id, score FROM exams ORDER BY ended_at"),
    recent: db.query<{ id: number; username: string; started_at: number; ended_at: number; score: number; total: number }, []>(
      "SELECT e.id, u.username, e.started_at, e.ended_at, e.score, e.total FROM exams e JOIN users u ON u.id = e.user_id ORDER BY e.ended_at DESC LIMIT 30",
    ),
    hardest: db.query<{ qid: string; n: number; wrong: number }, []>(
      "SELECT qid, COUNT(*) AS n, SUM(1 - ok) AS wrong FROM (SELECT qid, ok FROM exam_items UNION ALL SELECT qid, ok FROM answers) GROUP BY qid HAVING n >= 3 ORDER BY CAST(SUM(1 - ok) AS REAL) / COUNT(*) DESC, n DESC LIMIT 25",
    ),
    openNotes: db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM annotations WHERE status = 'open' AND deleted_at IS NULL"),
    user: db.query<{ id: number; username: string; created_at: number; last_seen_at: number; is_admin: number }, [string]>(
      "SELECT id, username, created_at, last_seen_at, is_admin FROM users WHERE username = ?",
    ),
    userExams: db.query<{ id: number; started_at: number; ended_at: number; score: number; total: number; timer: number }, [number]>(
      "SELECT id, started_at, ended_at, score, total, timer FROM exams WHERE user_id = ? ORDER BY ended_at",
    ),
    userResults: db.query<{ qid: string; ok: number }, [number, number]>(
      "SELECT i.qid, i.ok FROM exam_items i JOIN exams e ON e.id = i.exam_id WHERE e.user_id = ? UNION ALL SELECT qid, ok FROM answers WHERE user_id = ?",
    ),
    userTraining: db.query<{ mode: string; n: number; k: number }, [number]>("SELECT mode, COUNT(*) AS n, SUM(ok) AS k FROM answers WHERE user_id = ? GROUP BY mode"),
    exam: db.query<{ id: number; username: string; started_at: number; ended_at: number; score: number; total: number; timer: number }, [number]>(
      "SELECT e.id, u.username, e.started_at, e.ended_at, e.score, e.total, e.timer FROM exams e JOIN users u ON u.id = e.user_id WHERE e.id = ?",
    ),
    examItems: db.query<{ pos: number; qid: string; img: string; sel: string; ok: number; ms: number }, [number]>(
      "SELECT pos, qid, img, sel, ok, ms FROM exam_items WHERE exam_id = ? ORDER BY pos",
    ),
    setPass: db.query("UPDATE users SET pass_hash = ? WHERE id = ?"),
    dropSessions: db.query("DELETE FROM sessions WHERE user_id = ?"),
    dropUser: db.query("DELETE FROM users WHERE id = ?"),
    notes: db.query<NoteRow, []>(
      "SELECT a.*, u.username FROM annotations a LEFT JOIN users u ON u.id = a.user_id WHERE a.deleted_at IS NULL ORDER BY (a.status = 'open') DESC, a.created_at DESC LIMIT 300",
    ),
    notesSince: db.query<NoteRow, [number]>(
      "SELECT a.*, u.username FROM annotations a LEFT JOIN users u ON u.id = a.user_id WHERE a.updated_at >= ? ORDER BY a.updated_at LIMIT 1000",
    ),
    myNotes: db.query<NoteRow, [number, string]>(
      "SELECT a.*, NULL AS username FROM annotations a WHERE a.user_id = ? AND a.page = ? AND a.status = 'open' AND a.deleted_at IS NULL ORDER BY a.created_at",
    ),
    note: db.query<NoteRow, [string]>("SELECT a.*, NULL AS username FROM annotations a WHERE a.id = ?"),
    addNote: db.query(
      "INSERT INTO annotations (id, user_id, page, selector, hint, element_text, element_tag, rect, viewport, comment, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    editNote: db.query("UPDATE annotations SET comment = ?, edited_at = ?, updated_at = ? WHERE id = ?"),
    deleteNote: db.query("UPDATE annotations SET deleted_at = ?, updated_at = ? WHERE id = ?"),
    resolveNote: db.query("UPDATE annotations SET status = 'resolved', resolution = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND status = 'open'"),
  };

  const nav = (on: string) =>
    `<nav class="adm-nav"><a href="/admin"${on === "home" ? ' aria-current="page"' : ""}>Statistiques</a><a href="/admin/remarques"${on === "notes" ? ' aria-current="page"' : ""}>Remarques</a><a href="/">Retour à l'app</a></nav>`;
  const page = (title: string, on: string, body: string, status = 200) =>
    html(htmlPage(`${title}, admin Cap 35`, `<main class="adm"><header class="adm-head"><h1>${esc(title)}</h1>${nav(on)}</header>${body}</main>`, { css: ["/admin/admin.css"], cls: "adm-body" }), status);
  const qText = (qid: string) => {
    const x = bank.byId.get(qid);
    return x ? x.q + (x.qb ? ` / ${x.qb}` : "") : qid;
  };

  /* ---------- pages ---------- */

  function dashboard() {
    const t = q.totals.get(Date.now() - 7 * 86_400_000)!;
    const scores = new Map<number, number[]>();
    for (const r of q.allScores.all()) (scores.get(r.user_id) ?? scores.set(r.user_id, []).get(r.user_id)!).push(r.score);
    const users = q.users.all(PASS);
    const notes = q.openNotes.get()!.n;
    const rows = users
      .map((u) => {
        const s = scores.get(u.id) ?? [];
        const last5 = s.slice(-5);
        const avg = last5.length ? (last5.reduce((a, b) => a + b, 0) / last5.length).toFixed(1).replace(".", ",") : ".";
        return `<tr><td><a href="/admin/u/${encodeURIComponent(u.username)}">${esc(u.username)}</a></td><td>${esc(day.format(new Date(u.created_at)))}</td><td>${esc(when(u.last_seen_at))}</td><td class="n">${u.exams}</td><td class="n">${avg}</td><td class="n">${u.best ?? "."}</td><td class="n">${u.passed}</td><td class="n">${u.answers}</td><td class="n">${pct(u.answers_ok ?? 0, u.answers)}</td><td>${chart(s.slice(-20), 120, 32)}</td></tr>`;
      })
      .join("");
    const recent = q.recent
      .all()
      .map((e) => `<tr><td><a href="/admin/e/${e.id}">${esc(when(e.ended_at))}</a></td><td>${esc(e.username)}</td><td class="n ${e.score >= PASS ? "ok" : "ko"}">${e.score} / ${e.total}</td><td class="n">${dur(e.ended_at - e.started_at)}</td></tr>`)
      .join("");
    const hard = q.hardest
      .all()
      .map((h) => {
        const x = bank.byId.get(h.qid);
        return `<tr><td><code>${esc(h.qid)}</code></td><td>${esc(x?.th ?? "")}</td><td>${esc(qText(h.qid))}</td><td class="n">${h.n}</td><td class="n ko">${pct(h.wrong, h.n)}</td></tr>`;
      })
      .join("");
    return page(
      "Statistiques",
      "home",
      `<div class="adm-kpis"><div><small>Comptes</small><b>${t.users}</b></div><div><small>Actifs sur 7 jours</small><b>${t.active}</b></div><div><small>Examens blancs</small><b>${t.exams}</b></div><div><small>Réponses d'entraînement</small><b>${t.answers}</b></div><div><small>Remarques ouvertes</small><b><a href="/admin/remarques">${notes}</a></b></div></div>
<h2>Comptes</h2>
${users.length ? `<div class="adm-scroll"><table><thead><tr><th>Utilisateur</th><th>Créé le</th><th>Dernière visite</th><th>Examens</th><th>Moyenne des 5 derniers</th><th>Meilleur</th><th>Réussis</th><th>Entraînement</th><th>Juste</th><th>Scores</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="sub">Aucun compte pour le moment.</p>'}
<h2>Derniers examens</h2>
${recent ? `<div class="adm-scroll"><table><thead><tr><th>Fin</th><th>Utilisateur</th><th>Score</th><th>Durée</th></tr></thead><tbody>${recent}</tbody></table></div>` : '<p class="sub">Aucun examen pour le moment.</p>'}
<h2>Questions les plus ratées</h2>
<p class="sub">Au moins 3 réponses, examens et entraînement confondus.</p>
${hard ? `<div class="adm-scroll"><table><thead><tr><th>Question</th><th>Thème</th><th>Énoncé</th><th>Réponses</th><th>Ratées</th></tr></thead><tbody>${hard}</tbody></table></div>` : '<p class="sub">Pas encore assez de réponses.</p>'}`,
    );
  }

  function userPage(name: string) {
    const u = q.user.get(name);
    if (!u) return page("Compte introuvable", "home", '<p class="sub">Ce compte n\'existe pas ou a été supprimé.</p>', 404);
    const exams = q.userExams.all(u.id);
    const per = new Map<string, [number, number]>();
    for (const r of q.userResults.all(u.id, u.id)) {
      const th = bank.byId.get(r.qid)?.th;
      if (!th) continue;
      const p = per.get(th) ?? per.set(th, [0, 0]).get(th)!;
      p[1]++;
      p[0] += r.ok;
    }
    const training = q.userTraining.all(u.id);
    const trainLine = training.length
      ? training.map((t) => `${t.mode === "theme" ? "Par thème" : "Chantier"} : ${t.n} réponses, ${pct(t.k, t.n)} justes`).join(". ")
      : "Aucune réponse d'entraînement.";
    const list = exams
      .slice()
      .reverse()
      .map((e) => `<tr><td><a href="/admin/e/${e.id}">${esc(when(e.ended_at))}</a></td><td class="n ${e.score >= PASS ? "ok" : "ko"}">${e.score} / ${e.total}</td><td class="n">${dur(e.ended_at - e.started_at)}</td><td class="n">${e.timer} s</td></tr>`)
      .join("");
    const themes = bank.themes
      .map((t) => {
        const p = per.get(t.code) ?? [0, 0];
        return `<tr><td>${esc(t.code)}</td><td>${esc(t.label)}</td><td class="n">${p[1]}</td><td class="n">${pct(p[0], p[1])}</td></tr>`;
      })
      .join("");
    const enc = encodeURIComponent(u.username);
    return page(
      u.username,
      "home",
      `<p class="sub">Créé le ${esc(when(u.created_at))}. Dernière visite le ${esc(when(u.last_seen_at))}.${u.is_admin ? " Administrateur." : ""}</p>
<h2>Examens blancs (${exams.length})</h2>
${exams.length ? chart(exams.map((e) => e.score), 640, 180, true) + `<div class="adm-scroll"><table><thead><tr><th>Fin</th><th>Score</th><th>Durée</th><th>Minuterie</th></tr></thead><tbody>${list}</tbody></table></div>` : '<p class="sub">Aucun examen.</p>'}
<h2>Entraînement</h2><p>${esc(trainLine)}</p>
<h2>Réussite par thème</h2><p class="sub">Examens et entraînement confondus.</p>
<div class="adm-scroll"><table><thead><tr><th>Thème</th><th></th><th>Réponses</th><th>Justes</th></tr></thead><tbody>${themes}</tbody></table></div>
<h2>Compte</h2>
<form method="post" action="/admin/u/${enc}/mot-de-passe" class="adm-form"><p>Crée un nouveau mot de passe et déconnecte ce compte partout. Le nouveau mot de passe s'affiche une seule fois.</p><button type="submit" class="btn">Réinitialiser le mot de passe</button></form>
<form method="post" action="/admin/u/${enc}/supprimer" class="adm-form"><p>Supprime le compte et tous ses résultats, sans retour possible.</p><label class="adm-check"><input type="checkbox" name="confirmer" value="oui" required> Je confirme la suppression</label><button type="submit" class="btn btn-r">Supprimer ce compte</button></form>`,
    );
  }

  function examPage(id: number) {
    const e = q.exam.get(id);
    if (!e) return page("Examen introuvable", "home", '<p class="sub">Cet examen n\'existe pas.</p>', 404);
    const rows = q.examItems
      .all(id)
      .map((i) => {
        const x = bank.byId.get(i.qid);
        return `<tr><td class="n">${i.pos + 1}</td><td><code>${esc(i.qid)}</code></td><td>${esc(qText(i.qid))}</td><td>${esc(i.sel.split("").join(", ") || "aucune")}</td><td>${esc(x ? x.ok.join(", ") : "")}</td><td class="${i.ok ? "ok" : "ko"}">${i.ok ? "Juste" : "Faux"}</td><td class="n">${dur(i.ms)}</td></tr>`;
      })
      .join("");
    return page(
      `Examen de ${e.username}`,
      "home",
      `<p class="sub">Commencé le ${esc(when(e.started_at))}, fini le ${esc(when(e.ended_at))} (${dur(e.ended_at - e.started_at)}), ${e.timer} s par question. <a href="/admin/u/${encodeURIComponent(e.username)}">Voir le compte</a></p>
<p class="adm-score ${e.score >= PASS ? "ok" : "ko"}">${e.score} / ${e.total}</p>
<div class="adm-scroll"><table><thead><tr><th>N°</th><th>Question</th><th>Énoncé</th><th>Réponse</th><th>Bonne</th><th></th><th>Temps</th></tr></thead><tbody>${rows}</tbody></table></div>`,
    );
  }

  async function resetPassword(name: string) {
    const u = q.user.get(name);
    if (!u) return page("Compte introuvable", "home", '<p class="sub">Ce compte n\'existe pas.</p>', 404);
    const pw = generatePassword();
    q.setPass.run(await d.hashPassword(pw), u.id);
    q.dropSessions.run(u.id);
    return page(
      "Mot de passe réinitialisé",
      "home",
      `<p>Nouveau mot de passe de <b>${esc(u.username)}</b>, affiché une seule fois :</p><p class="adm-secret"><code>${esc(pw)}</code></p><p class="sub">Ce compte est déconnecté sur tous ses appareils. Transmets ce mot de passe à la personne ; elle pourra l'enregistrer dans son téléphone à la prochaine connexion.</p><p><a href="/admin/u/${encodeURIComponent(u.username)}">Retour au compte</a></p>`,
    );
  }

  async function deleteUser(req: Request, name: string, me: User) {
    const form = await d.readForm(req);
    if (form?.get("confirmer") !== "oui") return page("Suppression annulée", "home", '<p class="sub">Coche la case de confirmation pour supprimer un compte.</p>', 400);
    const u = q.user.get(name);
    if (!u) return page("Compte introuvable", "home", '<p class="sub">Ce compte n\'existe pas.</p>', 404);
    if (u.id === me.id) return page("Suppression refusée", "home", '<p class="sub">Tu ne peux pas supprimer ton propre compte depuis cette page.</p>', 400);
    if (u.is_admin) return page("Suppression refusée", "home", '<p class="sub">Un compte administrateur ne se supprime pas depuis cette page.</p>', 403);
    q.dropUser.run(u.id);
    return redirect("/admin");
  }

  function notesPage() {
    const rows = q.notes
      .all()
      .map((n) => {
        const open = n.status === "open";
        return `<li class="adm-note${open ? "" : " done"}"><header><b>${esc(n.page)}</b><span>${esc(when(n.created_at))}${n.username ? `, ${esc(n.username)}` : ""}</span></header><p class="adm-note-hint">${esc(n.hint ?? "")}</p><p class="adm-note-text">${esc(n.comment)}</p><p class="sub"><code>${esc(n.selector)}</code></p>${
          open
            ? `<form method="post" action="/admin/remarques/${encodeURIComponent(n.id)}/traitee"><button type="submit" class="btn">Marquer comme traitée</button></form>`
            : `<p class="sub">Traitée le ${esc(when(n.resolved_at))}${n.resolution ? ` : ${esc(n.resolution)}` : ""}</p>`
        }</li>`;
      })
      .join("");
    return page(
      "Remarques",
      "notes",
      `<p class="sub">Notes posées avec le mode annotation (réglage réservé aux administrateurs, onglet Infos). Export : <code>GET /api/admin/annotations?since=&lt;date ISO&gt;</code>.</p>${rows ? `<ol class="adm-notes">${rows}</ol>` : '<p class="sub">Aucune remarque.</p>'}`,
    );
  }

  /* ---------- annotations API ---------- */

  const forFront = (n: NoteRow) => ({
    id: n.id,
    ts: iso(n.created_at),
    page: n.page,
    selector: n.selector,
    hint: n.hint ?? undefined,
    elementText: n.element_text ?? undefined,
    rect: n.rect ? JSON.parse(n.rect) : undefined,
    comment: n.comment,
    edited_at: iso(n.edited_at),
  });

  const forExport = (n: NoteRow) => ({
    id: n.id,
    author: n.username,
    page: n.page,
    selector: n.selector,
    hint: n.hint,
    element_text: n.element_text,
    element_tag: n.element_tag,
    rect: n.rect ? JSON.parse(n.rect) : null,
    viewport: n.viewport ? JSON.parse(n.viewport) : null,
    comment: n.comment,
    status: n.deleted_at ? "deleted" : n.status,
    resolution: n.resolution,
    created_at: iso(n.created_at),
    updated_at: iso(n.updated_at),
    edited_at: iso(n.edited_at) ?? null,
    deleted_at: iso(n.deleted_at) ?? null,
    resolved_at: iso(n.resolved_at) ?? null,
  });

  /** Same fields and limits as the mockups' /api/prototype-feedback (centaur-infra deploy/awp/maquette-web/feedback.ts). */
  function validateCreate(b: Record<string, unknown>) {
    if (!str(b.page, 500, 1) || !b.page.startsWith("/")) return null;
    if (!str(b.selector, 2000)) return null;
    const comment = typeof b.comment === "string" ? b.comment.trim() : "";
    if (!str(comment, 4000, 1)) return null;
    for (const [k, max] of [["elementText", 300], ["elementTag", 50], ["hint", 200]] as const) if (b[k] !== undefined && !str(b[k], max)) return null;
    let rect: string | null = null;
    if (b.rect !== undefined) {
      const r = b.rect;
      if (!isObj(r) || !num(r.x) || !num(r.y) || !num(r.w) || !num(r.h)) return null;
      rect = JSON.stringify({ x: r.x, y: r.y, w: r.w, h: r.h });
    }
    let viewport: string | null = null;
    if (b.viewport !== undefined) {
      const v = b.viewport;
      if (!isObj(v) || !num(v.w) || !num(v.h) || (v.device !== "mobile" && v.device !== "desktop")) return null;
      if (v.pointer !== undefined && v.pointer !== "coarse" && v.pointer !== "fine") return null;
      viewport = JSON.stringify({ w: v.w, h: v.h, device: v.device, ...(v.pointer ? { pointer: v.pointer } : {}) });
    }
    return {
      page: b.page,
      selector: b.selector,
      hint: (b.hint as string | undefined) ?? null,
      elementText: (b.elementText as string | undefined) ?? null,
      elementTag: (b.elementTag as string | undefined) ?? null,
      rect,
      viewport,
      comment,
    };
  }

  async function feedback(req: Request, url: URL, me: User) {
    if (req.method === "GET") return json(q.myNotes.all(me.id, url.searchParams.get("page") ?? "").map(forFront));
    if (req.method !== "POST") return json({ error: "Méthode refusée" }, 405);
    if (!d.isJson(req)) return json({ error: "JSON attendu" }, 415);
    const b = await d.readJson(req, 64 * 1024);
    if (!isObj(b)) return json({ error: "Validation error" }, 400);
    const action = b.action ?? "create";
    const now = Date.now();
    if (action === "create") {
      const v = validateCreate(b);
      if (!v) return json({ error: "Validation error" }, 400);
      const id = crypto.randomUUID();
      q.addNote.run(id, me.id, v.page, v.selector, v.hint, v.elementText, v.elementTag, v.rect, v.viewport, v.comment, now, now);
      return json({ ok: true, item: forFront(q.note.get(id)!) });
    }
    if ((action !== "edit" && action !== "delete") || !str(b.id, 100, 1)) return json({ error: "Validation error" }, 400);
    const n = q.note.get(b.id);
    // Unknown, deleted or someone else's: same answer.
    if (!n || n.deleted_at || n.user_id !== me.id) return json({ error: "Not found" }, 404);
    if (n.status !== "open") return json({ error: "Already applied" }, 409);
    if (action === "edit") {
      const comment = typeof b.comment === "string" ? b.comment.trim() : "";
      if (!str(comment, 4000, 1)) return json({ error: "Validation error" }, 400);
      q.editNote.run(comment, now, now, n.id);
      return json({ ok: true, item: forFront(q.note.get(n.id)!) });
    }
    q.deleteNote.run(now, now, n.id);
    return json({ ok: true });
  }

  async function annotationsApi(req: Request, url: URL, user: User | null, ip: string) {
    const viaBearer = d.bearerOk(req, ip);
    if (!viaBearer) {
      if (!user) return json({ error: "Non connecté" }, 401);
      if (!user.admin) return json({ error: "Accès refusé" }, 403);
      if (req.method === "POST" && !d.sameOrigin(req)) return json({ error: "Origine refusée" }, 403);
    }
    if (url.pathname === "/api/admin/annotations" && req.method === "GET") {
      const raw = url.searchParams.get("since");
      const since = raw ? Date.parse(raw) : 0;
      if (Number.isNaN(since)) return json({ error: "since: date ISO attendue" }, 400);
      return json({ now: new Date().toISOString(), annotations: q.notesSince.all(since).map(forExport) });
    }
    if (url.pathname === "/api/admin/annotations/resolve" && req.method === "POST") {
      if (!d.isJson(req)) return json({ error: "JSON attendu" }, 415);
      const b = await d.readJson(req, 16 * 1024);
      if (!isObj(b) || !str(b.id, 100, 1) || (b.resolution !== undefined && !str(b.resolution, 2000))) return json({ error: "Validation error" }, 400);
      const r = q.resolveNote.run((b.resolution as string | undefined) ?? null, Date.now(), Date.now(), b.id);
      return r.changes ? json({ ok: true }) : json({ error: "Not found or already resolved" }, 404);
    }
    return json({ error: "Introuvable" }, 404);
  }

  /* ---------- routing ---------- */

  async function route(req: Request, url: URL, user: User | null, ip: string): Promise<Response> {
    const path = url.pathname;
    const m = req.method;
    if (path === "/api/admin/annotations" || path === "/api/admin/annotations/resolve") return annotationsApi(req, url, user, ip);

    const api = path.startsWith("/api/");
    if (!user) {
      if (api) return json({ error: "Non connecté" }, 401);
      return m === "GET" ? redirect(`/connexion?suite=${encodeURIComponent(path)}`) : messagePage("Accès refusé", "Connecte-toi d'abord.", 403);
    }
    if (!user.admin) return api ? json({ error: "Accès refusé" }, 403) : messagePage("Accès refusé", "Cette page est réservée aux administrateurs de Cap 35.", 403);
    if (m === "POST" && !d.sameOrigin(req)) return api ? json({ error: "Origine refusée" }, 403) : messagePage("Requête refusée", "Ce formulaire doit être envoyé depuis Cap 35.", 403);

    if (path === "/api/admin/feedback") return feedback(req, url, user);
    if (api) return json({ error: "Introuvable" }, 404);

    if (path === "/admin" && m === "GET") return dashboard();
    if (path === "/admin/remarques" && m === "GET") return notesPage();
    let seg: string[];
    try {
      seg = path.split("/").slice(2).map(decodeURIComponent);
    } catch {
      return page("Introuvable", "home", "", 404);
    }
    if (seg[0] === "u" && seg[1] && seg.length === 2 && m === "GET") return userPage(seg[1]);
    if (seg[0] === "u" && seg[1] && seg[2] === "mot-de-passe" && seg.length === 3 && m === "POST") return resetPassword(seg[1]);
    if (seg[0] === "u" && seg[1] && seg[2] === "supprimer" && seg.length === 3 && m === "POST") return deleteUser(req, seg[1], user);
    if (seg[0] === "e" && /^\d{1,12}$/.test(seg[1] ?? "") && seg.length === 2 && m === "GET") return examPage(Number(seg[1]));
    if (seg[0] === "remarques" && seg[1] && seg[2] === "traitee" && seg.length === 3 && m === "POST") {
      q.resolveNote.run(null, Date.now(), Date.now(), seg[1]);
      return redirect("/admin/remarques");
    }
    return page("Introuvable", "home", '<p class="sub">Cette page d\'administration n\'existe pas.</p>', 404);
  }

  return { route };
}

type NoteRow = {
  id: string;
  user_id: number | null;
  username: string | null;
  page: string;
  selector: string;
  hint: string | null;
  element_text: string | null;
  element_tag: string | null;
  rect: string | null;
  viewport: string | null;
  comment: string;
  status: string;
  resolution: string | null;
  created_at: number;
  updated_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  resolved_at: number | null;
};
