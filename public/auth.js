/* Cap 35 : pages Connexion et Créer un compte. Afficher le mot de passe, en générer un.
   Les formulaires restent de vrais formulaires (envoi classique) : c'est ce qui permet
   au téléphone et aux gestionnaires de mots de passe de proposer l'enregistrement. */
(function () {
  'use strict';
  /* Le compte affiché par l'app est relu après la connexion : on oublie l'ancien. */
  try { localStorage.removeItem('cap35.user'); } catch (e) { /* stockage indisponible */ }

  document.querySelectorAll('[data-eye]').forEach(function (b) {
    b.addEventListener('click', function () {
      const input = document.getElementById(b.dataset.eye);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.textContent = show ? 'Masquer' : 'Afficher';
      b.setAttribute('aria-pressed', String(show));
    });
  });

  /* Le gestionnaire de mots de passe ne reconnaît qu'un champ de type password à l'envoi. */
  document.querySelectorAll('form').forEach(function (f) {
    f.addEventListener('submit', function () {
      f.querySelectorAll('[autocomplete$="-password"]').forEach(function (i) { i.type = 'password'; });
    });
  });

  /* 4 groupes de 4 caractères sans ambiguïté (pas de 0/O, 1/l/I) : environ 93 bits. */
  function generate() {
    const A = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const out = [];
    while (out.length < 16) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      for (let i = 0; i < bytes.length && out.length < 16; i++) if (bytes[i] < 224) out.push(A[bytes[i] % 56]);
    }
    return [0, 4, 8, 12].map(function (i) { return out.slice(i, i + 4).join(''); }).join('-');
  }

  const gen = document.getElementById('gen');
  if (gen) {
    gen.addEventListener('click', function () {
      const input = document.getElementById('password');
      input.value = generate();
      input.type = 'text';
      const eye = document.querySelector('[data-eye="password"]');
      if (eye) { eye.textContent = 'Masquer'; eye.setAttribute('aria-pressed', 'true'); }
      document.getElementById('gen-note').hidden = false;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      input.select();
    });
  }
})();
