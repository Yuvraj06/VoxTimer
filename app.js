// Vox Timer: the Focus timer from Vox as its own website (timer.yuvrajbakshi.com).
// Same Supabase project, tables and login as Vox (vox.yuvrajbakshi.com). The login is shared through shared-auth.js.
// This file is the page shell: login, a few helpers, and the Focus screen from focus.js once signed in.

const SUPABASE_URL = "https://suzmgshfjscxzngcqjdh.supabase.co";
const SUPABASE_KEY = "sb_publishable_fyjXegNWaquUwHkbk_TvRw_f8mBKU3H";
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
// On your own computer Vox runs on port 8787 and the timer on 8788.
const VOX_URL = LOCAL_HOST ? `http://${location.hostname}:8787/` : "https://vox.yuvrajbakshi.com/";

const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { storage: SharedAuth.storage } });
const $app = document.getElementById("app");
const S = { user: null, mode: "signin" };
SharedAuth.watch(() => !!S.user);

// ---------- Icons ----------
const P = {
  left: '<path d="M15 6l-6 6 6 6"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
};
const I = (name, cls = "") => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${P[name] || ""}</svg>`;

// ---------- Helpers used by focus.js ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nowISO = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
let toastTimer;
function toast(text, { error = false } = {}) {
  const el = document.getElementById("toast");
  el.className = "toast glass show" + (error ? " err" : "");
  el.innerHTML = `<span>${esc(text)}</span>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
}

// ---------- Login ----------
function renderLogin() {
  document.documentElement.style.setProperty("--bg-blur", "6px");
  const signup = S.mode === "signup";
  $app.innerHTML = `<div class="login"><form class="glass modal" id="loginForm">
    <h1 class="brand">Vo<span>x</span> Timer</h1>
    <p class="sub">${signup ? "Create a Vox account. The same login works in the app and on vox.yuvrajbakshi.com." : "Sign in with your Vox account. Signing in here also signs you in to Vox."}</p>
    <div class="field"><label for="email">Email</label><input id="email" type="email" autocomplete="email" required></div>
    <div class="field"><label for="password">Password</label><input id="password" type="password" autocomplete="${signup ? "new-password" : "current-password"}" minlength="6" required></div>
    <button class="btn primary" style="width:100%" type="submit">${signup ? "Create account" : "Sign in"}</button>
    <div class="err" id="loginErr"></div>
    <div class="switch">${signup ? "Already have an account?" : "New here?"} <button type="button" id="switchMode">${signup ? "Sign in" : "Create one"}</button></div>
  </form></div>`;
  $app.querySelector("#switchMode").onclick = () => { S.mode = signup ? "signin" : "signup"; renderLogin(); };
  $app.querySelector("#loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const email = $app.querySelector("#email").value.trim(), password = $app.querySelector("#password").value;
    const err = $app.querySelector("#loginErr");
    err.textContent = "";
    const { data, error } = signup ? await db.auth.signUp({ email, password }) : await db.auth.signInWithPassword({ email, password });
    if (error) err.textContent = error.message;
    else if (signup && !data.session) err.textContent = "Check your email for a confirmation link, then sign in.";
  };
}

// ---------- Auth ----------
db.auth.onAuthStateChange((event, session) => {
  if (event === "TOKEN_REFRESHED") return;
  const user = session?.user || null;
  const was = S.user?.id;
  S.user = user;
  if (user) {
    if (was !== user.id) {
      document.documentElement.style.setProperty("--bg-blur", "7px");
      document.documentElement.style.setProperty("--bg-dim", 0.08);
      Focus.mount($app);
    }
  } else {
    Focus.reset();
    renderLogin();
  }
});
// Until Supabase says whether a saved login exists, show only the name, so a signed in visit never flashes the login form.
$app.innerHTML = `<div class="login"><h1 class="brand splash">Vo<span>x</span> Timer</h1></div>`;
