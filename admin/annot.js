/* Calque d'annotation de Cap 35, réservé aux administrateurs (servi par le serveur
   seulement aux comptes de ADMIN_USERS). Port du composant canonique Alysis
   alysis-hq skills/scaffold-astro-vitrine/scripts/scaffold-template/src/components/AnnotationOverlay.astro
   (commit 5b0dda7), changements : balisage injecté par mount(), point d'accès
   /api/admin/feedback, une « page » par écran de l'app (self.cap35.page()), repères
   relus à chaque changement d'écran (événement cap35:render). */
(function () {
'use strict';
function cap35Page() { return self.cap35 ? self.cap35.page() : location.pathname; }
function mount() {
  if (document.getElementById('proto-chrome')) return;
  const t = document.createElement('template');
  t.innerHTML = "<div id=\"proto-chrome\" data-api=\"/api/admin/feedback\">\n  <div id=\"proto-pins\"></div>\n\n  <div class=\"proto-toolbar\">\n    <button type=\"button\" id=\"proto-anno-toggle\" class=\"proto-btn proto-btn--main\" aria-pressed=\"false\">\n      <span class=\"proto-dot\" aria-hidden=\"true\"></span>\n      <span class=\"proto-toggle-label\">Annoter</span>\n    </button>\n    <button\n      type=\"button\"\n      id=\"proto-anno-list\"\n      class=\"proto-btn proto-btn--quiet\"\n      aria-haspopup=\"dialog\"\n      aria-controls=\"proto-anno-list-panel\"\n      hidden\n    >\n      Mes remarques <span id=\"proto-anno-count\" class=\"proto-count\">0</span>\n    </button>\n  </div>\n\n  <div id=\"proto-scrim\" hidden></div>\n\n  <div id=\"proto-anno-hint\" role=\"status\" hidden>\n    Touchez la partie du site que vous voulez commenter.\n  </div>\n\n  <div\n    id=\"proto-anno-dialog\"\n    class=\"proto-sheet\"\n    role=\"dialog\"\n    aria-modal=\"true\"\n    aria-labelledby=\"proto-dialog-title\"\n    hidden\n  >\n    <p id=\"proto-dialog-title\" class=\"proto-title\">Votre remarque</p>\n    <p class=\"proto-about\">\n      <span class=\"proto-about-label\">À propos de</span>\n      <span id=\"proto-dialog-about\" class=\"proto-about-text\"></span>\n    </p>\n\n    <div id=\"proto-dialog-read\" hidden>\n      <p id=\"proto-dialog-comment\" class=\"proto-comment\"></p>\n      <p id=\"proto-dialog-meta\" class=\"proto-meta\"></p>\n    </div>\n\n    <div id=\"proto-dialog-write\" hidden>\n      <label for=\"proto-anno-text\" class=\"proto-label\">Ce que vous aimeriez changer</label>\n      <textarea\n        id=\"proto-anno-text\"\n        rows=\"4\"\n        maxlength=\"4000\"\n        placeholder=\"Par exemple : agrandir ce titre, changer cette photo, corriger ce numéro.\"\n      ></textarea>\n    </div>\n\n    <p id=\"proto-dialog-confirm\" class=\"proto-confirm\" hidden>\n      Supprimer cette remarque ? Elle disparaîtra de votre liste.\n    </p>\n\n    <div class=\"proto-actions\" id=\"proto-dialog-actions\"></div>\n  </div>\n\n  <div\n    id=\"proto-anno-list-panel\"\n    class=\"proto-sheet\"\n    role=\"dialog\"\n    aria-modal=\"true\"\n    aria-labelledby=\"proto-list-title\"\n    hidden\n  >\n    <div class=\"proto-list-head\">\n      <p id=\"proto-list-title\" class=\"proto-title\">Mes remarques sur cette page</p>\n      <button type=\"button\" id=\"proto-anno-list-close\" class=\"proto-btn proto-btn--plain\">Fermer</button>\n    </div>\n    <ol id=\"proto-anno-list-items\"></ol>\n  </div>\n\n  <div id=\"proto-toast\" role=\"status\" aria-live=\"polite\" hidden></div>\n</div>";
  document.body.appendChild(t.content);
}
const VISITOR_KEY = "proto-anno-visitor";
const when = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
function visitorToken() {
  let token = localStorage.getItem(VISITOR_KEY);
  if (!token || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
    token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
    localStorage.setItem(VISITOR_KEY, token);
  }
  return token;
}
function clip(text, max) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max)
    return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}
