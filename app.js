"use strict";
if (window.top !== window.self) { document.body.textContent = ""; throw new Error("Affichage dans un cadre refusé."); }
const C = window.CONFIG, app = document.getElementById("app"), nav = document.getElementById("nav");
let session = null, me = null, tick = null, msgTimer = null;

// Aucun innerHTML : tout texte est inséré comme texte (protection contre l'injection de code)
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {}))
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (k === "class") e.className = v; else e[k] = v;
  e.append(...kids.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false));
  return e;
}
const card = (...k) => h("div", { class: "card" }, ...k);
const show = (...k) => { app.replaceChildren(...k.flat().filter(Boolean)); };
function say(t) { const m = document.getElementById("msg"); m.textContent = t; clearTimeout(msgTimer); msgTimer = setTimeout(() => m.textContent = "", 6000); }
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Porto-Novo" }).format(new Date());
const frDate = d => d.split("-").reverse().join("/");

// --- Connexion au serveur -------------------------------------------------
function keep(s) {
  session = s ? { access_token: s.access_token, refresh_token: s.refresh_token, expires: Date.now() + (Number(s.expires_in) || 3600) * 1000 } : null;
  if (session) sessionStorage.setItem("s", JSON.stringify(session)); else sessionStorage.removeItem("s");
}
async function call(path, { method = "GET", body, auth = true, prefer } = {}) {
  if (auth && session && Date.now() > session.expires - 60000) {
    try { keep(await call("/auth/v1/token?grant_type=refresh_token", { method: "POST", auth: false, body: { refresh_token: session.refresh_token } })); }
    catch (e) { if (e.status >= 400 && e.status < 500) keep(null); throw e; }
  }
  const headers = { apikey: C.SUPABASE_KEY, "Content-Type": "application/json" };
  if (auth && session) headers.Authorization = "Bearer " + session.access_token;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(C.SUPABASE_URL + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d = null;
  try { d = t ? JSON.parse(t) : null; } catch { /* réponse non JSON */ }
  if (!r.ok) { const e = new Error(d?.msg || d?.error_description || d?.message || "Erreur " + r.status); e.status = r.status; throw e; }
  return d;
}
const rpc = (f, body = {}) => call("/rest/v1/rpc/" + f, { method: "POST", body });
const get = q => call("/rest/v1/" + q);
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { say(e.message); } };
const btn = (label, fn, alt) => h("button", { type: "button", class: alt ? "alt" : "", onclick: async ev => { const b = ev.currentTarget; b.disabled = true; await guard(fn)(); b.disabled = false; } }, label);

function form(title, fields, label, onsubmit, ...extra) {
  const inputs = {};
  const rows = fields.map(([name, text, type, attrs]) => {
    inputs[name] = h("input", { id: name, type, required: true, ...attrs });
    return [h("label", { htmlFor: name }, text), inputs[name]];
  });
  const b = h("button", { type: "submit" }, label);
  return card(h("h2", {}, title), h("form", { onsubmit: async ev => {
    ev.preventDefault(); b.disabled = true;
    await guard(onsubmit)(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])));
    b.disabled = false;
  } }, rows, b), ...extra);
}
const emailF = ["email", "Adresse e-mail", "email", { autocomplete: "email" }];
const newPwF = ["password", "Mot de passe (12 caractères minimum)", "password", { minLength: 12, autocomplete: "new-password" }];
const back = () => location.origin + location.pathname;

