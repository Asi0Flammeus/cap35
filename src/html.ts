// Server-rendered pages (account forms, admin). Every value that comes from a
// user or the database goes through esc(); nothing is ever put in a script.

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]!);

const SIGN =
  '<svg class="auth-sg" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#1f4fae" stroke="#fff" stroke-width="3"/><text x="32" y="43" text-anchor="middle" font-size="30" font-weight="800" fill="#fff" font-family="\'Bricolage Grotesque\', sans-serif">35</text></svg>';

export function htmlPage(title: string, body: string, opts: { css?: string[]; js?: string[]; cls?: string } = {}) {
  const css = ["/app.css", ...(opts.css ?? [])].map((h) => `<link rel="stylesheet" href="${esc(h)}">`).join("");
  const js = (opts.js ?? []).map((s) => `<script src="${esc(s)}" defer></script>`).join("");
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="robots" content="noindex">
<meta name="theme-color" content="#16181d">
<link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
${css}${js}
</head>
<body class="${esc(opts.cls ?? "")}">
${body}
</body>
</html>`;
}

export function html(body: string, status = 200, headers: Record<string, string> = {}) {
  return new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers } });
}

/* ---------- account forms ---------- */

type AuthOpts = { error?: string; username?: string; next?: string };

const hiddenNext = (next?: string) => (next && next !== "/" ? `<input type="hidden" name="suite" value="${esc(next)}">` : "");
const errorLine = (e?: string) => (e ? `<p class="auth-err" role="alert">${esc(e)}</p>` : "");

export function loginPage(o: AuthOpts = {}) {
  return htmlPage(
    "Connexion, Cap 35",
    `<main class="auth">
<header class="auth-head">${SIGN}<p class="auth-brand">Cap 35</p><h1>Connexion</h1><p class="sub">Retrouve tes examens et ton chantier sur tous tes appareils.</p></header>
${errorLine(o.error)}
<form class="auth-form" method="post" action="/connexion">
${hiddenNext(o.next)}
<label for="username">Nom d'utilisateur</label>
<input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required minlength="3" maxlength="24" value="${esc(o.username)}">
<label for="password">Mot de passe</label>
<div class="auth-pw"><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256"><button type="button" class="auth-eye" data-eye="password" aria-pressed="false">Afficher</button></div>
<button type="submit" class="cta">Se connecter</button>
</form>
<p class="auth-alt">Pas encore de compte ? <a href="/inscription">Créer un compte</a></p>
<p class="sub auth-foot">Mot de passe oublié ? Demande à William de le réinitialiser.</p>
</main>`,
    { js: ["/auth.js"], cls: "auth-body" },
  );
}

export function signupPage(o: AuthOpts = {}) {
  return htmlPage(
    "Créer un compte, Cap 35",
    `<main class="auth">
<header class="auth-head">${SIGN}<p class="auth-brand">Cap 35</p><h1>Créer ton compte</h1><p class="sub">Un nom d'utilisateur et un mot de passe, rien d'autre. Ton téléphone peut retenir le mot de passe pour toi.</p></header>
${errorLine(o.error)}
<form class="auth-form" method="post" action="/inscription">
<label for="username">Nom d'utilisateur</label>
<input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required minlength="3" maxlength="24" aria-describedby="username-help" value="${esc(o.username)}">
<small id="username-help">3 à 24 caractères : lettres, chiffres, point, tiret ou tiret bas.</small>
<label for="password">Mot de passe</label>
<div class="auth-pw"><input id="password" name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="256" aria-describedby="password-help"><button type="button" class="auth-eye" data-eye="password" aria-pressed="false">Afficher</button></div>
<small id="password-help">10 caractères minimum. Une phrase de plusieurs mots marche très bien.</small>
<button type="button" class="btn" id="gen">Générer un mot de passe</button>
<p class="auth-note" id="gen-note" role="status" hidden>Mot de passe généré et affiché ci-dessus. Laisse ton téléphone l'enregistrer quand il te le propose, ou note-le.</p>
<button type="submit" class="cta">Créer mon compte</button>
</form>
<p class="auth-alt">Déjà un compte ? <a href="/connexion">Se connecter</a></p>
</main>`,
    { js: ["/auth.js"], cls: "auth-body" },
  );
}

export function messagePage(title: string, text: string, status: number) {
  return html(
    htmlPage(
      `${title}, Cap 35`,
      `<main class="auth"><header class="auth-head">${SIGN}<h1>${esc(title)}</h1><p class="sub">${esc(text)}</p></header><p class="auth-alt"><a href="/">Retour à Cap 35</a></p></main>`,
      { cls: "auth-body" },
    ),
    status,
  );
}
