/* Cap 35 : logique pure (tirages, notation). Chargée par le navigateur et par Node pour la preuve du tirage. */
(function (root) {
  'use strict';

  function shuffle(a, rnd) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* Index : questions par image, par thème, par id. */
  function indexBank(bank) {
    bank.byId = {}; bank.byImg = {}; bank.byTheme = {}; bank.themeOf = {};
    for (const t of bank.themes) { bank.byTheme[t.code] = []; bank.themeOf[t.code] = t; }
    for (const q of bank.questions) {
      bank.byId[q.id] = q;
      (bank.byImg[q.img] = bank.byImg[q.img] || []).push(q);
      bank.byTheme[q.th].push(q);
    }
    return bank;
  }

  const seenAt = (st, id) => (st.q[id] ? st.q[id].s : 0);

  /* Examen blanc : pour chaque thème, per_exam images dont c'est le thème principal,
     une question de ce thème par image. Une image ne sort donc qu'une fois par examen.
     Les images et questions vues le moins récemment passent d'abord. */
  function drawExam(bank, st, rnd) {
    rnd = rnd || Math.random;
    const flags = st.flags || {};
    const out = [];
    for (const t of bank.themes) {
      const cands = [];
      for (const img in bank.images) {
        if (bank.images[img] !== t.code) continue;
        const own = bank.byImg[img].filter((q) => q.th === t.code);
        if (!own.length) continue;
        const free = own.filter((q) => !flags[q.id]);
        let last = 0;
        for (const q of bank.byImg[img]) last = Math.max(last, seenAt(st, q.id));
        cands.push({ qs: free.length ? free : own, flagged: free.length ? 0 : 1, last: last });
      }
      shuffle(cands, rnd);
      cands.sort((a, b) => a.flagged - b.flagged || a.last - b.last);
      for (const c of cands.slice(0, t.per_exam)) {
        shuffle(c.qs, rnd);
        c.qs.sort((a, b) => seenAt(st, a.id) - seenAt(st, b.id));
        out.push(c.qs[0].id);
      }
    }
    return shuffle(out, rnd);
  }

  /* Entraînement par thème : jamais vues d'abord, puis ratées, puis les plus anciennes ;
     images différentes tant que c'est possible. */
  function drawTheme(bank, st, code, n, rnd) {
    rnd = rnd || Math.random;
    const flags = st.flags || {};
    const pool = shuffle(bank.byTheme[code].filter((q) => !flags[q.id]), rnd);
    const rank = (q) => { const e = st.q[q.id]; return !e ? 0 : e.l ? 2 : 1; };
    pool.sort((a, b) => rank(a) - rank(b) || seenAt(st, a.id) - seenAt(st, b.id));
    const out = [], imgs = {};
    for (const q of pool) { if (out.length < n && !imgs[q.img]) { imgs[q.img] = 1; out.push(q.id); } }
    for (const q of pool) { if (out.length < n && out.indexOf(q.id) < 0) out.push(q.id); }
    return out;
  }

  /* Juste seulement si les réponses cochées sont exactement les bonnes. */
  function grade(q, sel) {
    return sel.length === q.ok.length && q.ok.every((l) => sel.indexOf(l) >= 0);
  }

  const api = { shuffle: shuffle, indexBank: indexBank, drawExam: drawExam, drawTheme: drawTheme, grade: grade };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
