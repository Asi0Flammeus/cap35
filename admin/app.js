/* Cap 35 : extension administrateur. Le serveur ne sert ce fichier qu'aux comptes
   de ADMIN_USERS ; app.js le charge seulement quand /api/me dit admin. Ajoute dans
   l'onglet Infos le réglage « Mode annotation » et un lien vers les statistiques. */
(function () {
  'use strict';
  const app = self.cap35;
  if (!app || !app.me || !app.me.admin) return;
  const KEY = 'cap35.annot.' + app.me.name;
  let loaded = false;

  const isOn = () => { try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; } };

  function loadOverlay() {
    if (loaded) return;
    loaded = true;
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/admin/annot.css';
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = '/admin/annot.js';
    document.head.appendChild(js);
  }

  function el(tag, props, kids) {
    const n = Object.assign(document.createElement(tag), props || {});
    (kids || []).forEach((k) => n.append(k));
    return n;
  }

  function panel() {
    const box = document.querySelector('main.infos');
    if (!box || box.querySelector('[data-admin]')) return;
    const input = el('input', { type: 'checkbox', id: 'annot-mode', checked: isOn() });
    input.addEventListener('change', () => {
      try { localStorage.setItem(KEY, input.checked ? '1' : '0'); } catch (e) { /* stockage indisponible */ }
      if (input.checked) loadOverlay();
      else location.reload();
    });
    const sec = el('section', {}, [
      el('h2', { textContent: 'Administration' }),
      el('p', { textContent: 'Réglages visibles seulement pour les administrateurs.' }),
      el('label', { className: 'adm-toggle', htmlFor: 'annot-mode' }, [input, el('span', { textContent: 'Mode annotation' })]),
      el('p', { className: 'sub', textContent: 'Affiche le bouton « Annoter » en bas à gauche : touche un élément de l\'écran pour y laisser une remarque.' }),
      el('a', { className: 'btn', href: '/admin', textContent: 'Statistiques et remarques' })
    ]);
    sec.dataset.admin = '1';
    box.insertBefore(sec, box.children[1] || null);
  }

  addEventListener('cap35:render', (e) => { if (e.detail && e.detail.view === 'infos') panel(); });
  if (app.ui.view === 'infos') panel();
  if (isOn()) loadOverlay();
})();
