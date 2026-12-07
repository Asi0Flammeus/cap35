/* Cap 35 : interface. Aucune dépendance. L'état de jeu vit dans localStorage, un par compte,
   pour que tout marche hors ligne. Chaque examen et chaque réponse entre aussi dans une file
   d'envoi vers le serveur, vidée dès qu'il y a du réseau. */
(function () {
  'use strict';
  const C = self.Core;
  const $app = document.getElementById('app');
  const USER_KEY = 'cap35.user';
  const IMG_CACHE = 'cap35-img-v1';
  const PASS = 35;          // seuil de réussite sur 40
  const EXIT = 2;           // bonnes réponses de suite pour sortir du chantier
  const SESSION = 10;       // questions par série d'entraînement
  const TIMERS = [20, 30, 45];
  const BATCH = 20;         // événements par envoi au serveur
  const MAX_MS = 3600000;

  let bank = null;
  let me = readMe();
  let st = null;
  let queue = [];
  let ver = 0;
  let ui = { view: 'home' };
  let tick = null;
  const off = { done: 0, total: 0, state: 'wait' };
  const sync = { busy: false, timer: null, lost: false };

  /* ---------- compte et état ---------- */
  function readMe() {
    try { const m = JSON.parse(localStorage.getItem(USER_KEY) || 'null'); return m && typeof m.name === 'string' ? m : null; } catch (e) { return null; }
  }
  function setMe(u) { me = { name: u.name, admin: !!u.admin }; try { localStorage.setItem(USER_KEY, JSON.stringify(me)); } catch (e) { /* stockage indisponible */ } }
  function goLogin() { try { localStorage.removeItem(USER_KEY); } catch (e) { /* idem */ } location.replace('/connexion'); }
  const key = (k) => 'cap35.' + k + '.' + me.name;
  function blank() { return { seq: 0, q: {}, ch: {}, exams: [], cur: null, flags: {}, set: { timer: 30 }, days: {}, reset: 0, dirty: false }; }
  function load() {
    try { return Object.assign(blank(), JSON.parse(localStorage.getItem(key('v1')) || '{}')); } catch (e) { return blank(); }
  }
  function loadQueue() {
    try { const q = JSON.parse(localStorage.getItem(key('queue')) || '[]'); return Array.isArray(q) ? q : []; } catch (e) { return []; }
  }
  function useUser() { st = load(); queue = loadQueue(); }
  function store() {
    try { localStorage.setItem(key('v1'), JSON.stringify(st)); localStorage.setItem(key('queue'), JSON.stringify(queue)); } catch (e) { /* stockage plein ou privé */ }
  }
  /* Tout changement (réponses, chantier, réglages, signalements) part aussi sur le compte. */
  function save() { st.dirty = true; ver++; store(); schedule(); }
  function cid() { return Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join(''); }

  /* ---------- envoi au serveur ---------- */
  function schedule(ms) { clearTimeout(sync.timer); sync.timer = setTimeout(flush, ms == null ? 1500 : ms); }
  function blob() { return { seq: st.seq, q: st.q, ch: st.ch, flags: st.flags, set: st.set, days: st.days, reset: st.reset }; }
  async function flush() {
    if (sync.busy || sync.lost || !st || (!queue.length && !st.dirty) || navigator.onLine === false) return;
    sync.busy = true; syncPaint();
    try {
      while (queue.length || st.dirty) {
        const batch = queue.slice(0, BATCH), v = ver;
        const r = await fetch('/api/sync', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: batch, state: blob() }) });
        if (r.status === 401) { lost(); return; }
        if (!r.ok) throw new Error('envoi ' + r.status);
        const sent = new Set(batch.map((e) => e.cid));
        queue = queue.filter((e) => !sent.has(e.cid));
        if (!queue.length && v === ver) st.dirty = false;
        store();
      }
    } catch (e) { schedule(30000); } finally { sync.busy = false; syncPaint(); }
  }
  /* Session refusée par le serveur : on garde tout sur le téléphone, envoi après reconnexion. */
  function lost() { sync.lost = true; syncPaint(); if (ui.view !== 'exam' && ui.view !== 'sess') goLogin(); }
  function syncText() {
    if (sync.lost) return 'Session expirée : reconnecte-toi pour envoyer tes résultats.';
    if (!queue.length && !st.dirty) return 'Tout est enregistré sur ton compte.';
    const wait = navigator.onLine === false ? ', envoi dès que tu auras du réseau.' : (sync.busy ? ', envoi en cours.' : ', envoi bientôt.');
    return (queue.length ? pl(queue.length, 'résultat', 'résultats') + ' en attente' : 'Progression enregistrée sur ce téléphone') + wait;
  }
  function syncPaint() { if (st) document.querySelectorAll('[data-sync]').forEach((el) => { el.textContent = syncText(); }); }

  async function fetchMe() {
    const r = await fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' });
    if (r.status === 401) return null;
    if (!r.ok) throw new Error('compte ' + r.status);
    return (await r.json()).user;
  }

  /* Sur un nouvel appareil : la progression du compte ; partout : les examens passés ailleurs. */
  async function restore() {
    const r = await fetch('/api/state', { cache: 'no-store', credentials: 'same-origin' });
    if (!r.ok) return;
    const d = await r.json();
    let changed = false;
    if (d.state && typeof d.state === 'object' && !st.seq && !st.exams.length && !Object.keys(st.flags).length) {
      ['seq', 'q', 'flags', 'days', 'reset'].forEach((k) => { if (d.state[k] != null) st[k] = d.state[k]; });
      // Rendered into HTML: integers only.
      const s = d.state.set, c = d.state.ch;
      if (s && typeof s === 'object' && Number.isInteger(s.timer)) st.set = Object.assign({}, st.set, { timer: s.timer });
      if (c && typeof c === 'object' && !Array.isArray(c)) {
        st.ch = {};
        for (const [id, n] of Object.entries(c)) if (Number.isInteger(n)) st.ch[id] = n;
      }
      changed = true;
    }
    const have = new Set(st.exams.map((e) => e.cid));
    for (const e of d.exams || []) {
      if (have.has(e.cid) || e.t1 <= (st.reset || 0)) continue;
      st.exams.push({ cid: e.cid, d: e.t1, t0: e.t0, score: e.score, items: e.items });
      changed = true;
    }
    if (!changed) return;
    st.exams.sort((a, b) => a.d - b.d);
    if (st.exams.length > 60) st.exams = st.exams.slice(-60);
    store();
    if (ui.view === 'home' || ui.view === 'stats') render(true);
  }
  const dayKey = (t) => { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };

  function record(q, sel) {
    const ok = C.grade(q, sel);
    const e = st.q[q.id] || (st.q[q.id] = { n: 0, k: 0, l: 0, s: 0 });
    st.seq++; e.n++; e.s = st.seq; e.l = ok ? 1 : 0; if (ok) e.k++;
    if (!ok) { if (!st.flags[q.id]) st.ch[q.id] = 0; }
    else if (q.id in st.ch) { st.ch[q.id]++; if (st.ch[q.id] >= EXIT) delete st.ch[q.id]; }
    st.days[dayKey(Date.now())] = 1;
    return ok;
  }

  /* ---------- petits outils ---------- */
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const h = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const fr = (n) => (Math.round(n * 10) / 10).toFixed(1).replace('.', ',').replace(',0', '');
  const ic = (id) => '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#' + id + '"/></svg>';
  const pl = (n, one, many) => n + ' ' + (n > 1 ? many : one);
  const src = (img) => 'img/' + img + '.webp';
  const chantierIds = () => Object.keys(st.ch).filter((id) => bank.byId[id] && !st.flags[id]);

  function themeStats(code) {
    const r = { total: 0, seen: 0, good: 0, n: 0, k: 0 };
    for (const q of bank.byTheme[code]) {
      r.total++;
      const e = st.q[q.id];
      if (e) { r.seen++; r.n += e.n; r.k += e.k; if (e.l) r.good++; }
    }
    r.rate = r.n ? r.k / r.n : null;
    return r;
  }
  /* Thème le plus rentable : faible ET lourd à l'examen. */
  function weakest() {
    let best = null;
    for (const t of bank.themes) {
      const s = themeStats(t.code);
      if (s.n < 5) continue;
      const w = (1 - s.rate) * t.per_exam;
      if (w > 0 && (!best || w > best.w)) best = { t: t, s: s, w: w };
    }
    return best;
  }
  function lastExams(n) { return st.exams.slice(-n); }
  function average(n) { const l = lastExams(n); return l.length ? l.reduce((a, e) => a + e.score, 0) / l.length : null; }
  function streak() {
    let n = 0; const d = new Date();
    if (!st.days[dayKey(d)]) d.setDate(d.getDate() - 1);
    while (st.days[dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }

  /* ---------- morceaux communs ---------- */
  function tabs(on) {
    const items = [['home', 'ic-accueil', 'Accueil'], ['themes', 'ic-themes', 'Thèmes'], ['chantier', 'ic-chantier', 'Chantier'], ['stats', 'ic-stats', 'Stats'], ['infos', 'ic-infos', 'Infos']];
    const n = bank ? chantierIds().length : 0;
    return '<nav class="tabs" aria-label="Navigation">' + items.map((i) =>
      '<button type="button" data-act="go" data-view="' + i[0] + '"' + (on === i[0] ? ' class="on" aria-current="page"' : '') + '>' + ic(i[1]) + i[2] +
      (i[0] === 'chantier' && n ? '<i class="pip">' + n + '</i>' : '') + '</button>').join('') + '</nav>';
  }

  /* Découpe une question en blocs énoncé + réponses (forme double : A/B puis C/D). */
  function blocks(q) {
    if (!q.qb) return [{ text: q.q, ans: q.ans }];
    const half = Math.ceil(q.ans.length / 2);
    return [{ text: q.q, ans: q.ans.slice(0, half) }, { text: q.qb, ans: q.ans.slice(half) }];
  }

  function questionHTML(q, o) {
    const body = blocks(q).map((b) =>
      '<p class="qz-q">' + h(b.text) + '</p><div class="opts">' + b.ans.map((a) =>
        '<button type="button" class="opt" data-act="pick" data-l="' + a[0] + '" aria-pressed="false"><b>' + a[0] + '</b><span>' + h(a[1]) + '</span></button>').join('') + '</div>').join('');
    return '<div class="qz' + (o.dark ? ' nuit' : '') + '">' +
      '<header class="qz-top"><span class="qz-n">' + o.left + '</span><span class="chip">Thème ' + q.th + ', ' + h(bank.themeOf[q.th].label.replace(/^(La |Le |Les |L')/, '')) + '</span>' + o.right + '</header>' +
      (o.timer ? '<div class="qz-timer"><i id="tbar"></i></div>' : '<div class="qz-prog"><i style="width:' + o.prog + '%"></i></div>') +
      '<div class="qz-main"><button type="button" class="qz-img" data-act="zoom" data-img="' + q.img + '" aria-label="Agrandir l\'image">' +
      '<img src="' + src(q.img) + '" width="900" height="506" alt="Photo de la situation">' + '<i>' + ic('ic-loupe') + '</i></button>' +
      '<div class="qz-side">' + (q.sit ? '<p class="qz-sit">' + h(q.sit) + '</p>' : '') + body +
      '<p class="qz-hint">' + (q.qb ? 'Deux questions : réponds aux deux.' : 'Une ou plusieurs bonnes réponses.') + '</p>' +
      '<button type="button" class="cta cta-j" data-act="validate" id="val" disabled>Valider</button></div></div></div>';
  }

  function answersHTML(q, sel) {
    return blocks(q).map((b) => '<p class="fb-q">' + h(b.text) + '</p><ul class="ans">' + b.ans.map((a) => {
      const s = sel.indexOf(a[0]) >= 0, ok = q.ok.indexOf(a[0]) >= 0;
      const k = s && ok ? ['ok', 'ta réponse, juste', 'ic-ok'] : s ? ['ko', 'ta réponse, fausse', 'ic-ko'] : ok ? ['miss', 'la bonne, pas cochée', 'ic-ok'] : ['', '', ''];
      return '<li class="' + k[0] + '"><b>' + a[0] + '</b><span class="ans-t">' + h(a[1]) + '</span>' + (k[1] ? '<em>' + ic(k[2]) + k[1] + '</em>' : '') + '</li>';
    }).join('') + '</ul>').join('');
  }

  function refLabel(r) { return r.t === 'code_route' ? 'Code de la route, art. ' + r.a : (r.a || 'Source officielle'); }
  function explainHTML(q) {
    const refs = q.refs.map((r) => '<details class="ref"><summary>' + h(refLabel(r)) + '</summary>' +
      (r.quote ? '<blockquote>' + h(r.quote) + '</blockquote>' : '') +
      (r.url ? '<a href="' + h(r.url) + '" target="_blank" rel="noopener noreferrer">Ouvrir la source (en ligne)</a>' : '') + '</details>').join('');
    return '<div class="note note-b"><h3>La règle</h3><p>' + h(q.exp) + '</p></div>' +
      (refs ? '<div class="refs"><h3>Références</h3>' + refs + '</div>' : '') +
      (q.conf !== 'high' ? '<p class="warn">Question moins sûre que les autres : en cas de doute, demande à ton moniteur.</p>' : '') +
      '<p class="tags"><span>Thème ' + q.th + '</span><span>' + h(q.sub) + '</span>' + (q.qb ? '<span>Double énoncé</span>' : '') + (q.ok.length > 1 && !q.qb ? '<span>Plusieurs bonnes réponses</span>' : '') + '</p>' +
      '<button type="button" class="link" data-act="flag" data-id="' + q.id + '">' + (st.flags[q.id] ? 'Signalée et mise de côté. Annuler' : 'Je ne suis pas d\'accord avec cette correction') + '</button>';
  }

  /* ---------- écrans ---------- */
  const V = {};

  V.home = function () {
    const avg = average(5), n = Math.min(5, st.exams.length), ch = chantierIds().length, w = weakest(), sk = streak();
    let cap;
    if (avg == null) cap = '<p class="cap-n">35 <small>sur 40</small></p><p class="cap-t">C\'est la note à tenir le jour de l\'examen. Lance ton premier examen blanc pour voir où tu en es.</p>';
    else {
      const gap = PASS - avg;
      cap = '<p class="cap-n">' + fr(avg) + ' <small>sur 40</small></p><p class="cap-t">' + (n > 1 ? 'Ta moyenne sur tes ' + n + ' derniers examens' : 'Ton score au premier examen') + '. ' +
        (gap > 0 ? 'Il te manque ' + fr(gap) + ' ' + (gap >= 2 ? 'points' : 'point') + ' pour tenir le cap.' : 'Tu tiens le cap, continue.') + '</p>';
    }
    const exam = st.cur
      ? '<button type="button" class="cta" data-act="resume">Reprendre l\'examen, question ' + (st.cur.i + 1) + ' sur 40</button><button type="button" class="link" data-act="abandon">Abandonner cet examen</button>'
      : '<button type="button" class="cta" data-act="exam">Lancer un examen blanc</button><p class="sub">40 questions, ' + h(st.set.timer) + ' secondes par question, correction à la fin.</p>';
    const tip = w
      ? '<div class="note note-b"><h3>Le plus rentable à travailler</h3><p>Thème ' + w.t.code + ', ' + h(w.t.label.toLowerCase()) + ' : ' + Math.round(w.s.rate * 100) + ' % de réussite, et ' + pl(w.t.per_exam, 'question', 'questions') + ' sur 40 à l\'examen.</p>' +
        '<button type="button" class="btn" data-act="theme" data-code="' + w.t.code + '">Faire ' + SESSION + ' questions du thème ' + w.t.code + '</button></div>'
      : '';
    return '<header class="top"><span class="brand"><svg viewBox="0 0 64 64" aria-hidden="true"><use href="#sg-35"/></svg>Cap 35</span>' +
      (sk ? '<span class="streak"><b>' + sk + '</b>' + (sk > 1 ? 'jours' : 'jour') + '</span>' : '') + '</header>' +
      '<main class="body home"><div class="col"><section class="cap"><svg class="cap-sg" viewBox="0 0 64 64" role="img" aria-label="Objectif 35"><use href="#sg-35"/></svg><div>' + cap + '</div></section>' +
      '<div class="stack">' + exam + '</div></div>' +
      '<div class="col"><div class="tiles">' +
      '<button type="button" class="tile tile-j" data-act="go" data-view="chantier"><svg viewBox="0 0 64 58" aria-hidden="true"><use href="#sg-travaux"/></svg><b>' + (ch ? pl(ch, 'question', 'questions') : 'Chantier vide') + '</b><span>' + (ch ? 'à réparer au chantier' : 'aucune erreur à réparer') + '</span></button>' +
      '<button type="button" class="tile" data-act="go" data-view="themes"><i class="sq">L</i><b>Par thème</b><span>10 thèmes, ' + bank.questions.length + ' questions</span></button>' +
      '</div>' + tip + '<p class="offl" id="offl">' + offText() + '</p></div></main>' + tabs('home');
  };

  V.exam = function () {
    const cur = st.cur, q = bank.byId[cur.ids[cur.i]];
    ui.q = q; ui.sel = [];
    return questionHTML(q, {
      dark: true, timer: true,
      left: 'Question <b>' + (cur.i + 1) + '</b> / ' + cur.ids.length,
      right: '<span class="qz-time"><b id="tsec">' + h(st.set.timer) + '</b> s</span><button type="button" class="qz-x" data-act="go" data-view="home">Quitter</button>'
    });
  };

  V.sess = function () {
    const s = ui.sess, q = bank.byId[s.cur];
    const title = s.mode === 'chantier' ? 'Chantier' : 'Thème ' + s.code;
    const left = title + ', <b>' + (s.done + 1) + '</b>' + (s.mode === 'theme' ? ' / ' + s.len : '');
    const prog = s.mode === 'theme' ? (s.done / s.len) * 100 : (s.out / Math.max(1, s.out + s.queue.length + 1)) * 100;
    const quit = '<button type="button" class="qz-x" data-act="endsess">Arrêter</button>';
    if (s.phase === 'q') { ui.q = q; ui.sel = []; return questionHTML(q, { left: left, right: quit, prog: prog }); }
    const part = s.sel.some((l) => q.ok.indexOf(l) >= 0);
    const head = s.ok ? ['ok', 'Juste', 'Bien vu.'] : part ? ['ko', 'Presque', 'Une partie de ta réponse est bonne, pas tout.'] : ['ko', 'Raté', 'Regarde la règle, tu la reverras.'];
    let fate = '';
    if (st.flags[q.id]) fate = '';
    else if (!s.ok) fate = 'Cette question part au chantier. ' + EXIT + ' bonnes réponses de suite et elle en sort.';
    else if (q.id in st.ch) fate = 'Encore une bonne réponse une prochaine fois et elle sort du chantier.';
    else if (s.wasIn) fate = 'Sortie du chantier, bien joué.';
    return '<div class="fb"><header class="fb-head ' + head[0] + '"><span class="fb-score">' + head[1] + '</span><b>' + head[2] + '</b></header>' +
      '<div class="qz-main"><button type="button" class="qz-img" data-act="zoom" data-img="' + q.img + '" aria-label="Agrandir l\'image"><img src="' + src(q.img) + '" width="900" height="506" alt="Photo de la situation"><i>' + ic('ic-loupe') + '</i></button>' +
      '<div class="qz-side">' + (q.sit ? '<p class="qz-sit">' + h(q.sit) + '</p>' : '') + answersHTML(q, s.sel) + explainHTML(q) +
      (fate ? '<p class="fate"><svg viewBox="0 0 64 58" aria-hidden="true"><use href="#sg-travaux"/></svg>' + fate + '</p>' : '') +
      '<button type="button" class="cta" data-act="next">' + (s.queue.length ? 'Question suivante' : 'Terminer') + '</button></div></div></div>';
  };

  V.sessEnd = function () {
    const s = ui.sess, ch = chantierIds().length;
    const line = s.mode === 'chantier'
      ? pl(s.out, 'question sortie', 'questions sorties') + ' du chantier, ' + (ch ? 'il en reste ' + ch + '.' : 'il est vide.')
      : pl(s.good, 'bonne réponse', 'bonnes réponses') + ' sur ' + s.done + (s.code ? ' au thème ' + s.code + '.' : '.');
    return '<main class="body end"><h1>' + (s.done ? 'Série terminée' : 'Rien à faire ici') + '</h1><p class="lead">' + (s.done ? line : 'Aucune question à poser pour le moment.') + '</p>' +
      (s.mode === 'theme' ? '<button type="button" class="cta" data-act="theme" data-code="' + s.code + '">Encore ' + SESSION + ' questions du thème ' + s.code + '</button>' : '') +
      (ch && s.mode === 'theme' ? '<button type="button" class="btn" data-act="chantier">Réparer mes erreurs (' + ch + ')</button>' : '') +
      '<button type="button" class="btn" data-act="go" data-view="home">Retour à l\'accueil</button></main>' + tabs(s.mode === 'chantier' ? 'chantier' : 'themes');
  };

  V.themes = function () {
    return '<header class="top"><h1>Thèmes</h1><span class="sub">' + SESSION + ' questions par série</span></header><main class="body"><ul class="themes">' + bank.themes.map((t) => {
      const s = themeStats(t.code);
      return '<li><button type="button" data-act="theme" data-code="' + t.code + '"><i class="sq">' + t.code + '</i><div><b>' + h(t.label) + '</b>' +
        '<span class="bar" role="img" aria-label="' + s.good + ' questions réussies sur ' + s.total + '"><i style="width:' + (s.good / s.total) * 100 + '%"></i><u style="width:' + ((s.seen - s.good) / s.total) * 100 + '%"></u></span>' +
        '<small>' + s.good + ' réussies sur ' + s.total + (s.rate == null ? '' : ', ' + Math.round(s.rate * 100) + ' % de réussite') + '</small></div>' +
        '<em>' + t.per_exam + '<small>sur 40</small></em></button></li>';
    }).join('') + '</ul><p class="sub">Barre bleue : questions réussies la dernière fois. Jaune : vues mais ratées. Le chiffre à droite est le nombre de questions du thème à l\'examen.</p></main>' + tabs('themes');
  };

  V.chantier = function () {
    const ids = chantierIds().sort((a, b) => st.q[a].s - st.q[b].s);
    const list = ids.map((id) => {
      const q = bank.byId[id];
      return '<li><i class="sq">' + q.th + '</i><div><b>' + h(q.notion.charAt(0).toUpperCase() + q.notion.slice(1)) + '</b><small>' + h(q.sub) + '</small></div>' +
        '<span class="dots" role="img" aria-label="' + h(st.ch[id]) + ' bonne réponse sur ' + EXIT + '">' + Array.from({ length: EXIT }, (_, i) => '<i' + (i < st.ch[id] ? ' class="f"' : '') + '></i>').join('') + '</span></li>';
    }).join('');
    return '<header class="ch-head"><svg viewBox="0 0 64 58" aria-hidden="true"><use href="#sg-travaux"/></svg><div><h1>' + (ids.length ? pl(ids.length, 'question', 'questions') : 'Chantier vide') + '</h1>' +
      '<p>' + (ids.length ? 'en chantier. ' + EXIT + ' bonnes réponses de suite et une question en sort.' : 'Chaque question ratée arrive ici, et en sort après ' + EXIT + ' bonnes réponses de suite.') + '</p></div></header>' +
      '<main class="body">' + (ids.length ? '<button type="button" class="cta" data-act="chantier">Réparer mes erreurs</button><ul class="pool">' + list + '</ul>'
        : '<button type="button" class="cta" data-act="go" data-view="themes">S\'entraîner par thème</button>') + '</main>' + tabs('chantier');
  };

  function examScore(ex) {
    const per = {};
    for (const t of bank.themes) per[t.code] = [0, 0];
    const items = ex.items.filter((it) => bank.byId[it.id]).map((it, i) => {
      const q = bank.byId[it.id], ok = C.grade(q, it.sel);
      per[q.th][1]++; if (ok) per[q.th][0]++;
      return { q: q, sel: it.sel, ok: ok, n: i + 1 };
    });
    return { per: per, items: items };
  }

  V.result = function () {
    const ex = ui.exam, r = examScore(ex), pass = ex.score >= PASS, errs = r.items.filter((i) => !i.ok);
    const show = ui.filter === 'all' ? errs.concat(r.items.filter((i) => i.ok)) : errs;
    const d = new Date(ex.d).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    return '<header class="res-head ' + (pass ? 'ok' : 'ko') + '"><div class="res-disc"><b>' + ex.score + '</b><small>sur 40</small></div><div><h1>' + (pass ? 'Examen réussi' : 'Pas encore') + '</h1>' +
      '<p>' + (pass ? 'Au-dessus de la barre des ' + PASS + '. Bien joué.' : 'Il te manque ' + pl(PASS - ex.score, 'point', 'points') + ' pour atteindre ' + PASS + '.') + '</p><small>' + h(d) + '</small></div></header>' +
      '<main class="body"><ul class="per">' + bank.themes.map((t) => {
        const p = r.per[t.code];
        return '<li class="' + (p[0] === p[1] ? 'full' : '') + '"><i class="sq">' + t.code + '</i><span>' + h(t.label) + '</span><b>' + p[0] + ' / ' + p[1] + '</b></li>';
      }).join('') + '</ul>' +
      '<div class="filters" role="group" aria-label="Filtrer la correction"><button type="button" data-act="filter" data-f="err" aria-pressed="' + (ui.filter !== 'all') + '">Erreurs (' + errs.length + ')</button><button type="button" data-act="filter" data-f="all" aria-pressed="' + (ui.filter === 'all') + '">Toutes (' + r.items.length + ')</button></div>' +
      (show.length ? '' : '<p class="lead">Aucune erreur. Sans faute.</p>') +
      show.map((it) => '<article class="card ' + (it.ok ? 'ok' : 'ko') + '"><header><span class="card-n">Question ' + it.n + '</span><span class="verdict">' + ic(it.ok ? 'ic-ok' : 'ic-ko') + (it.ok ? 'Juste' : it.sel.length ? 'Faux' : 'Pas de réponse') + '</span></header>' +
        '<button type="button" class="qz-img" data-act="zoom" data-img="' + it.q.img + '" aria-label="Agrandir l\'image"><img loading="lazy" src="' + src(it.q.img) + '" width="900" height="506" alt="Photo de la situation"><i>' + ic('ic-loupe') + '</i></button>' +
        '<div class="card-b">' + (it.q.sit ? '<p class="qz-sit">' + h(it.q.sit) + '</p>' : '') + answersHTML(it.q, it.sel) + explainHTML(it.q) + '</div></article>').join('') +
      '<div class="stack"><button type="button" class="cta" data-act="exam">Lancer un autre examen blanc</button>' +
      (chantierIds().length ? '<button type="button" class="btn" data-act="chantier">Réparer mes erreurs (' + chantierIds().length + ')</button>' : '') +
      '<button type="button" class="btn" data-act="go" data-view="home">Retour à l\'accueil</button></div></main>';
  };

  function chart(list) {
    const W = 320, H = 150, x0 = 28, x1 = W - 10, y0 = 14, y1 = H - 22;
    const lo = Math.min(25, Math.min.apply(null, list.map((e) => e.score)) - 2);
    const y = (s) => y1 - ((s - lo) / (40 - lo)) * (y1 - y0);
    const x = (i) => (list.length === 1 ? (x0 + x1) / 2 : x0 + (i / (list.length - 1)) * (x1 - x0));
    const pts = list.map((e, i) => x(i).toFixed(1) + ',' + y(e.score).toFixed(1));
    const last = list[list.length - 1];
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Scores des ' + list.length + ' derniers examens, seuil à 35">' +
      '<g stroke="#e3e6ec"><path d="M' + x0 + ' ' + y(40) + 'H' + x1 + 'M' + x0 + ' ' + y(30) + 'H' + x1 + 'M' + x0 + ' ' + y(lo) + 'H' + x1 + '"/></g>' +
      '<g font-size="10" fill="#6b7280"><text x="6" y="' + (y(40) + 3) + '">40</text><text x="6" y="' + (y(30) + 3) + '">30</text></g>' +
      '<path d="M' + x0 + ' ' + y(35) + 'H' + x1 + '" stroke="#1f4fae" stroke-width="2" stroke-dasharray="5 4"/><text x="6" y="' + (y(35) + 3) + '" font-size="10" font-weight="800" fill="#1f4fae">35</text>' +
      '<polyline fill="none" stroke="#16181d" stroke-width="2.5" stroke-linejoin="round" points="' + pts.join(' ') + '"/>' +
      list.map((e, i) => '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(e.score).toFixed(1) + '" r="3" fill="' + (e.score >= PASS ? '#17804a' : '#16181d') + '"/>').join('') +
      '<circle cx="' + x(list.length - 1).toFixed(1) + '" cy="' + y(last.score).toFixed(1) + '" r="5.5" fill="#f2c200" stroke="#16181d" stroke-width="2"/>' +
      '<text x="' + W / 2 + '" y="' + (H - 5) + '" font-size="10" fill="#6b7280" text-anchor="middle">un point par examen, pointillé bleu : la barre des 35</text></svg>';
  }

  V.stats = function () {
    const n = st.exams.length, last = n ? st.exams[n - 1].score : null, avg = average(5);
    const best = n ? Math.max.apply(null, st.exams.map((e) => e.score)) : null;
    const passed = st.exams.filter((e) => e.score >= PASS).length;
    const seen = Object.keys(st.q).filter((id) => bank.byId[id]).length;
    let ans = 0, good = 0; for (const id in st.q) { ans += st.q[id].n; good += st.q[id].k; }
    const hist = st.exams.map((e, i) => [e, i]).reverse().map((p) =>
      '<li><button type="button" data-act="review" data-i="' + p[1] + '"><span>' + h(new Date(p[0].d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })) + ', ' + h(new Date(p[0].d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })) + '</span>' +
      '<b class="' + (p[0].score >= PASS ? 'ok' : 'ko') + '">' + p[0].score + ' / 40</b><em>Voir la correction</em></button></li>').join('');
    return '<header class="top"><h1>Ta progression</h1><span class="sub">' + pl(n, 'examen blanc', 'examens blancs') + '</span></header><main class="body"><p class="sub" data-sync></p>' +
      '<div class="kpis"><div><small>Dernier examen</small><b>' + (last == null ? '.' : last) + '</b></div><div><small>Moyenne des 5 derniers</small><b>' + (avg == null ? '.' : fr(avg)) + '</b></div><div><small>Meilleur score</small><b>' + (best == null ? '.' : best) + '</b></div></div>' +
      (n ? chart(lastExams(20)) : '<p class="lead">Pas encore d\'examen blanc. Le premier pose ton point de départ.</p><button type="button" class="cta" data-act="exam">Lancer un examen blanc</button>') +
      '<ul class="facts"><li><b>' + passed + '</b> ' + (passed > 1 ? 'examens réussis' : 'examen réussi') + ' à ' + PASS + ' ou plus</li><li><b>' + seen + '</b> questions vues sur ' + bank.questions.length + '</li><li><b>' + (ans ? Math.round((good / ans) * 100) + ' %' : '.') + '</b> de bonnes réponses sur ' + pl(ans, 'réponse', 'réponses') + '</li><li><b>' + chantierIds().length + '</b> en chantier</li></ul>' +
      (n ? '<h2>Tes examens</h2><ul class="hist">' + hist + '</ul>' : '') + '</main>' + tabs('stats');
  };

  V.infos = function () {
    const fl = Object.keys(st.flags);
    return '<header class="top"><h1>Infos</h1></header><main class="body infos">' +
      '<section><h2>Ton compte</h2><p>Connecté en tant que <b data-me></b>.</p><p class="sub" data-sync></p>' +
      '<form method="post" action="/deconnexion" data-logout><button type="submit" class="btn">Se déconnecter</button></form></section>' +
      '<section><h2>Ce que c\'est, honnêtement</h2><p>Cap 35 n\'est pas la banque officielle de l\'examen du code. Les ' + Object.keys(bank.images).length + ' images ont été générées par une IA. Les ' + bank.questions.length + ' questions ont été écrites puis vérifiées par des IA à partir du texte du Code de la route et de sources publiques. Aucun humain ne les a toutes relues.</p>' +
      '<p>Il peut rester des erreurs. Si une correction te paraît fausse, touche « Je ne suis pas d\'accord » sous la question et demande à ton moniteur. La répartition des 40 questions par thème est celle que citent les auto-écoles.</p></section>' +
      '<section><h2>Temps par question</h2><p>Le vrai examen laisse 20 secondes après la lecture de la question à voix haute. Ici tu lis toi-même, d\'où 30 secondes par défaut.</p>' +
      '<div class="filters" role="group" aria-label="Temps par question">' + TIMERS.map((t) => '<button type="button" data-act="timer" data-t="' + t + '" aria-pressed="' + (st.set.timer === t) + '">' + t + ' s</button>').join('') + '</div></section>' +
      '<section><h2>Hors ligne</h2><p id="offl2">' + offText() + '</p><p>Sans réseau, tes résultats restent sur ce téléphone et partent sur ton compte dès que la connexion revient.</p><p>Pour l\'avoir comme une app : sur iPhone, bouton Partager puis « Sur l\'écran d\'accueil ». Sur Android, menu du navigateur puis « Installer l\'application ».</p></section>' +
      '<section><h2>Questions signalées</h2>' + (fl.length ? '<p>' + pl(fl.length, 'question mise', 'questions mises') + ' de côté : ' + h(fl.join(', ')) + '. William les voit dans ses statistiques pour les corriger.</p>'
        : '<p>Aucune pour le moment.</p>') + '</section>' +
      '<section><h2>Repartir de zéro</h2><p>Efface tes scores, ton chantier et ta progression, sur tous tes appareils. Les résultats déjà envoyés restent dans les statistiques de William.</p><button type="button" class="btn btn-r" data-act="reset">Tout effacer</button></section>' +
      '<p class="sub">Banque du ' + h(String(bank.v).slice(0, 10)) + '. Tes résultats sont enregistrés sur ton compte pour que tu les retrouves sur tous tes appareils. William, qui gère Cap 35, voit les statistiques de chaque compte.</p></main>' + tabs('infos');
  };

  /* ---------- rendu et minuterie ---------- */
  function render(keepScroll) {
    stopTimer();
    $app.innerHTML = V[ui.view]();
    document.body.classList.toggle('nuit', ui.view === 'exam');
    if (!keepScroll) window.scrollTo(0, 0);
    if (ui.view === 'exam' || (ui.view === 'sess' && ui.sess.phase === 'q')) ui.t = Date.now();
    if (ui.view === 'exam') startTimer();
    document.querySelectorAll('.zoom').forEach((z) => z.remove());
    document.querySelectorAll('[data-me]').forEach((el) => { el.textContent = me.name; });
    syncPaint();
    window.dispatchEvent(new CustomEvent('cap35:render', { detail: { view: ui.view } }));
  }
  function go(view) { ui.view = view; render(); }
  function stopTimer() { if (tick) { clearInterval(tick); tick = null; } }
  function startTimer() {
    const total = st.set.timer * 1000, end = Date.now() + total;
    const bar = document.getElementById('tbar'), sec = document.getElementById('tsec');
    const step = () => {
      const left = end - Date.now();
      if (left <= 0) { submitExam(); return; }
      bar.style.width = (left / total) * 100 + '%';
      sec.textContent = Math.ceil(left / 1000);
      sec.parentNode.classList.toggle('low', left < 6000);
    };
    step(); tick = setInterval(step, 200);
  }

  function submitExam() {
    const cur = st.cur;
    cur.ans.push(ui.sel.slice().sort());
    (cur.ms || (cur.ms = [])).push(Math.min(MAX_MS, Date.now() - ui.t));
    cur.i++;
    if (cur.i < cur.ids.length) { save(); render(); return; }
    let score = 0;
    const items = cur.ids.map((id, i) => { if (record(bank.byId[id], cur.ans[i])) score++; return { id: id, sel: cur.ans[i], ms: cur.ms[i] || 0 }; });
    const ex = { cid: cid(), d: Date.now(), t0: cur.t0 || Date.now(), score: score, items: items };
    st.exams.push(ex);
    if (st.exams.length > 60) st.exams = st.exams.slice(-60);
    st.cur = null;
    queue.push({ type: 'exam', cid: ex.cid, t0: ex.t0, t1: ex.d, timer: st.set.timer, items: items });
    save(); schedule(0);
    ui.exam = ex; ui.filter = 'err'; go('result');
  }

  function startSess(mode, code) {
    const ids = mode === 'chantier' ? chantierIds().sort((a, b) => st.q[a].s - st.q[b].s) : C.drawTheme(bank, st, code, SESSION);
    ui.sess = { mode: mode, code: code, queue: ids, len: ids.length, done: 0, good: 0, out: 0, phase: 'q' };
    nextSess();
  }
  function nextSess() {
    const s = ui.sess;
    if (!s.queue.length) { go('sessEnd'); return; }
    s.cur = s.queue.shift(); s.phase = 'q'; go('sess');
  }

  /* ---------- hors ligne ---------- */
  function offText() {
    if (off.state === 'none') return 'Hors ligne indisponible dans ce navigateur : garde une connexion.';
    if (off.state === 'wait') return 'Préparation du mode hors ligne...';
    if (off.done >= off.total) return 'Prêt hors ligne : ' + off.total + ' images sur ' + off.total + ' enregistrées.';
    return (off.state === 'stop' ? 'Images hors ligne incomplètes : ' : 'Enregistrement des images pour le mode hors ligne : ') + off.done + ' sur ' + off.total + (off.state === 'stop' ? '. Rouvre l\'app avec une connexion.' : '.');
  }
  function offPaint() { ['offl', 'offl2'].forEach((id) => { const el = document.getElementById(id); if (el) el.textContent = offText(); }); }
  async function cacheImages() {
    if (!('caches' in self) || !('serviceWorker' in navigator)) { off.state = 'none'; offPaint(); return; }
    try {
      const c = await caches.open(IMG_CACHE);
      const have = new Set((await c.keys()).map((r) => r.url.split('/').pop()));
      const ids = Object.keys(bank.images), todo = ids.filter((i) => !have.has(i + '.webp'));
      off.total = ids.length; off.done = ids.length - todo.length; off.state = 'run'; offPaint();
      const work = async () => {
        for (let id = todo.shift(); id; id = todo.shift()) {
          const r = await fetch(src(id));
          if (!r.ok || r.redirected) throw new Error('image ' + id);
          await c.put(src(id), r); off.done++; offPaint();
        }
      };
      await Promise.all([work(), work(), work(), work()]);
    } catch (e) { off.state = 'stop'; offPaint(); }
  }

  /* ---------- actions ---------- */
  const A = {
    go: (d) => go(d.view),
    exam: () => { st.cur = { ids: C.drawExam(bank, st), i: 0, ans: [], ms: [], t0: Date.now() }; save(); go('exam'); },
    resume: () => go('exam'),
    abandon: () => { if (confirm('Abandonner cet examen ? Il ne comptera pas.')) { st.cur = null; save(); render(); } },
    pick: (d, el) => {
      const i = ui.sel.indexOf(d.l);
      if (i >= 0) ui.sel.splice(i, 1); else ui.sel.push(d.l);
      el.classList.toggle('sel', i < 0); el.setAttribute('aria-pressed', String(i < 0));
      document.getElementById('val').disabled = !ui.sel.length;
    },
    validate: () => {
      if (ui.view === 'exam') { submitExam(); return; }
      const s = ui.sess, q = ui.q;
      s.sel = ui.sel.slice().sort(); s.wasIn = q.id in st.ch;
      s.ok = record(q, s.sel);
      queue.push({ type: 'answer', cid: cid(), at: Date.now(), mode: s.mode, id: q.id, sel: s.sel, ms: Math.min(MAX_MS, Date.now() - ui.t) });
      save();
      s.done++; if (s.ok) s.good++;
      if (s.mode === 'chantier') {
        if (!s.ok) s.queue.splice(Math.min(3, s.queue.length), 0, q.id);
        else if (!(q.id in st.ch)) s.out++;
      }
      s.phase = 'fb'; render();
    },
    next: () => nextSess(),
    endsess: () => go('sessEnd'),
    theme: (d) => startSess('theme', d.code),
    chantier: () => startSess('chantier'),
    filter: (d) => { ui.filter = d.f; render(true); },
    review: (d) => { ui.exam = st.exams[+d.i]; ui.filter = 'err'; go('result'); },
    timer: (d) => { st.set.timer = +d.t; save(); render(true); },
    flag: (d) => {
      if (st.flags[d.id]) delete st.flags[d.id]; else { st.flags[d.id] = Date.now(); delete st.ch[d.id]; }
      save(); render(true);
    },
    reset: () => {
      if (!confirm('Effacer toute ta progression ? Tes scores et ton chantier repartent de zéro sur tous tes appareils.')) return;
      st = Object.assign(blank(), { set: st.set, reset: Date.now() }); save(); go('home');
    },
    zoom: (d) => {
      const z = document.createElement('button');
      z.type = 'button'; z.className = 'zoom'; z.setAttribute('aria-label', 'Fermer l\'image');
      z.innerHTML = '<img src="' + src(d.img) + '" alt="Photo de la situation, agrandie">';
      z.onclick = () => z.remove();
      document.body.appendChild(z);
      z.scrollLeft = (z.scrollWidth - z.clientWidth) / 2; z.focus();
    }
  };
  $app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (el && !el.disabled && A[el.dataset.act]) A[el.dataset.act](el.dataset, el);
  });
  /* Déconnexion : on tente d'abord d'envoyer ce qui attend encore. */
  $app.addEventListener('submit', async (e) => {
    const f = e.target;
    if (!f.matches('[data-logout]')) return;
    e.preventDefault();
    const b = f.querySelector('button');
    b.disabled = true; b.textContent = 'Envoi de tes résultats...';
    await Promise.race([flush(), new Promise((r) => setTimeout(r, 4000))]);
    if (queue.length && !confirm('Des résultats ne sont pas encore envoyés. Ils partiront à ta prochaine connexion sur ce téléphone. Te déconnecter quand même ?')) {
      b.disabled = false; b.textContent = 'Se déconnecter';
      return;
    }
    try { localStorage.removeItem(USER_KEY); } catch (err) { /* stockage indisponible */ }
    f.submit();
  });

  /* ---------- démarrage ---------- */
  function loadAdmin() {
    const s = document.createElement('script');
    s.src = '/admin/app.js';
    s.defer = true;
    document.head.appendChild(s);
  }

  async function boot() {
    try {
      const r = await fetch('bank.json');
      if (!r.ok) throw new Error('banque ' + r.status);
      bank = C.indexBank(await r.json());
    } catch (e) {
      $app.innerHTML = '<p class="boot">Impossible de charger les questions. Vérifie ta connexion puis rouvre l\'app.</p>';
      return;
    }
    let fresh = null;
    if (!me) {
      try { fresh = await fetchMe(); } catch (e) {
        $app.innerHTML = '<p class="boot">Connecte-toi une première fois avec internet. Ensuite, Cap 35 marche aussi hors ligne.</p>';
        return;
      }
      if (!fresh) { goLogin(); return; }
      setMe(fresh);
    }
    useUser();
    if (st.cur && !st.cur.ids.every((id) => bank.byId[id])) st.cur = null;
    render();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(cacheImages, () => { off.state = 'none'; offPaint(); });
    else { off.state = 'none'; offPaint(); }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    addEventListener('online', () => schedule(0));
    addEventListener('offline', syncPaint);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(0); });
    try {
      const u = fresh || await fetchMe();
      if (!u) { lost(); return; }
      if (u.name !== me.name) { setMe(u); useUser(); ui = { view: 'home' }; render(); } else setMe(u);
      if (me.admin) loadAdmin();
      await restore();
      schedule(0);
    } catch (e) { /* hors ligne : on joue quand même, l'envoi attendra le réseau */ }
  }
  boot();

  self.cap35 = { get st() { return st; }, get ui() { return ui; }, get bank() { return bank; }, get me() { return me; }, get pending() { return queue.length; }, page: () => '/' + ui.view, flush: flush };
})();