function loginView() {
  nav.replaceChildren();
  show(form("Se connecter", [emailF, ["password", "Mot de passe", "password", { autocomplete: "current-password" }]], "Connexion",
      async v => { keep(await call("/auth/v1/token?grant_type=password", { method: "POST", auth: false, body: v })); await boot(); },
      btn("Créer un compte", signupView, true), btn("Mot de passe oublié", forgotView, true)));
}
function signupView() {
  show(form("Créer un compte arbitre", [["name", "Nom et prénom", "text", { maxLength: 80 }], emailF, newPwF], "Créer mon compte", async v => {
    await call("/auth/v1/signup?redirect_to=" + encodeURIComponent(back()), { method: "POST", auth: false, body: { email: v.email, password: v.password, data: { full_name: v.name } } });
    show(card(h("h2", {}, "Vérifiez votre boîte e-mail"), h("p", {}, "Cliquez sur le lien de confirmation reçu. L'administrateur validera ensuite votre compte."), btn("Retour à la connexion", loginView, true)));
  }, btn("Retour", loginView, true)));
}
function forgotView() {
  show(form("Mot de passe oublié", [emailF], "Recevoir le lien", async v => {
    await call("/auth/v1/recover?redirect_to=" + encodeURIComponent(back()), { method: "POST", auth: false, body: v });
    say("Si ce compte existe, un e-mail vient d'être envoyé.");
  }, btn("Retour", loginView, true)));
}
function resetView() {
  nav.replaceChildren();
  show(form("Nouveau mot de passe", [newPwF], "Enregistrer", async v => { await call("/auth/v1/user", { method: "PUT", body: v }); say("Mot de passe modifié."); await boot(); }));
}
async function logout() { try { await call("/auth/v1/logout", { method: "POST" }); } finally { keep(null); me = null; clearInterval(tick); loginView(); } }

function menu() {
  const go = v => () => { clearInterval(tick); return v(); };
  nav.replaceChildren(btn("Quiz du jour", go(homeView), true), btn("Cours", go(lessonView), true), btn("Mes résultats", go(resultsView), true),
    me.role === "admin" ? btn("Administration", go(adminView), true) : "", btn("Déconnexion", logout, true));
}