function describe(el) {
  const media = el.closest("img, picture, video, svg, canvas, iframe");
  if (media) {
    const tag = media.nodeName.toLowerCase();
    if (tag === "video")
      return "cette vidéo";
    if (tag === "iframe")
      return "ce bloc intégré (carte, vidéo)";
    if (tag === "svg")
      return "ce pictogramme";
    const img = tag === "picture" ? media.querySelector("img") : media;
    const alt = img?.getAttribute("alt")?.trim();
    return alt ? `l'image « ${clip(alt, 70)} »` : "cette image";
  }
  const field = el.closest("input, textarea, select");
  if (field) {
    const label = field.id && document.querySelector(`label[for="${CSS.escape(field.id)}"]`)?.textContent || field.getAttribute("aria-label") || field.getAttribute("placeholder") || "";
    return label.trim() ? `le champ « ${clip(label, 60)} »` : "ce champ du formulaire";
  }
  const text = el.innerText ?? el.textContent ?? "";
  const action = el.closest('button, a, [role="button"]');
  if (action) {
    const label = clip(action.innerText || action.getAttribute("aria-label") || "", 60);
    const isLink = action.nodeName === "A" && !/btn|button|bouton|cta/i.test(action.className.toString());
    if (label)
      return isLink ? `le lien « ${label} »` : `le bouton « ${label} »`;
  }
  if (text.trim())
    return `« ${clip(text, 90)} »`;
  if (el.querySelector("img, picture, video") || getComputedStyle(el).backgroundImage !== "none")
    return "cette image";
  return "cette partie de la page";
}
function getSelector(el) {
  if (el.id)
    return `#${CSS.escape(el.id)}`;
  const path = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && cur !== document.body && path.length < 8) {
    let part = cur.nodeName.toLowerCase();
    const parent = cur.parentElement;
    if (parent) {
      const same = Array.from(parent.children).filter((c) => c.nodeName === cur.nodeName);
      if (same.length > 1)
        part += `:nth-of-type(${same.indexOf(cur) + 1})`;
    }
    path.unshift(part);
    if (parent?.id) {
      path.unshift(`#${CSS.escape(parent.id)}`);
      break;
    }
    cur = parent;
  }
  return path.join(" > ");
}
function bootProtoChrome() {
  const chrome = document.getElementById("proto-chrome");
  if (!chrome || chrome.dataset.mounted === "1")
    return;
  chrome.dataset.mounted = "1";
  const root = chrome;
  const API = root.dataset.api || "/api/prototype-feedback";
  let PAGE = cap35Page();
  const byId = (id) => document.getElementById(id);
  const pins = byId("proto-pins");
  const toggle = byId("proto-anno-toggle");
  const toggleLabel = root.querySelector(".proto-toggle-label");
  const hint = byId("proto-anno-hint");
  const dialog = byId("proto-anno-dialog");
  const about = byId("proto-dialog-about");
  const readBox = byId("proto-dialog-read");
  const readComment = byId("proto-dialog-comment");
  const readMeta = byId("proto-dialog-meta");
  const writeBox = byId("proto-dialog-write");
  const textarea = byId("proto-anno-text");
  const confirmText = byId("proto-dialog-confirm");
  const actions = byId("proto-dialog-actions");
  const listBtn = byId("proto-anno-list");
  const panel = byId("proto-anno-list-panel");
  const listItems = byId("proto-anno-list-items");
  const listClose = byId("proto-anno-list-close");
  const countEl = byId("proto-anno-count");
  const toast = byId("proto-toast");
  const scrim = byId("proto-scrim");
  let items = [];
  let mode = false;
  let lastHover = null;
  let frozen = null;
  let draft = null;
  let current = null;
  let returnFocus = null;
  let toastTimer = 0;
  let pinFrame = 0;
  const isInsideChrome = (t) => t instanceof Element && !!t.closest("#proto-chrome");
  function showToast(message, isError = false) {
    toast.textContent = message;
    toast.classList.toggle("is-error", isError);
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.hidden = true, isError ? 5000 : 2600);
  }
  async function call(body) {
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, visitor: visitorToken() })
    });
    if (!res.ok)
      throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  async function refresh() {
    try {
      const res = await fetch(`${API}?page=${encodeURIComponent(PAGE)}`, {
        headers: { "X-Annotation-Visitor": visitorToken() },
        cache: "no-store"
      });
      if (!res.ok)
        return;
      const data = await res.json();
      items = Array.isArray(data) ? data : [];
    } catch {
      return;
    }
    countEl.textContent = String(items.length);
    listBtn.hidden = items.length === 0;
    listBtn.setAttribute("aria-label", `Mes remarques : ${items.length} sur cette page`);
    renderPins();
    if (!panel.hidden)
      renderList();
  }
  function findTarget(a) {
    try {
      const el = document.querySelector(a.selector);
      return el && !isInsideChrome(el) ? el : null;
    } catch {
      return null;
    }
  }
  function renderPins() {
    pins.replaceChildren();
    items.forEach((a, i) => {
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "proto-pin";
      pin.dataset.id = a.id;
      pin.textContent = String(i + 1);
      pin.setAttribute("aria-label", `Ma remarque ${i + 1} : ${clip(a.comment, 60)}`);
      pin.addEventListener("click", () => openExisting(a, "read", pin));
      pins.append(pin);
    });
    placePins();
  }
  function placePins() {
    pinFrame = 0;
    for (const pin of Array.from(pins.children)) {
      const a = items.find((i) => i.id === pin.dataset.id);
      const box = a && findTarget(a)?.getBoundingClientRect();
      let x;
      let y;
      if (box && (box.width || box.height)) {
        x = box.right;
        y = box.top;
      } else if (a?.rect) {
        x = a.rect.x + a.rect.w - scrollX;
        y = a.rect.y - scrollY;
      } else {
        pin.hidden = true;
        continue;
      }
      pin.hidden = false;
      const left = Math.min(Math.max(4, x - 18), innerWidth - 30);
      pin.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(4, y - 10))}px)`;
    }
  }
  const schedulePins = () => {
    if (!pinFrame && pins.childElementCount)
      pinFrame = requestAnimationFrame(placePins);
  };
  function clearHover() {
    lastHover?.classList.remove("proto-anno-hover");
    lastHover = null;
  }
  function freeze(el) {
    frozen?.classList.remove("proto-anno-frozen");
    frozen = el;
    frozen?.classList.add("proto-anno-frozen");
  }
  function setMode(on) {
    mode = on;
    root.classList.toggle("is-active", on);
    document.body.classList.toggle("proto-anno-mode", on);
    toggle.setAttribute("aria-pressed", String(on));
    hint.hidden = !on;
    toggleLabel.textContent = on ? "Annuler" : "Annoter";
    if (!on)
      clearHover();
  }
  function button(label, variant, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `proto-btn ${variant}`;
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }
  function positionDialog(target) {
    dialog.style.left = "";
    dialog.style.top = "";
    if (innerWidth < 640) {
      const box = target?.getBoundingClientRect();
      const below = dialog.getBoundingClientRect().bottom + 16;
      if (box && (box.top < below || box.top > innerHeight - 80))
        scrollBy({ top: box.top - below, behavior: "instant" });
      return;
    }
    const margin = 12;
    const box = target?.getBoundingClientRect();
    const w = dialog.offsetWidth;
    const h = dialog.offsetHeight;
    if (!box) {
      dialog.style.left = `${(innerWidth - w) / 2}px`;
      dialog.style.top = `${Math.max(margin, (innerHeight - h) / 2)}px`;
      return;
    }
    let top = box.bottom + margin;
    if (top + h > innerHeight - margin)
      top = box.top - h - margin;
    if (top < margin)
      top = Math.max(margin, innerHeight - h - margin);
    const left = Math.min(Math.max(margin, box.left), innerWidth - w - margin);
    dialog.style.left = `${left}px`;
    dialog.style.top = `${top}px`;
  }
  function showDialog(state, subject, a) {
    about.textContent = subject;
    readBox.hidden = state !== "read" && state !== "confirm";
    writeBox.hidden = state !== "new" && state !== "edit";
    confirmText.hidden = state !== "confirm";
    if (a) {
      readComment.textContent = a.comment;
      readMeta.textContent = `Envoyée le ${when.format(new Date(a.ts))}${a.edited_at ? `, modifiée le ${when.format(new Date(a.edited_at))}` : ""}`;
    }
    const row = [];
    if (state === "new") {
      textarea.value = "";
      row.push(button("Annuler", "", closeDialog), button("Envoyer", "proto-btn--primary", send));
    } else if (state === "edit") {
      textarea.value = a.comment;
      row.push(button("Annuler", "", () => showDialog("read", subject, a)), button("Enregistrer", "proto-btn--primary", saveEdit));
    } else if (state === "read") {
      row.push(button("Supprimer", "proto-btn--danger", () => showDialog("confirm", subject, a)), button("Modifier", "", () => showDialog("edit", subject, a)), button("Fermer", "proto-btn--primary", closeDialog));
    } else {
      row.push(button("Annuler", "", () => showDialog("read", subject, a)), button("Supprimer", "proto-btn--danger-solid", remove));
    }
    actions.replaceChildren(...row);
    dialog.hidden = false;
    scrim.hidden = false;
    positionDialog(frozen);
    const focusTarget = state === "new" || state === "edit" ? textarea : row[row.length - 1];
    requestAnimationFrame(() => {
      focusTarget?.focus();
      if (focusTarget === textarea)
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  }
  function closeDialog() {
    dialog.hidden = true;
    scrim.hidden = panel.hidden;
    draft = null;
    current = null;
    freeze(null);
    returnFocus?.focus();
    returnFocus = null;
  }
  function openExisting(a, state, opener) {
    closePanel(false);
    setMode(false);
    current = a;
    draft = null;
    returnFocus = opener.isConnected ? opener : toggle;
    const el = findTarget(a);
    freeze(el);
    if (el) {
      const box = el.getBoundingClientRect();
      if (box.top < 0 || box.bottom > innerHeight)
        el.scrollIntoView({ block: "center", behavior: "instant" });
    }
    showDialog(state, a.hint || (a.elementText ? `« ${clip(a.elementText, 90)} »` : "cette partie de la page"), a);
  }
  async function withBusy(work, failure) {
    const buttons = Array.from(actions.querySelectorAll("button"));
    buttons.forEach((b) => b.disabled = true);
    try {
      await work();
    } catch (err) {
      console.error(err);
      showToast(failure, true);
      buttons.forEach((b) => b.disabled = false);
    }
  }
  function send() {
    if (!draft)
      return;
    const comment = textarea.value.trim();
    if (!comment) {
      textarea.focus();
      return;
    }
    withBusy(async () => {
      await call({ action: "create", ...draft, comment });
      closeDialog();
      showToast("Remarque envoyée, merci.");
      await refresh();
    }, "L'envoi n'a pas abouti. Votre texte est gardé, réessayez.");
  }
  function saveEdit() {
    if (!current)
      return;
    const comment = textarea.value.trim();
    if (!comment) {
      textarea.focus();
      return;
    }
    const id = current.id;
    withBusy(async () => {
      await call({ action: "edit", id, comment });
      closeDialog();
      showToast("Remarque modifiée.");
      await refresh();
    }, "La modification n'a pas abouti. Réessayez.");
  }
  function remove() {
    if (!current)
      return;
    const id = current.id;
    withBusy(async () => {
      await call({ action: "delete", id });
      closeDialog();
      showToast("Remarque supprimée.");
      await refresh();
    }, "La suppression n'a pas abouti. Réessayez.");
  }
  function renderList() {
    listItems.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("li");
      empty.className = "proto-empty";
      empty.textContent = "Vous n'avez pas encore laissé de remarque sur cette page. Appuyez sur « Annoter », puis touchez la partie du site à commenter.";
      listItems.append(empty);
      return;
    }
    items.forEach((a, i) => {
      const li = document.createElement("li");
      li.className = "proto-card";
      const num = document.createElement("span");
      num.className = "proto-num";
      num.textContent = String(i + 1);
      num.setAttribute("aria-hidden", "true");
      const subject = document.createElement("span");
      subject.className = "proto-about-text";
      subject.textContent = `À propos de ${a.hint || "cette partie de la page"}`;
      const text = document.createElement("p");
      text.className = "proto-comment";
      text.textContent = a.comment;
      const row = document.createElement("div");
      row.className = "proto-actions";
      const edit = button("Modifier", "", () => openExisting(a, "edit", listBtn));
      const del = button("Supprimer", "proto-btn--danger", () => openExisting(a, "confirm", listBtn));
      edit.setAttribute("aria-label", `Modifier la remarque ${i + 1}`);
      del.setAttribute("aria-label", `Supprimer la remarque ${i + 1}`);
      row.append(edit, del);
      li.append(num, subject, text, row);
      listItems.append(li);
    });
  }
  function openPanel() {
    setMode(false);
    renderList();
    panel.hidden = false;
    scrim.hidden = false;
    listBtn.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => listClose.focus());
  }
  function closePanel(restoreFocus = true) {
    if (panel.hidden)
      return;
    panel.hidden = true;
    scrim.hidden = dialog.hidden;
    listBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus)
      (listBtn.hidden ? toggle : listBtn).focus();
  }
  function onMove(e) {
    if (!mode)
      return;
    const target = e.target;
    if (!target || isInsideChrome(target))
      return clearHover();
    if (target !== lastHover) {
      clearHover();
      lastHover = target;
      target.classList.add("proto-anno-hover");
    }
  }
  function onClickCapture(e) {
    if (!mode)
      return;
    const target = e.target;
    if (!target || isInsideChrome(target))
      return;
    e.preventDefault();
    e.stopPropagation();
    clearHover();
    setMode(false);
    freeze(target);
    const rect = target.getBoundingClientRect();
    const subject = describe(target);
    draft = {
      page: PAGE,
      selector: getSelector(target),
      hint: subject,
      elementText: (target.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200),
      elementTag: target.nodeName.toLowerCase(),
      rect: {
        x: Math.round(rect.left + scrollX),
        y: Math.round(rect.top + scrollY),
        w: Math.round(rect.width),
        h: Math.round(rect.height)
      },
      viewport: {
        w: innerWidth,
        h: innerHeight,
        device: matchMedia("(max-width: 639px)").matches ? "mobile" : "desktop",
        pointer: matchMedia("(pointer: coarse)").matches ? "coarse" : "fine"
      },
      comment: ""
    };
    current = null;
    returnFocus = toggle;
    showDialog("new", subject, null);
  }
  function trapFocus(e, box) {
    const focusable = Array.from(box.querySelectorAll("button:not([disabled]), textarea:not([disabled])")).filter((el) => el.offsetParent !== null);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last)
      return;
    if (!box.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
  toggle.addEventListener("click", () => {
    if (!dialog.hidden)
      closeDialog();
    closePanel(false);
    setMode(!mode);
  });
  listBtn.addEventListener("click", () => panel.hidden ? openPanel() : closePanel());
  listClose.addEventListener("click", () => closePanel());
  scrim.addEventListener("click", () => {
    if (!dialog.hidden) {
      if (writeBox.hidden)
        closeDialog();
      else
        textarea.focus();
    } else
      closePanel();
  });
  document.addEventListener("mousemove", onMove);
  document.addEventListener("click", onClickCapture, true);
  document.addEventListener("keydown", (e) => {
    const open = !dialog.hidden ? dialog : !panel.hidden ? panel : null;
    if (e.key === "Tab" && open)
      trapFocus(e, open);
    if (e.key === "Escape") {
      if (!dialog.hidden)
        closeDialog();
      else if (!panel.hidden)
        closePanel();
      else if (mode)
        setMode(false);
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !dialog.hidden && !writeBox.hidden) {
      e.preventDefault();
      if (draft)
        send();
      else
        saveEdit();
    }
    if (e.altKey && e.code === "KeyY" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (dialog.hidden)
        setMode(!mode);
    }
  });
  addEventListener("scroll", schedulePins, { passive: true });
  addEventListener("resize", () => {
    schedulePins();
    if (!dialog.hidden)
      positionDialog(frozen);
  });
  setInterval(schedulePins, 1000);
  addEventListener("cap35:render", () => {
    PAGE = cap35Page();
    if (!dialog.hidden)
      closeDialog();
    closePanel(false);
    refresh();
  });
  refresh();
}
mount();
bootProtoChrome();

})();
