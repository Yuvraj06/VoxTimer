// One login for every Vox website: vox.yuvrajbakshi.com and timer.yuvrajbakshi.com.
// Browsers keep localStorage apart per subdomain, so the Supabase login is kept in cookies for the whole
// yuvrajbakshi.com domain instead. Sign in on one site and the other is signed in too; sign out signs out both.
// This exact file is in the Vox repository (Web/shared-auth.js) and the VoxTimer repository. Keep them the same.
const SharedAuth = (() => {
  const SHARED_DOMAIN = "yuvrajbakshi.com";
  const onShared = location.hostname === SHARED_DOMAIN || location.hostname.endsWith("." + SHARED_DOMAIN);
  // On your own computer (127.0.0.1) cookies are shared between ports, so two local sites share the login too.
  const domain = onShared ? `; Domain=.${SHARED_DOMAIN}` : "";
  const secure = location.protocol === "https:" ? "; Secure" : "";
  const YEAR = 60 * 60 * 24 * 365;
  // A cookie holds about 4 KB. The login is longer, so it is encoded once and split into parts of 3000
  // characters, never inside an escape such as %20.
  const PART = 3000;

  function read(name) {
    for (const pair of document.cookie.split("; ")) {
      const at = pair.indexOf("=");
      if (pair.slice(0, at) === name) return pair.slice(at + 1);
    }
    return null;
  }
  function write(name, encoded, maxAge) {
    document.cookie = `${name}=${encoded}; Path=/; Max-Age=${maxAge}; SameSite=Lax${domain}${secure}`;
  }

  function removeItem(key) {
    const count = Number(read(key + ".n")) || 0;
    for (let i = 0; i < count; i++) write(`${key}.${i}`, "", 0);
    write(key + ".n", "", 0);
  }
  function setItem(key, value) {
    removeItem(key);
    const encoded = encodeURIComponent(value);
    const parts = [];
    for (let i = 0; i < encoded.length;) {
      let end = Math.min(i + PART, encoded.length);
      const escape = encoded.lastIndexOf("%", end - 1);
      if (escape > end - 3 && end < encoded.length) end = escape;
      parts.push(encoded.slice(i, end));
      i = end;
    }
    parts.forEach((part, i) => write(`${key}.${i}`, part, YEAR));
    write(key + ".n", String(parts.length), YEAR);
  }
  function getItem(key) {
    const count = Number(read(key + ".n")) || 0;
    if (count) {
      let encoded = "";
      for (let i = 0; i < count; i++) {
        const part = read(`${key}.${i}`);
        if (part === null) return null;
        encoded += part;
      }
      try { return decodeURIComponent(encoded); } catch { return null; }
    }
    // Logins saved before this file existed are in localStorage: move them into the shared cookie once.
    let old = null;
    try { old = localStorage.getItem(key); } catch {}
    if (old !== null) {
      setItem(key, old);
      try { localStorage.removeItem(key); } catch {}
    }
    return old;
  }

  // Signed in or out on the other site? Supabase only notices changes made in the same site, so reload
  // when you come back to this tab and the shared login no longer matches what this page shows.
  const hasLogin = () => document.cookie.split("; ").some((pair) => /-auth-token\.n=\d/.test(pair));
  function watch(signedIn) {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && hasLogin() !== signedIn()) location.reload();
    });
  }

  return { storage: { getItem, setItem, removeItem }, watch };
})();