// --- Quiz -----------------------------------------------------------------
async function homeView() {
  show(card(h("h1", {}, "Quiz du " + frDate(today())), h("p", {}, "30 questions, 45 minutes, une seule participation. Le chronomètre démarre dès que vous commencez et continue même si vous fermez la page."), btn("Commencer ou reprendre", quizView)));
}
async function quizView() {
  const z = await rpc("start_quiz"), answers = { ...z.answers };
  const end = Date.now() + z.seconds_left * 1000, clock = h("div", { class: "timer" });
  let done = false, dirty = false, n = 0;
  const send = async () => {
    if (done) return; done = true; clearInterval(tick);
    try {
      const r = await rpc("submit_quiz", { p_day: z.day, p_answers: answers });
      show(card(h("h1", {}, `Votre score : ${r.score} / ${r.total}`), h("p", {}, "Le corrigé détaillé sera disponible demain dans « Mes résultats ».")));
    } catch (e) { done = false; say(e.message + " — réessayez avec le bouton Envoyer."); }
  };
  const blocks = z.questions.map((q, i) => card(h("h2", {}, `${i + 1}. ${q.prompt}`),
    q.choices.map((c, j) => h("label", { class: "choice" }, h("input", { type: "radio", name: "q" + q.id, checked: answers[q.id] === j,
      onchange: () => { answers[q.id] = j; dirty = true; } }), h("span", {}, c)))));
  show(clock, h("p", { class: "mut" }, "Thème : " + z.theme + ". Vos réponses sont enregistrées automatiquement."), blocks,
    btn("Envoyer mes réponses", async () => { if (confirm(`${Object.keys(answers).length} / ${z.questions.length} réponses. Envoyer définitivement ?`)) await send(); }));
  const step = () => {
    if (!clock.isConnected) { clearInterval(tick); return; }
    const s = Math.max(0, Math.round((end - Date.now()) / 1000));
    clock.textContent = `Temps restant ${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    if (s === 0) { clearInterval(tick); send(); return; }
    if (++n % 5 === 0 && dirty) { dirty = false; rpc("save_answers", { p_day: z.day, p_answers: answers }).catch(e => { dirty = true; say(e.message); }); }
  };
  clearInterval(tick); tick = setInterval(step, 1000); step();
}
async function resultsView() {
  const list = await rpc("my_results");
  show(h("h1", {}, "Mes résultats"), card(list.length ? list.map(r => h("div", { class: "row" },
    h("span", {}, `${frDate(r.day)} · ${r.theme} · ${r.finished ? r.score + " / " + r.total : "en cours"}`),
    r.correction ? btn("Corrigé", () => correctionView(r.day), true) : h("span", { class: "mut" }, "Corrigé demain"))) : h("p", {}, "Aucun quiz pour le moment.")));
}
async function correctionView(day) {
  const c = await rpc("correction", { p_day: day });
  show(h("h1", {}, `Corrigé du ${frDate(day)} · ${c.theme}`), c.questions.map((q, i) => {
    const mine = c.answers[q.id], good = mine === q.correct;
    return card(h("h2", {}, `${i + 1}. ${q.prompt}`),
      h("p", { class: good ? "ok" : "ko" }, (good ? "✓ " : "✗ ") + "Votre réponse : " + (q.choices[mine] ?? "aucune")),
      !good && h("p", {}, "Bonne réponse : " + q.choices[q.correct]), h("p", { class: "mut" }, q.explanation));
  }));
}

// --- Cours et discussion --------------------------------------------------
async function lessonView(num) {
  const [arts, lesson] = await Promise.all([get("articles?select=num,title&order=num"), get("lessons?day=eq." + today() + "&select=article_num")]);
  const daily = lesson[0]?.article_num;
  num = num || daily || arts[0]?.num;
  if (!num) return show(card(h("p", {}, "Aucun article chargé.")));
  const [[a], coms] = await Promise.all([get("articles?num=eq." + num), get(`comments?article_num=eq.${num}&order=created_at.desc&limit=100`)]);
  const sel = h("select", { "ariaLabel": "Choisir un article", onchange: guard(() => lessonView(Number(sel.value))) },
    arts.map(x => h("option", { value: x.num, selected: x.num === num }, `Art. ${x.num} — ${x.title}${x.num === daily ? " (cours du jour)" : ""}`)));
  const box = h("textarea", { rows: 3, maxLength: 2000, placeholder: "Votre question ou remarque sur cet article" });
  show(h("h1", {}, num === daily ? "Cours du jour" : "Cours"), sel,
    card(h("h2", {}, `Art. ${a.num} — ${a.title}`), h("div", { class: "text" }, a.body), h("p", { class: "mut" }, "Extrait du Règlement officiel 2026, traduction FFBB v1.1. La version anglaise de la FIBA fait foi.")),
    card(h("h2", {}, "Discussion"), box, btn("Publier", async () => {
      if (!box.value.trim()) return;
      await call("/rest/v1/comments", { method: "POST", body: { article_num: num, body: box.value.trim() }, prefer: "return=minimal" });
      await lessonView(num);
    }), btn("Actualiser", () => lessonView(num), true),
    coms.map(c => h("div", { class: "row" }, h("div", {}, h("strong", {}, c.author_name), h("span", { class: "mut" }, " · " + new Date(c.created_at).toLocaleString("fr-FR")), h("div", { class: "text" }, c.body)),
      (me.role === "admin" || c.user_id === me.id) && btn("Supprimer", async () => { if (confirm("Supprimer ce message ?")) { await call("/rest/v1/comments?id=eq." + c.id, { method: "DELETE" }); await lessonView(num); } }, true)))));
}

// --- Administration -------------------------------------------------------
async function adminView() {
  const [themes, members, arts] = await Promise.all([rpc("admin_themes"), rpc("admin_members"), get("articles?select=num,title&order=num")]);
  const date = h("input", { type: "date", value: today(), min: today() });
  const theme = h("select", {}, themes.map(t => h("option", { value: t.theme }, `${t.theme} (${t.fresh} jamais posées sur ${t.count})`)));
  const art = h("select", {}, arts.map(a => h("option", { value: a.num }, `Art. ${a.num} — ${a.title}`)));
  const results = h("div", {}), preview = h("div", {});
  const file = h("textarea", { rows: 5, placeholder: '[{"theme":"Remise en jeu","article":"17.1","prompt":"Question ?","choices":["A","B","C","D"],"correct":0,"explanation":"…"}]' });
  show(h("h1", {}, "Administration"),
    card(h("h2", {}, "Programmer la journée"), h("label", {}, "Date"), date, h("label", {}, "Thème du quiz"), theme,
      btn("Préparer le quiz", async () => {
        const day = date.value, th = theme.value, qs = await rpc("admin_propose", { p_day: day, p_theme: th });
        const used = qs.filter(q => q.last_used).length;
        preview.replaceChildren(h("h2", {}, `À confirmer : ${frDate(day)} · ${th}`),
          h("p", { class: used ? "ko" : "ok" }, used ? `Attention : ${used} question(s) sur 30 ont déjà été posées.` : "Les 30 questions n'ont jamais été posées."),
          ...qs.map((q, i) => h("div", { class: "row" }, h("div", {}, h("strong", {}, `${i + 1}. ${q.prompt}`),
            h("div", { class: "ok" }, "✓ " + q.choices[q.correct]),
            h("div", { class: "mut" }, "Autres choix : " + q.choices.filter((_, j) => j !== q.correct).join(" · ")),
            h("div", { class: "mut" }, q.explanation)))),
          btn("Confirmer et publier", async () => {
            await rpc("admin_confirm", { p_day: day, p_theme: th, p_ids: qs.map(q => q.id) });
            await adminView(); say("Quiz publié pour le " + frDate(day));
          }), btn("Annuler", () => preview.replaceChildren(), true));
      }), preview,
      h("label", {}, "Article du cours"), art,
      btn("Publier le cours", async () => { await call("/rest/v1/lessons?on_conflict=day", { method: "POST", body: { day: date.value, article_num: Number(art.value) }, prefer: "resolution=merge-duplicates,return=minimal" }); say("Cours programmé."); }),
      btn("Voir les scores de cette date", async () => { const r = await rpc("admin_results", { p_day: date.value }); results.replaceChildren(...(r.length ? r.map(x => h("div", { class: "row" }, h("span", {}, x.name), h("span", {}, x.score ?? "en cours"))) : [h("p", {}, "Aucune participation.")])); }, true), results),
    card(h("h2", {}, "Arbitres inscrits"), members.map(m => h("div", { class: "row" },
      h("span", {}, `${m.name} · ${m.email} · ${m.confirmed ? "e-mail confirmé" : "e-mail non confirmé"}${m.role === "admin" ? " · admin" : ""}`),
      m.role !== "admin" && btn(m.approved ? "Suspendre" : "Valider", async () => { await rpc("admin_set_approved", { p_user: m.id, p_approved: !m.approved }); await adminView(); }, m.approved)))),
    card(h("h2", {}, "Ajouter des questions"), h("p", { class: "mut" }, "Collez une liste au format JSON. « correct » est la position de la bonne réponse, à partir de 0."), file,
      btn("Importer", async () => {
        let rows; try { rows = JSON.parse(file.value); } catch { throw new Error("Format JSON invalide."); }
        await call("/rest/v1/questions", { method: "POST", body: rows, prefer: "return=minimal" }); say("Questions ajoutées."); await adminView();
      })));
}

// --- Démarrage ------------------------------------------------------------
async function boot() {
  const frag = new URLSearchParams(location.hash.slice(1));
  if (location.hash) history.replaceState(null, "", location.pathname); // retire les jetons de la barre d'adresse
  if (frag.get("error_description")) say(frag.get("error_description"));
  if (frag.get("access_token")) { keep(Object.fromEntries(frag)); if (frag.get("type") === "recovery") return resetView(); }
  if (!session) { try { session = JSON.parse(sessionStorage.getItem("s")); } catch { session = null; } }
  if (!session) return loginView();
  try {
    const u = await call("/auth/v1/user");
    me = (await get("profiles?id=eq." + encodeURIComponent(u.id)))[0];
  } catch (e) { keep(null); say(e.message); return loginView(); }
  if (!me?.approved) { nav.replaceChildren(btn("Déconnexion", logout, true)); return show(card(h("h2", {}, "Compte en attente"), h("p", {}, "Votre e-mail est confirmé. L'administrateur doit encore valider votre compte."), btn("Vérifier à nouveau", boot))); }
  menu(); await homeView();
}
guard(boot)();
