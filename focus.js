// Vox Timer: the Focus screen. A Pomodoro timer, a pile of ice marbles (one per session) and a few stats.
// The running timer lives in this browser (localStorage). Finished sessions go to Supabase (focus_sessions).
// Loaded after app.js and uses its helpers: db, S, I, esc, uuid, nowISO, toast, VOX_URL.

const Focus = (() => {
  const LENGTHS = [10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60];
  const SHORTEST_KEPT = 5;
  const SHORT_BREAKS = [1, 2, 3, 5, 10, 15];
  const LONG_BREAKS = [10, 15, 20, 25, 30, 45];
  const EVERY = [[2, "2 sessions"], [3, "3 sessions"], [4, "4 sessions"], [5, "5 sessions"], [6, "6 sessions"], [0, "Never"]];
  const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  // For testing on your own computer: http://127.0.0.1:8787/?fast#/focus makes every minute last one second.
  const MINUTE = LOCAL && /[?&]fast\b/.test(location.search) ? 1 : 60;
  // Also only on your own computer: a few sample marbles in the pile. Never saved, never counted in the stats.
  let testMarbles = LOCAL ? [[10, 10, 0], [25, 25, 0], [45, 45, 0], [60, 60, 0], [8, 8, 0], [35, 60, 10], [25, 95, 0], [40, 120, 15]].map(([minutes, flow, over], i) => ({
    id: "test-" + i, minutes, flow_minutes: flow, overtime_minutes: over, gave_up: i === 4, test: true,
    ended_at: new Date(Date.now() - (i + 1) * 60000).toISOString(),
  })) : [];
  const LOOKS = [["glow", "Glow"], ["ring", "Ring"], ["tide", "Tide"], ["mist", "Mist"]];
  const EXPAND = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  const PIP_ICON = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none"/></svg>';
  const PERIODS = [["day", "Today"], ["week", "Week"], ["month", "Month"]];
  const BASE_TITLE = document.title;
  const DAY = 86400000;

  // The timer's clock: the real time, unless the debug panel (only on your own computer) sped it up.
  const CLOCK_KEY = "vox.focus.debugClock";
  let clk = { speed: 1, v: 0, r: 0 };
  if (LOCAL) { try { clk = { ...clk, ...JSON.parse(localStorage.getItem(CLOCK_KEY) || "{}") }; } catch {} }
  const now = () => (clk.v ? clk.v + (Date.now() - clk.r) * clk.speed : Date.now());
  function setSpeed(speed) {
    clk = speed === 1 && !clk.v ? clk : { speed, v: now(), r: Date.now() };
    try { localStorage.setItem(CLOCK_KEY, JSON.stringify(clk)); } catch {}
  }

  let sessions = [];   // focus_sessions rows from the last 5 weeks, oldest first
  let loadError = "";
  let lastFetch = 0;
  let el = null;       // the screen, built once and kept, so the pile keeps its place between renders
  let pile = null;
  let shownSig = null;
  let shownPeriod = null;
  let statsSig = "";
  let audio = null;
  let full = null;     // the full screen timer, kept on <body>
  let wakeTimer = null;
  let pipWin = null;   // the floating timer window (Document Picture in Picture)
  let pipVideo = null; // or, where that is missing, a video of a drawn timer in picture in picture

  // ----- Saved state -----
  const stateKey = () => "vox.focus." + (S.user?.id || "anon");
  function readState() {
    let st;
    try { st = JSON.parse(localStorage.getItem(stateKey())) || { phase: "idle" }; } catch { st = { phase: "idle" }; }
    if (focusing(st) && st.banked === undefined) {
      const left = st.phase === "focus" ? Math.max(0, (st.endsAt - now()) / 1000) : st.left || 0;
      st = { phase: st.phase, id: st.id, started_at: st.started_at, minutes: st.minutes, banked: st.minutes * MINUTE - left, runFrom: st.phase === "focus" ? now() : null, flow: 0, goalHit: false };
    }
    return st;
  }
  function saveState(st) { try { localStorage.setItem(stateKey(), JSON.stringify(st)); } catch {} }
  function prefs() {
    const base = { minutes: 25, period: "week", sound: true, shortBreak: 5, longBreak: 15, every: 4, look: "glow", startMode: "stay", breakSound: "drum" };
    try { return { ...base, ...JSON.parse(localStorage.getItem("vox.focus.prefs") || "{}") }; } catch { return base; }
  }
  function setPref(name, value) {
    const p = prefs(); p[name] = value;
    try { localStorage.setItem("vox.focus.prefs", JSON.stringify(p)); } catch {}
  }

  // ----- Time -----
  // phase: idle, focus, paused, done (a session was finished, the break has not started) or break.
  // A focus session counts what has passed, not what is left, so it can run past its goal into overtime:
  //   minutes  the goal          banked   seconds focused before the current run
  //   runFrom  when the current run began (null while paused)
  //   flow     minutes focused before this session without a break, carried over by Skip break
  //   goalHit  the goal was reached and overtime began
  const MAX_OVERTIME = 120;  // minutes; a forgotten timer stops counting after this
  const FLOW_GAP = 10;       // minutes you may wait after Skip break and still keep the flow
  const focusing = (st) => st.phase === "focus" || st.phase === "paused";
  const elapsed = (st) => (st.banked || 0) + (st.runFrom ? (now() - st.runFrom) / 1000 : 0);
  function secondsLeft(st) {
    if (focusing(st)) return Math.ceil(st.minutes * MINUTE - elapsed(st));
    if (st.phase === "break") return Math.max(0, Math.ceil((st.endsAt - now()) / 1000));
    if (st.phase === "done") return (st.longBreak ? prefs().longBreak : prefs().shortBreak) * MINUTE;
    return prefs().minutes * MINUTE;
  }
  // Overtime shows as a minus sign and counts up from 00:00.
  const timeText = (st) => (secondsLeft(st) < 0 ? "\u2212" : "") + clock(Math.abs(secondsLeft(st)));
  const flowMinutes = (st) => Math.floor((st.flow || 0) + (focusing(st) ? elapsed(st) / MINUTE : 0));
  // Flow carried by Skip break, if the next session starts soon enough.
  const carriedFlow = (st) => (st.phase === "idle" && st.flow && now() - st.flowAt < FLOW_GAP * MINUTE * 1000 ? st.flow : 0);
  // How much of the goal (or of the break) has passed, 0 to 1.
  function progress(st) {
    if (focusing(st)) return Math.min(1, elapsed(st) / (st.minutes * MINUTE));
    if (st.phase === "break") return st.total ? Math.min(1, Math.max(0, 1 - secondsLeft(st) / st.total)) : 0;
    return st.phase === "done" ? 1 : 0;
  }
  function phaseLabel(st) {
    if (st.phase === "focus") return st.goalHit ? "Overtime" : "Focusing";
    return { idle: "", paused: "Paused", done: "Session done", break: st.longBreak ? "Long break" : "Short break" }[st.phase];
  }
  function clock(seconds) {
    return String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
  }
  function startOf(period) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    if (period === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    if (period === "month") d.setDate(1);
    return d.getTime();
  }
  const since = (t) => sessions.filter((s) => new Date(s.ended_at).getTime() >= t);
  const completed = (list) => list.filter((s) => !s.gave_up);
  const sumMinutes = (list) => list.reduce((a, s) => a + s.minutes, 0);
  function minutesText(m) {
    if (m < 60) return m + " min";
    const h = Math.floor(m / 60), r = m % 60;
    return r ? `${h} h ${r} min` : `${h} h`;
  }

  // ----- Sessions in Supabase -----
  const tableMissing = (error) => error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message || "");
  const MISSING = "Sessions can't be saved yet. Run Supabase/migrations/003_focus_sessions.sql once in the Supabase SQL Editor.";
  const NO_FLOW = "Overtime and flow aren't saved yet. Run Supabase/migrations/004_focus_flow.sql once in the Supabase SQL Editor.";
  const columnMissing = (error) => error.code === "42703" || error.code === "PGRST204" || /column/i.test(error.message || "");
  const BASE_COLUMNS = "id,started_at,ended_at,minutes,planned_minutes,gave_up";
  let flowColumns = true;

  async function fetchSessions(force = false) {
    if (!S.user || (!force && Date.now() - lastFetch < 20000)) return;
    lastFetch = Date.now();
    const query = (columns) => db.from("focus_sessions")
      .select(columns)
      .eq("deleted", false)
      .gte("ended_at", new Date(Date.now() - 35 * DAY).toISOString())
      .order("ended_at", { ascending: true })
      .limit(2000);
    let { data, error } = await query(BASE_COLUMNS + ",overtime_minutes,flow_minutes");
    if (error && !tableMissing(error) && columnMissing(error)) {
      flowColumns = false;
      ({ data, error } = await query(BASE_COLUMNS));
    }
    if (error) { loadError = tableMissing(error) ? MISSING : error.message; refresh(); return; }
    loadError = flowColumns ? "" : NO_FLOW;
    const ids = new Set(data.map((s) => s.id));
    sessions = [...data, ...sessions.filter((s) => s.unsaved && !ids.has(s.id))];
    sessions.sort((a, b) => new Date(a.ended_at) - new Date(b.ended_at));
    refresh();
  }

  async function record(st, minutes, gaveUp, overtime = 0, flow = minutes) {
    if (sessions.some((s) => s.id === st.id)) return;
    const row = { id: st.id, started_at: st.started_at, ended_at: nowISO(), minutes, planned_minutes: st.minutes, gave_up: gaveUp };
    const full = { ...row, overtime_minutes: overtime, flow_minutes: flow };
    sessions.push({ ...full, unsaved: true });
    const save = (r) => db.from("focus_sessions").upsert(r, { onConflict: "id", ignoreDuplicates: true });
    let { error } = await save(flowColumns ? full : row);
    if (error && flowColumns && !tableMissing(error) && columnMissing(error)) {
      flowColumns = false;
      loadError = NO_FLOW;
      ({ error } = await save(row));
    }
    if (error) {
      loadError = tableMissing(error) ? MISSING : error.message;
      toast(loadError, { error: true });
    } else {
      const saved = sessions.find((s) => s.id === row.id);
      if (saved) delete saved.unsaved;
    }
    refresh();
  }

  // ----- Timer actions -----
  function unlockSound() {
    try { audio = audio || new AudioContext(); audio.resume(); } catch {}
  }
  function chime() {
    if (!audio) return;
    try {
      const t = audio.currentTime;
      [659.25, 880, 1174.66].forEach((freq, i) => {
        const osc = audio.createOscillator(), gain = audio.createGain();
        const at = t + i * 0.16;
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.22, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.1);
        osc.connect(gain).connect(audio.destination);
        osc.start(at);
        osc.stop(at + 1.2);
      });
    } catch {}
  }

  // A steel tongue drum, made from sine waves: a soft strike, a long ring and a little echo.
  // D major pentatonic, so any notes sound good together.
  const NOTE = { D4: 293.66, E4: 329.63, Fs4: 369.99, A4: 440, B4: 493.88, D5: 587.33, E5: 659.25 };
  function drum(notes, gap) {
    if (!audio) return;
    try {
      const t0 = audio.currentTime + 0.03;
      const out = audio.createGain();
      out.gain.value = 0.8;
      const echo = audio.createDelay();
      echo.delayTime.value = 0.24;
      const feedback = audio.createGain();
      feedback.gain.value = 0.3;
      const soften = audio.createBiquadFilter();
      soften.type = "lowpass";
      soften.frequency.value = 1800;
      const wet = audio.createGain();
      wet.gain.value = 0.35;
      out.connect(audio.destination);
      out.connect(echo);
      echo.connect(soften).connect(feedback).connect(echo);
      soften.connect(wet).connect(audio.destination);
      notes.forEach((name, i) => {
        const f = NOTE[name], at = t0 + i * gap;
        // [frequency multiple, loudness, how long it rings in seconds]
        [[1, 0.32, 3.2], [1.003, 0.12, 2.6], [2.01, 0.07, 1.0], [3.02, 0.025, 0.4], [0.5, 0.05, 0.12]].forEach(([mult, level, ring]) => {
          const osc = audio.createOscillator(), gain = audio.createGain();
          osc.type = "sine";
          osc.frequency.value = f * mult;
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(level, at + 0.008);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + ring);
          osc.connect(gain).connect(out);
          osc.start(at);
          osc.stop(at + ring + 0.05);
        });
      });
    } catch {}
  }
  // "session": a session ended and the break begins. "break": the break is over.
  function playEnd(kind, force = false) {
    if ((!prefs().sound && !force) || !audio) return;
    if (prefs().breakSound === "chime") return chime();
    if (kind === "session") drum(["D4", "Fs4", "A4", "D5"], 0.3);
    else drum(["A4", "B4", "D5", "E5"], 0.22);
  }

  // The goal was reached: play the sound once and keep counting into overtime.
  function reachGoal(st) {
    st = { ...st, goalHit: true };
    saveState(st);
    playEnd("session");
    return st;
  }

  // Save the session with everything focused, overtime included, and offer a break.
  function finishSession(st, capped = false) {
    const goal = st.minutes * MINUTE;
    const minutes = Math.max(1, Math.round(Math.min(elapsed(st), goal + MAX_OVERTIME * MINUTE) / MINUTE));
    const overtime = Math.max(0, minutes - st.minutes);
    const flow = (st.flow || 0) + minutes;
    record(st, minutes, false, overtime, flow);
    const today = completed(since(startOf("day"))).length;
    const every = prefs().every;
    const next = { phase: "done", longBreak: every > 0 && today > 0 && today % every === 0, flow, flowAt: now() };
    saveState(next);
    if (capped) toast(`Overtime stopped after ${MAX_OVERTIME} minutes and the session was saved.`);
    return next;
  }

  function startSession(st) {
    const minutes = prefs().minutes;
    if (prefs().startMode === "full") enterFull();
    if (prefs().startMode === "pip") openPip();
    return { phase: "focus", id: uuid(), started_at: nowISO(), minutes, banked: 0, runFrom: now(), flow: carriedFlow(st), goalHit: false };
  }
  const pause = (st) => ({ ...st, phase: "paused", banked: elapsed(st), runFrom: null });
  const resume = (st) => ({ ...st, phase: "focus", runFrom: now() });

  // Before the goal: Pause / Resume and Give up. In overtime: Finish, and Pause / Resume.
  function primary() {
    unlockSound();
    let st = readState();
    if (st.phase === "idle") st = startSession(st);
    else if (focusing(st) && st.goalHit) st = finishSession(st);
    else if (st.phase === "focus") st = pause(st);
    else if (st.phase === "paused") st = resume(st);
    else if (st.phase === "done") st = { phase: "break", longBreak: st.longBreak, total: secondsLeft(st), endsAt: now() + secondsLeft(st) * 1000 };
    saveState(st);
    refresh();
  }

  function secondary() {
    let st = readState();
    if (focusing(st) && st.goalHit) {
      st = st.phase === "focus" ? pause(st) : resume(st);
    } else if (focusing(st)) {
      const spent = Math.floor(elapsed(st) / MINUTE);
      if (spent >= SHORTEST_KEPT) {
        record(st, spent, true, 0, spent);
        toast(`Gave up after ${spent} min. It's in the pile as a frosted marble.`);
      } else {
        toast(`Stopped before ${SHORTEST_KEPT} min, so nothing was saved.`);
      }
      st = { phase: "idle" };
    } else if (st.phase === "done") {
      st = { phase: "idle", flow: st.flow, flowAt: now() };
    } else {
      st = { phase: "idle" };
    }
    saveState(st);
    refresh();
  }

  // The space bar only starts, pauses and resumes, so it never finishes a session by accident.
  function spaceAction() {
    unlockSound();
    let st = readState();
    if (st.phase === "idle") st = startSession(st);
    else if (st.phase === "focus") st = pause(st);
    else if (st.phase === "paused") st = resume(st);
    else return;
    saveState(st);
    refresh();
  }

  // ----- Ice marbles -----
  // The tier comes from flow: minutes focused without a break, overtime and skipped breaks included.
  function kindFor(s) {
    if (s.gave_up) return "fail";
    const flow = Math.max(s.flow_minutes || 0, s.minutes);
    if (flow >= 90) return "aurora";
    if (flow >= 60) return "deep";
    if (flow >= 40) return "long";
    if (flow >= 20) return "classic";
    return "short";
  }
  // Gold sparkles for a session that ran 5 minutes or more past its goal.
  const sparkles = (s) => !s.gave_up && (s.overtime_minutes || 0) >= 5;
  // The size comes from the session: 36 px for 5 minutes, 100 px for 60, up to 116 px for 2 hours.
  const sizeFor = (m) => (m <= 60 ? 36 + ((Math.max(5, m) - 5) * 64) / 55 : 100 + ((Math.min(120, m) - 60) * 16) / 60);

  const SYMBOLS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
<defs>
<radialGradient id="mb-g" cx="0.38" cy="0.32" r="0.75"><stop offset="0" stop-color="#f2fbff"/><stop offset="0.35" stop-color="#a9e4ff"/><stop offset="0.8" stop-color="#3d8fbf"/><stop offset="1" stop-color="#1d4f72"/></radialGradient>
<radialGradient id="mb-glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0.6" stop-color="#8CD9FF" stop-opacity="0.5"/><stop offset="1" stop-color="#8CD9FF" stop-opacity="0"/></radialGradient>
<radialGradient id="mb-f" cx="0.4" cy="0.35" r="0.75"><stop offset="0" stop-color="#c9d3db"/><stop offset="0.7" stop-color="#7d8a96"/><stop offset="1" stop-color="#4a5561"/></radialGradient>
</defs>
<symbol id="mb-short" viewBox="0 0 100 100">
<circle cx="50" cy="54" r="37" fill="url(#mb-g)"/>
<ellipse cx="37" cy="38" rx="10" ry="6" fill="#fff" opacity="0.75" transform="rotate(-30 37 38)"/>
<circle cx="41" cy="58" r="3.4" fill="#10324a"/><circle cx="59" cy="58" r="3.4" fill="#10324a"/><circle cx="42.2" cy="56.8" r="1.1" fill="#fff"/><circle cx="60.2" cy="56.8" r="1.1" fill="#fff"/>
<path d="M45 64Q50 69 55 64" stroke="#10324a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
</symbol>
<symbol id="mb-classic" viewBox="0 0 100 100">
<circle cx="50" cy="54" r="37" fill="url(#mb-g)"/>
<path d="M30 79C40 71 58 87 70 75" stroke="#fff" stroke-width="3.5" fill="none" opacity="0.5" stroke-linecap="round"/>
<ellipse cx="37" cy="38" rx="10" ry="6" fill="#fff" opacity="0.75" transform="rotate(-30 37 38)"/>
<circle cx="41" cy="58" r="3.4" fill="#10324a"/><circle cx="59" cy="58" r="3.4" fill="#10324a"/><circle cx="42.2" cy="56.8" r="1.1" fill="#fff"/><circle cx="60.2" cy="56.8" r="1.1" fill="#fff"/>
<path d="M45 64Q50 69 55 64" stroke="#10324a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
<ellipse cx="33" cy="63" rx="4.5" ry="2.6" fill="#FF8FA3" opacity="0.6"/><ellipse cx="67" cy="63" rx="4.5" ry="2.6" fill="#FF8FA3" opacity="0.6"/>
</symbol>
<symbol id="mb-long" viewBox="0 0 100 100">
<circle cx="50" cy="54" r="37" fill="url(#mb-g)"/>
<path d="M30 79C40 71 58 87 70 75" stroke="#fff" stroke-width="3.5" fill="none" opacity="0.5" stroke-linecap="round"/>
<ellipse cx="37" cy="38" rx="10" ry="6" fill="#fff" opacity="0.75" transform="rotate(-30 37 38)"/>
<path d="M70 28L72 33L77 35L72 37L70 42L68 37L63 35L68 33Z" fill="#fff"/>
<path d="M37 59Q41 54 45 59M55 59Q59 54 63 59" stroke="#10324a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
<path d="M45 64Q50 69 55 64" stroke="#10324a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
<ellipse cx="33" cy="63" rx="4.5" ry="2.6" fill="#FF8FA3" opacity="0.6"/><ellipse cx="67" cy="63" rx="4.5" ry="2.6" fill="#FF8FA3" opacity="0.6"/>
</symbol>
<symbol id="mb-deep" viewBox="0 0 100 100">
<circle cx="50" cy="52" r="48" fill="url(#mb-glow)"/>
<circle cx="50" cy="54" r="37" fill="url(#mb-g)"/>
<circle cx="50" cy="58" r="18" fill="#fff" opacity="0.25"/>
<path d="M30 79C40 71 58 87 70 75" stroke="#fff" stroke-width="3.5" fill="none" opacity="0.55" stroke-linecap="round"/>
<ellipse cx="37" cy="38" rx="10" ry="6" fill="#fff" opacity="0.8" transform="rotate(-30 37 38)"/>
<path d="M70 26L72.5 32L79 34.5L72.5 37L70 43L67.5 37L61 34.5L67.5 32Z" fill="#fff"/>
<circle cx="41" cy="57" r="4.4" fill="#10324a"/><circle cx="59" cy="57" r="4.4" fill="#10324a"/><circle cx="42.6" cy="55.4" r="1.6" fill="#fff"/><circle cx="60.6" cy="55.4" r="1.6" fill="#fff"/><circle cx="40" cy="58.6" r="0.8" fill="#fff"/><circle cx="58" cy="58.6" r="0.8" fill="#fff"/>
<path d="M44 63Q50 72 56 63Z" fill="#10324a"/>
<ellipse cx="33" cy="63" rx="4.5" ry="2.6" fill="#FF8FA3" opacity="0.65"/><ellipse cx="67" cy="63" rx="4.5" ry="2.6" fill="#FF8FA3" opacity="0.65"/>
</symbol>
<symbol id="mb-fail" viewBox="0 0 100 100">
<circle cx="50" cy="54" r="37" fill="url(#mb-f)"/>
<path d="M68 22L72 36L64 44L70 52" stroke="#fff" stroke-width="2.5" fill="none" opacity="0.6" stroke-linejoin="round" stroke-linecap="round"/>
<circle cx="30" cy="44" r="3" fill="#fff" opacity="0.35"/><circle cx="70" cy="74" r="3.5" fill="#fff" opacity="0.3"/><circle cx="38" cy="80" r="2.5" fill="#fff" opacity="0.3"/>
<path d="M37 58Q41 61 45 58M55 58Q59 61 63 58" stroke="#2b3038" stroke-width="2.4" fill="none" stroke-linecap="round"/>
<path d="M46 68Q50 65 54 68" stroke="#2b3038" stroke-width="2.4" fill="none" stroke-linecap="round"/>
<path d="M64 61Q66.5 65.5 64 67.5Q61.5 65.5 64 61Z" fill="#3d8fbf"/>
</symbol>
<radialGradient id="mb-au" cx="0.38" cy="0.32" r="0.8"><stop offset="0" stop-color="#fff8e6"/><stop offset="0.3" stop-color="#ffd38a"/><stop offset="0.6" stop-color="#b9a6ff"/><stop offset="0.85" stop-color="#5aa9e6"/><stop offset="1" stop-color="#24477a"/></radialGradient>
<radialGradient id="mb-auglow" cx="0.5" cy="0.5" r="0.5"><stop offset="0.55" stop-color="#FFD38A" stop-opacity="0.55"/><stop offset="0.8" stop-color="#8CD9FF" stop-opacity="0.25"/><stop offset="1" stop-color="#8CD9FF" stop-opacity="0"/></radialGradient>
<symbol id="mb-aurora" viewBox="0 0 100 100">
<circle cx="50" cy="52" r="49" fill="url(#mb-auglow)"/>
<circle cx="50" cy="54" r="37" fill="url(#mb-au)"/>
<path d="M22 66C36 52 52 80 78 58" stroke="#fff" stroke-width="3.5" fill="none" opacity="0.55" stroke-linecap="round"/>
<path d="M28 80C42 72 58 88 72 78" stroke="#ffe9b8" stroke-width="3" fill="none" opacity="0.6" stroke-linecap="round"/>
<ellipse cx="37" cy="38" rx="10" ry="6" fill="#fff" opacity="0.85" transform="rotate(-30 37 38)"/>
<path d="M50 6L52.5 13L59.5 15.5L52.5 18L50 25L47.5 18L40.5 15.5L47.5 13Z" fill="#FFD38A"/>
<path d="M72 24L74 29L79 31L74 33L72 38L70 33L65 31L70 29Z" fill="#fff"/>
<path d="M26 26L27.5 30L31.5 31.5L27.5 33L26 37L24.5 33L20.5 31.5L24.5 30Z" fill="#fff"/>
<circle cx="41" cy="57" r="4.6" fill="#2a1f4a"/><circle cx="59" cy="57" r="4.6" fill="#2a1f4a"/><circle cx="42.7" cy="55.3" r="1.7" fill="#fff"/><circle cx="60.7" cy="55.3" r="1.7" fill="#fff"/><circle cx="40" cy="58.7" r="0.9" fill="#fff"/><circle cx="58" cy="58.7" r="0.9" fill="#fff"/>
<path d="M43 63Q50 74 57 63Z" fill="#2a1f4a"/>
<ellipse cx="33" cy="63" rx="4.8" ry="2.8" fill="#FF8FA3" opacity="0.7"/><ellipse cx="67" cy="63" rx="4.8" ry="2.8" fill="#FF8FA3" opacity="0.7"/>
</symbol>
<symbol id="mb-ot" viewBox="0 0 100 100">
<path d="M84 20L86 26L92 28L86 30L84 36L82 30L76 28L82 26Z" fill="#FFD38A"/>
<path d="M14 44L15.5 48L19.5 49.5L15.5 51L14 55L12.5 51L8.5 49.5L12.5 48Z" fill="#FFD38A"/>
<path d="M90 56L91.2 59L94 60.2L91.2 61.4L90 64.4L88.8 61.4L86 60.2L88.8 59Z" fill="#FFE9B8"/>
<circle cx="20" cy="22" r="1.8" fill="#FFE9B8"/>
</symbol>
</svg>`;

  // The pile: each marble is an SVG moved by a Matter.js circle. The world's origin is the panel's top left.
  function makePile(host) {
    const M = window.Matter;
    if (!M) return { show() {}, resize() {} };
    const engine = M.Engine.create({ enableSleeping: true });
    engine.gravity.scale = 0.0006;
    const STEP = 1000 / 60;
    const wall = { isStatic: true };
    const floor = M.Bodies.rectangle(0, 0, 20000, 200, wall);
    const left = M.Bodies.rectangle(0, 0, 200, 8000, wall);
    const right = M.Bodies.rectangle(0, 0, 200, 8000, wall);
    M.Composite.add(engine.world, [floor, left, right]);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    const items = new Map(); // session id -> { body, node, size }
    let W = 0, H = 0, scale = 1, running = false, held = null;

    function resize() {
      if (!host.clientWidth) return;
      W = host.clientWidth; H = host.clientHeight;
      M.Body.setPosition(floor, { x: W / 2, y: H + 100 });
      M.Body.setPosition(left, { x: -100, y: H - 4000 });
      M.Body.setPosition(right, { x: W + 100, y: H - 4000 });
      for (const it of items.values()) {
        const r = it.size / 2;
        const x = Math.min(Math.max(it.body.position.x, r), W - r);
        if (x !== it.body.position.x) M.Body.setPosition(it.body, { x, y: it.body.position.y });
        M.Sleeping.set(it.body, false);
      }
      play();
    }

    // Shrink every marble once they would fill more than 75% of the bottom 42% of the panel.
    function scaleFor(list) {
      const room = W * H * 0.42 * 0.75;
      let area = 0;
      for (const s of list) area += sizeFor(s.minutes) ** 2;
      let fit = 1;
      while (area * fit * fit > room && fit > 0.2) fit *= 0.9;
      return fit;
    }

    function add(s, row) {
      const size = sizeFor(s.minutes) * scale;
      const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      node.setAttribute("viewBox", "0 0 100 100");
      node.setAttribute("class", "marble");
      node.setAttribute("aria-hidden", "true");
      node.style.width = node.style.height = size + "px";
      node.innerHTML = `<use href="#mb-${kindFor(s)}" width="100" height="100"/>${sparkles(s) ? '<use href="#mb-ot" width="100" height="100"/>' : ""}`;
      host.appendChild(node);
      const x = size / 2 + Math.random() * Math.max(1, W - size);
      const y = -size - row * 80;
      const body = M.Bodies.circle(x, y, size * 0.37, { restitution: 0.35, friction: 0.2, frictionAir: 0.01, angle: (Math.random() - 0.5) * 0.8 });
      M.Composite.add(engine.world, body);
      items.set(s.id, { body, node, size });
    }

    function remove(id) {
      const it = items.get(id);
      if (!it) return;
      if (held && held.bodyB === it.body) release();
      M.Composite.remove(engine.world, it.body);
      it.node.remove();
      items.delete(id);
    }

    function draw() {
      for (const it of items.values()) {
        const p = it.body.position;
        it.node.style.transform = `translate(${p.x - it.size / 2}px, ${p.y - it.size * 0.54}px) rotate(${it.body.angle}rad)`;
      }
    }
    function moving() {
      if (held) return true;
      for (const it of items.values()) if (!it.body.isSleeping) return true;
      return false;
    }
    function play() {
      if (reduce.matches) {
        for (let i = 0; i < 1500 && moving(); i++) M.Engine.update(engine, STEP);
        draw();
        return;
      }
      if (running) return;
      running = true;
      let last = performance.now(), owed = 0;
      requestAnimationFrame(function frame(now) {
        owed += Math.min(now - last, 100);
        last = now;
        for (; owed >= STEP; owed -= STEP) M.Engine.update(engine, STEP);
        draw();
        if (moving() && host.isConnected) requestAnimationFrame(frame);
        else running = false;
      });
    }

    function show(list, rebuild) {
      resize();
      const fit = scaleFor(list);
      if (rebuild || fit !== scale || !items.size) {
        for (const id of [...items.keys()]) remove(id);
        scale = fit;
        list.forEach((s, i) => add(s, Math.floor(i / 6)));
      } else {
        const ids = new Set(list.map((s) => s.id));
        for (const id of [...items.keys()]) if (!ids.has(id)) remove(id);
        for (const s of list) if (!items.has(s.id)) add(s, 0);
      }
      play();
    }

    // Pick up a marble and throw it: a soft spring ties it to the pointer.
    function point(e) {
      const box = host.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    }
    function release() {
      if (!held) return;
      M.Composite.remove(engine.world, held);
      held = null;
    }
    host.addEventListener("pointerdown", (e) => {
      const node = e.target.closest(".marble");
      if (!node) return;
      const it = [...items.values()].find((x) => x.node === node);
      if (!it) return;
      const at = point(e);
      held = M.Constraint.create({
        pointA: at, bodyB: it.body,
        pointB: { x: at.x - it.body.position.x, y: at.y - it.body.position.y },
        length: 0, stiffness: 0.1, damping: 0.1,
      });
      M.Composite.add(engine.world, held);
      M.Sleeping.set(it.body, false);
      node.setPointerCapture(e.pointerId);
      e.preventDefault();
      play();
    });
    host.addEventListener("pointermove", (e) => { if (held) held.pointA = point(e); });
    host.addEventListener("pointerup", release);
    host.addEventListener("pointercancel", release);
    addEventListener("resize", resize);

    return { show, resize };
  }

  // ----- Timer faces: the full screen timer (and picture in picture) in one of four looks -----
  const WAVE = '<path d="M0 30Q150 0 300 30T600 30T900 30T1200 30T1500 30T1800 30T2100 30T2400 30V60H0Z"/>';
  function faceHTML() {
    return `<div class="fface-bg" aria-hidden="true">
        <i class="blob a"></i><i class="blob b"></i><i class="mist"></i>
        <svg class="ring" viewBox="0 0 200 200"><defs><linearGradient id="fr-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8CD9FF"/><stop offset="1" stop-color="#F7AD52"/></linearGradient></defs><circle class="track" cx="100" cy="100" r="92"/><circle class="arc" cx="100" cy="100" r="92" pathLength="100"/></svg>
        <div class="tide"><svg class="s1" viewBox="0 0 2400 60" preserveAspectRatio="none">${WAVE}</svg><svg class="s2" viewBox="0 0 2400 60" preserveAspectRatio="none">${WAVE}</svg></div>
      </div>
      <div class="fface-main">
        <div class="fface-label"></div>
        <div class="fface-clock" role="timer"><span class="sign">\u2212</span><span class="d"></span><span class="d"></span><span class="colon">:</span><span class="d"></span><span class="d"></span></div>
        <div class="fflip" aria-hidden="true"></div>
      </div>`;
  }

  // Tide look: a flip clock. Each digit is a card with water rising inside it as the session passes.
  // A change flips the top half down, then the new bottom half into place.
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function flipHalf(cls, digit) {
    const half = document.createElement("div");
    half.className = cls;
    half.dataset.v = digit;
    half.innerHTML = `<div class="fpane"><div class="fwater"><svg viewBox="0 0 2400 60" preserveAspectRatio="none">${WAVE}</svg></div><span>${digit}</span></div>`;
    // Start every wave at the same point of its swell, so the halves of a card line up.
    half.querySelector("svg").style.animationDelay = `-${Math.round(performance.now() % 9000)}ms`;
    return half;
  }
  function setFlip(root, st) {
    const text = clock(Math.abs(secondsLeft(st)));
    const chars = [text.slice(0, -4), text.slice(-4, -3), text.slice(-2, -1), text.slice(-1)];
    if (!root.children.length) {
      const sign = document.createElement("span");
      sign.className = "fflip-sign";
      sign.textContent = "\u2212";
      root.appendChild(sign);
      chars.forEach((c, i) => {
        if (i === 2) {
          const colon = document.createElement("span");
          colon.className = "fflip-colon";
          colon.textContent = ":";
          root.appendChild(colon);
        }
        const card = document.createElement("div");
        card.className = "fcard";
        card.dataset.v = c;
        card.append(flipHalf("fhalf top", c), flipHalf("fhalf bottom", c));
        root.appendChild(card);
      });
      return;
    }
    root.querySelectorAll(".fcard").forEach((card, i) => {
      const next = chars[i], prev = card.dataset.v;
      if (next === prev) return;
      card.dataset.v = next;
      card.querySelectorAll(".fflap").forEach((f) => f.remove());
      const bottom = card.querySelector(".fhalf.bottom");
      card.querySelector(".fhalf.top").replaceWith(flipHalf("fhalf top", next));
      if (reduceMotion.matches) { bottom.replaceWith(flipHalf("fhalf bottom", next)); return; }
      if (bottom.dataset.v !== prev) bottom.replaceWith(flipHalf("fhalf bottom", prev));
      const flapTop = flipHalf("fflap top", prev), flapBottom = flipHalf("fflap bottom", next);
      card.append(flapTop, flapBottom);
      flapBottom.addEventListener("animationend", (e) => {
        if (e.target !== flapBottom) return;
        card.querySelector(".fhalf.bottom").replaceWith(flipHalf("fhalf bottom", next));
        flapTop.remove();
        flapBottom.remove();
      });
    });
  }
  // Each digit that changes fades in from a soft blur.
  function setDigits(digits, st) {
    const text = clock(Math.abs(secondsLeft(st)));
    const chars = [text.slice(0, -4), text.slice(-4, -3), text.slice(-2, -1), text.slice(-1)];
    digits.forEach((d, i) => {
      if (d.textContent === chars[i]) return;
      d.textContent = chars[i];
      d.classList.remove("flow");
      void d.offsetWidth;
      d.classList.add("flow");
    });
  }
  function updateFace(face, st) {
    setDigits(face.querySelectorAll(".fface-clock .d"), st);
    face.querySelector(".fface-label").textContent = phaseLabel(st);
    const p = progress(st);
    face.querySelector(".arc").style.strokeDashoffset = String(100 - p * 100);
    face.querySelector(".tide").style.height = (p * 100).toFixed(2) + "%";
    face.style.setProperty("--p", p.toFixed(4));
    if (prefs().look === "tide") setFlip(face.querySelector(".fflip"), st);
    face.className = `fface look-${prefs().look}${st.phase === "paused" ? " paused" : ""}${secondsLeft(st) < 0 ? " over" : ""}`;
  }

  function buildFull() {
    full = document.createElement("div");
    full.className = "focus-full";
    full.hidden = true;
    full.innerHTML = `<div class="fface">${faceHTML()}</div>
      <div class="ffull-controls">
        <button class="btn glass" data-full="primary">Pause</button>
        <button class="btn glass" data-full="exit">${EXPAND}Exit full screen</button>
      </div>`;
    document.body.appendChild(full);
    full.querySelector('[data-full="primary"]').onclick = primary;
    full.querySelector('[data-full="exit"]').onclick = exitFull;
    full.addEventListener("pointermove", wake);
    full.addEventListener("pointerdown", wake);
    document.addEventListener("fullscreenchange", () => {
      if (!document.fullscreenElement && full && !full.hidden && full.dataset.real) { full.hidden = true; delete full.dataset.real; }
    });
  }
  // The buttons show while the pointer moves and fade away after a few seconds, so only the timer is left.
  function wake() {
    full.classList.add("awake");
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => full.classList.remove("awake"), 2500);
  }
  function enterFull() {
    if (!full) buildFull();
    full.hidden = false;
    updateFull(readState());
    wake();
    if (full.requestFullscreen) full.requestFullscreen().then(() => { full.dataset.real = "1"; }).catch(() => {});
  }
  function exitFull() {
    if (!full) return;
    full.hidden = true;
    delete full.dataset.real;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  function updateFull(st) {
    if (!full || full.hidden) return;
    if (st.phase === "idle") return exitFull();
    updateFace(full.querySelector(".fface"), st);
    const b = full.querySelector('[data-full="primary"]');
    const label = focusing(st) && st.goalHit ? "Finish" : { focus: "Pause", paused: "Resume", done: "Take a break", break: "" }[st.phase];
    b.textContent = label;
    b.hidden = !label;
  }

  // ----- Floating timer (picture in picture): only the digits, with a soft shadow -----
  // A picture in picture window is always a solid rectangle, so the closest to "no background" is a plain near black.
  const PIP_CSS = `html,body{margin:0;height:100%;background:#06090e;overflow:hidden}
body{display:grid;place-items:center;font-family:Inter,-apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:#fff;user-select:none;-webkit-font-smoothing:antialiased}
.pip{display:flex;flex-direction:column;align-items:center;gap:3vh}
.pip-label{min-height:1.2em;font-size:max(9px,6.5vh);font-weight:600;letter-spacing:.26em;text-transform:uppercase;color:rgba(255,255,255,.45)}
.pip-clock{display:flex;font-size:min(46vh,25vw);font-weight:700;letter-spacing:-.03em;line-height:1;font-variant-numeric:tabular-nums;text-shadow:0 0 .3em rgba(140,217,255,.5),0 .06em .25em rgba(0,0,0,.85);transition:opacity .6s}
.d{display:inline-block;min-width:.6em;text-align:center}
.d.flow{animation:fd .7s cubic-bezier(.2,.8,.2,1) both}
.colon{opacity:.5;transform:translateY(-.06em);animation:fp 2s ease-in-out infinite}
.paused .pip-clock{opacity:.45}.sign{display:none;opacity:.7;margin-right:.04em}.over .sign{display:inline-block}.over .pip-clock{color:#FFE2B0;text-shadow:0 0 .3em rgba(247,173,82,.55),0 .06em .25em rgba(0,0,0,.85)}.paused .colon{animation:none}
@keyframes fd{from{opacity:0;transform:translateY(.18em);filter:blur(6px)}}
@keyframes fp{50%{opacity:.15}}
.pip-btn{position:fixed;right:10px;bottom:10px;width:34px;height:34px;border:0;border-radius:50%;background:rgba(255,255,255,.14);color:#fff;display:grid;place-items:center;cursor:pointer;opacity:0;transition:opacity .3s}
body:hover .pip-btn,.pip-btn:focus-visible{opacity:1}
.pip-btn svg{width:16px;height:16px}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
  const PLAY = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>';

  function openPip() {
    if (pipWin) { pipWin.focus(); return; }
    if (window.documentPictureInPicture) {
      documentPictureInPicture.requestWindow({ width: 300, height: 150 }).then((w) => {
        pipWin = w;
        const d = w.document;
        d.title = "Vox Focus";
        const font = d.createElement("link");
        font.rel = "stylesheet";
        font.href = "https://fonts.googleapis.com/css2?family=Inter:wght@600;700&display=swap";
        const style = d.createElement("style");
        style.textContent = PIP_CSS;
        d.head.append(font, style);
        d.body.innerHTML = `<div class="pip"><div class="pip-label"></div><div class="pip-clock" role="timer"><span class="sign">\u2212</span><span class="d"></span><span class="d"></span><span class="colon">:</span><span class="d"></span><span class="d"></span></div></div><button class="pip-btn"></button>`;
        d.querySelector(".pip-btn").onclick = primary;
        w.addEventListener("pagehide", () => { pipWin = null; });
        updatePip(readState());
      }).catch(() => openVideoPip());
      return;
    }
    openVideoPip();
  }

  // For browsers without Document Picture in Picture (Safari): draw the timer into a video and float that.
  function openVideoPip() {
    const canvas = document.createElement("canvas");
    if (!canvas.captureStream || !document.pictureInPictureEnabled) {
      toast("This browser can't float the timer. Chrome, Edge or Safari can.", { error: true });
      return;
    }
    canvas.width = 600; canvas.height = 300;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.className = "pip-source";
    video.srcObject = canvas.captureStream(4);
    document.body.appendChild(video);
    pipVideo = { canvas, video };
    drawPip(readState());
    video.play().then(() => video.requestPictureInPicture()).catch(() => {
      closeVideoPip();
      toast("The floating timer couldn't open here.", { error: true });
    });
    video.addEventListener("leavepictureinpicture", closeVideoPip);
  }
  function closeVideoPip() {
    if (!pipVideo) return;
    pipVideo.video.remove();
    pipVideo = null;
  }
  function drawPip(st) {
    const { canvas } = pipVideo;
    const g = canvas.getContext("2d");
    g.fillStyle = "#06090e";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "rgba(255,255,255,0.45)";
    g.font = "600 20px Inter, -apple-system, system-ui, sans-serif";
    g.fillText(phaseLabel(st).toUpperCase().split("").join(" "), 300, 70);
    g.font = "700 130px Inter, -apple-system, system-ui, sans-serif";
    g.shadowColor = "rgba(140,217,255,0.55)";
    g.shadowBlur = 36;
    g.fillStyle = st.phase === "paused" ? "rgba(255,255,255,0.5)" : "#ffffff";
    g.fillText(timeText(st), 300, 175);
    g.shadowBlur = 0;
  }

  function updatePip(st) {
    if (pipVideo) drawPip(st);
    if (!pipWin) return;
    const d = pipWin.document;
    const root = d.querySelector(".pip");
    if (!root) return;
    setDigits(d.querySelectorAll(".pip-clock .d"), st);
    d.querySelector(".pip-label").textContent = phaseLabel(st) || "Ready";
    root.classList.toggle("paused", st.phase === "paused");
    root.classList.toggle("over", secondsLeft(st) < 0);
    const btn = d.querySelector(".pip-btn");
    const finishing = focusing(st) && st.goalHit;
    btn.innerHTML = finishing ? CHECK : st.phase === "focus" ? PAUSE : PLAY;
    btn.setAttribute("aria-label", finishing ? "Finish" : { idle: "Start focus", focus: "Pause", paused: "Resume", done: "Take a break", break: "Break" }[st.phase]);
    btn.hidden = st.phase === "break";
  }

  // ----- Debug panel: only on your own computer (127.0.0.1 or localhost) -----
  let debug = null;
  let testCount = 100;
  function debugAction(action) {
    const [name, arg] = action.split(":");
    let st = readState();
    const n = Number(arg);
    const counting = st.phase === "focus" || st.phase === "break";
    if (name === "add" || name === "end" || name === "over") {
      const goal = (st.minutes || 0) * MINUTE;
      if (focusing(st)) {
        const e = name === "add" ? Math.max(0, elapsed(st) - n) : name === "end" ? goal - n : goal + n;
        st = { ...st, banked: e, runFrom: st.runFrom ? now() : null };
      } else if (st.phase === "break") {
        st.endsAt = name === "add" ? Math.max(now(), st.endsAt + n * 1000) : now() + Math.max(0, n) * 1000;
      } else {
        toast("Start a session or a break first.");
        return;
      }
      saveState(st);
    } else if (name === "reset") {
      saveState({ phase: "idle" });
      clk = { speed: 1, v: 0, r: 0 };
      try { localStorage.removeItem(CLOCK_KEY); } catch {}
    } else if (name === "speed") {
      setSpeed(n);
    } else if (name === "drop") {
      for (let i = 0; i < (n || 1); i++) {
        const minutes = [10, 15, 25, 30, 45, 60][Math.floor(Math.random() * 6)];
        const over = Math.random() < 0.3 ? 5 + Math.floor(Math.random() * 20) : 0;
        const flow = minutes + over + (Math.random() < 0.3 ? 50 : 0);
        testMarbles.push({ id: "test-" + testCount++, minutes: minutes + over, overtime_minutes: over, flow_minutes: flow, gave_up: Math.random() < 0.12, test: true, ended_at: new Date().toISOString() });
      }
    } else if (name === "clear") {
      testMarbles = [];
    } else if (name === "sound") {
      unlockSound();
      if (arg === "chime") chime(); else playEnd(arg, true);
    } else if (name === "look") {
      setPref("look", arg);
    } else if (name === "full") {
      enterFull();
    }
    tick();
  }
  function buildDebug() {
    debug = document.createElement("div");
    debug.className = "fdebug glass";
    const b = (action, label) => `<button type="button" data-dbg="${action}">${label}</button>`;
    debug.innerHTML = `<button type="button" class="fdebug-toggle" aria-expanded="false">Debug</button>
      <div class="fdebug-body" hidden>
        <div class="fdebug-info" data-dbg-info></div>
        <div class="fdebug-row"><span>Time left</span>${b("add:-600", "-10 min")}${b("add:-60", "-1 min")}${b("add:-10", "-10 s")}${b("add:60", "+1 min")}${b("add:600", "+10 min")}</div>
        <div class="fdebug-row"><span>Jump</span>${b("end:5", "Goal in 5 s")}${b("end:0", "Goal now")}${b("over:300", "Overtime 5 min")}${b("over:1800", "Overtime 30 min")}${b("reset", "Reset timer")}</div>
        <div class="fdebug-row"><span>Speed</span>${[1, 10, 60, 300].map((x) => b("speed:" + x, x + "x")).join("")}</div>
        <div class="fdebug-row"><span>Marbles</span>${b("drop:1", "Drop one")}${b("drop:5", "Drop 5")}${b("clear", "Clear test")}</div>
        <div class="fdebug-row"><span>Sound</span>${b("sound:session", "Break starts")}${b("sound:break", "Break ends")}${b("sound:chime", "Chime")}</div>
        <div class="fdebug-row"><span>Look</span>${LOOKS.map(([id, label]) => b("look:" + id, label)).join("")}${b("full", "Full screen")}</div>
      </div>`;
    document.body.appendChild(debug);
    const toggle = debug.querySelector(".fdebug-toggle"), body = debug.querySelector(".fdebug-body");
    toggle.onclick = () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
    };
    debug.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-dbg]");
      if (btn) debugAction(btn.dataset.dbg);
    });
  }
  function updateDebug(st) {
    if (!debug) return;
    debug.hidden = !(el && el.isConnected);
    const info = debug.querySelector("[data-dbg-info]");
    const flow = flowMinutes(st) || carriedFlow(st);
    info.textContent = `${st.phase}${st.goalHit ? " (overtime)" : ""}${st.longBreak ? " (long)" : ""} · ${timeText(st)} · flow ${flow} min · ${clk.speed}x · ${testMarbles.length} test marbles`;
    for (const btn of debug.querySelectorAll('[data-dbg^="speed:"]')) btn.classList.toggle("on", Number(btn.dataset.dbg.slice(6)) === clk.speed);
  }

  // ----- Screen -----
  function build() {
    el = document.createElement("div");
    el.className = "screen focus-screen";
    el.innerHTML = `
    <div class="topbar">
      <div class="left"><a class="btn glass round" href="${VOX_URL}" aria-label="Open Vox">${I("left")}</a><div><div class="eyebrow">One thing at a time</div><h1 class="title">Focus</h1></div></div>
      <div class="right">
        <button class="btn glass round" data-f="sound" aria-label="Sound when a session ends">${I("bell")}</button>
        <button class="btn glass round" data-f="settingsBtn" aria-label="Focus settings" aria-expanded="false" aria-controls="focusSettings">${I("gear")}</button>
      </div>
    </div>
    <section class="glass card focus-settings" id="focusSettings" data-f="settings" hidden>
      <div class="card-head"><h2>Breaks</h2></div>
      <div class="fsettings">
        <label class="ffield"><span>Short break</span><select data-pref="shortBreak">${SHORT_BREAKS.map((m) => `<option value="${m}">${m} min</option>`).join("")}</select></label>
        <label class="ffield"><span>Long break</span><select data-pref="longBreak">${LONG_BREAKS.map((m) => `<option value="${m}">${m} min</option>`).join("")}</select></label>
        <label class="ffield"><span>Break sound</span><select data-pref="breakSound"><option value="drum">Steel tongue drum</option><option value="chime">Simple chime</option></select></label>
        <label class="ffield"><span>Long break after</span><select data-pref="every">${EVERY.map(([n, label]) => `<option value="${n}">${label}</option>`).join("")}</select></label>
      </div>
      <div class="card-head fsub"><h2>Timer look</h2></div>
      <div class="flooks" role="radiogroup" aria-label="Timer look">
        ${LOOKS.map(([id, label]) => `<button type="button" role="radio" class="flook" data-look="${id}"><span class="flook-swatch sw-${id}" aria-hidden="true"></span>${label}</button>`).join("")}
      </div>
      <div class="fsettings">
        <label class="ffield"><span>When a session starts</span><select data-pref="startMode"><option value="stay">Stay on this page</option><option value="full">Go full screen</option><option value="pip">Open the floating timer</option></select></label>
      </div>
      <div class="faccount"><span data-f="who"></span><button type="button" class="btn glass sm" data-f="signout">Sign out</button></div>
    </section>
    <div class="focus-grid">
      <section class="glass focus-panel" data-f="panel">
        <div class="focus-pile" data-f="pile"></div>
        <div class="focus-empty" data-f="empty" hidden>Finish a session and a marble drops in here.</div>
        <div class="focus-timer">
          <div class="focus-status" data-f="status"></div>
          <div class="focus-clock" data-f="clock" role="timer" aria-live="off">25:00</div>
          <div class="focus-length" data-f="lengths">
            <label class="sr-only" for="focusLength">Session length</label>
            <select id="focusLength" data-f="length">${LENGTHS.map((m) => `<option value="${m}">${m} min</option>`).join("")}</select>
          </div>
          <div class="focus-controls">
            <button class="btn primary" data-f="primary">Start focus</button>
            <button class="btn glass" data-f="secondary" hidden></button>
            <button class="btn glass round" data-f="fullBtn" aria-label="Full screen timer" hidden>${EXPAND}</button>
            <button class="btn glass round" data-f="pipBtn" aria-label="Floating timer" hidden>${PIP_ICON}</button>
          </div>
        </div>
      </section>
      <section class="glass card focus-stats" data-f="stats"></section>
    </div>
    ${SYMBOLS}`;
    const q = (name) => el.querySelector(`[data-f="${name}"]`);
    q("primary").onclick = primary;
    q("secondary").onclick = secondary;
    q("length").onchange = (e) => { setPref("minutes", Number(e.target.value)); refresh(); };
    q("sound").onclick = () => { setPref("sound", !prefs().sound); unlockSound(); refresh(); };
    q("settingsBtn").onclick = () => {
      const open = q("settings").hidden;
      q("settings").hidden = !open;
      q("settingsBtn").setAttribute("aria-expanded", String(open));
      q("settingsBtn").classList.toggle("on", open);
    };
    q("fullBtn").onclick = enterFull;
    q("pipBtn").onclick = openPip;
    q("signout").onclick = () => db.auth.signOut();
    q("settings").addEventListener("click", (e) => {
      const b = e.target.closest("[data-look]");
      if (!b) return;
      setPref("look", b.dataset.look);
      refresh();
    });
    q("settings").addEventListener("change", (e) => {
      const name = e.target.dataset.pref;
      if (!name) return;
      setPref(name, e.target.type === "checkbox" ? e.target.checked : isNaN(e.target.value) ? e.target.value : Number(e.target.value));
      refresh();
    });
    q("stats").addEventListener("click", (e) => {
      const b = e.target.closest("[data-period]");
      if (!b) return;
      setPref("period", b.dataset.period);
      statsSig = "";
      refresh();
    });
    pile = makePile(q("pile"));
  }

  function mount(host) {
    if (!el) build();
    if (LOCAL && !debug) buildDebug();
    if (host.firstElementChild !== el) host.replaceChildren(el);
    shownSig = null;
    requestAnimationFrame(() => { pile.resize(); refresh(); });
    fetchSessions();
  }

  function statsHTML() {
    const p = prefs();
    const today = completed(since(startOf("day")));
    const week = since(startOf("week"));
    const weekDone = completed(week);
    let streak = 0;
    const dayStart = startOf("day");
    const doneOn = (start) => sessions.some((s) => !s.gave_up && new Date(s.ended_at).getTime() >= start && new Date(s.ended_at).getTime() < start + DAY);
    let d = doneOn(dayStart) ? dayStart : dayStart - DAY;
    while (doneOn(d)) { streak++; d -= DAY; }
    const monday = startOf("week");
    const bars = ["M", "T", "W", "T", "F", "S", "S"].map((letter, i) => {
      const start = monday + i * DAY;
      const mins = sumMinutes(sessions.filter((s) => !s.gave_up && new Date(s.ended_at).getTime() >= start && new Date(s.ended_at).getTime() < start + DAY));
      return { letter, mins, today: start === dayStart };
    });
    const top = Math.max(60, ...bars.map((b) => b.mins));
    const stat = (label, big, small) => `<div class="fstat"><span class="eyebrow">${label}</span><b>${big}</b><span>${small}</span></div>`;
    return `<div class="card-head"><h2>Stats</h2></div>
      <div class="fstats">
        ${stat("Today", today.length, minutesText(sumMinutes(today)))}
        ${stat("This week", weekDone.length, minutesText(sumMinutes(weekDone)))}
        ${stat("Streak", streak, streak === 1 ? "day" : "days in a row")}
        ${stat("Best flow", minutesText(Math.max(0, ...weekDone.map((s) => s.flow_minutes || s.minutes))), "this week, no break")}
        ${stat("Overtime", minutesText(weekDone.reduce((a, s) => a + (s.overtime_minutes || 0), 0)), "extra this week")}
        ${stat("Gave up", week.length - weekDone.length, "this week")}
      </div>
      <div class="fweek" role="img" aria-label="Focus minutes per day this week">
        ${bars.map((b) => `<div class="fday ${b.today ? "today" : ""}" title="${b.mins} min"><i style="height:${Math.max(4, Math.round((b.mins / top) * 82))}%"></i><span>${b.letter}</span></div>`).join("")}
      </div>
      <div class="fpile-head"><span class="eyebrow">Marbles in the pile</span>
        <div class="seg glass">${PERIODS.map(([id, label]) => `<button data-period="${id}" class="${p.period === id ? "on" : ""}">${label}</button>`).join("")}</div>
      </div>
      ${loadError ? `<div class="fnote">${esc(loadError)}</div>` : ""}`;
  }

  function refresh(st = readState()) {
    if (!el || !el.isConnected) return;
    const q = (name) => el.querySelector(`[data-f="${name}"]`);
    const p = prefs();
    const phase = st.phase;
    const over = secondsLeft(st) < 0;
    q("clock").textContent = timeText(st);
    const doneToday = completed(since(startOf("day"))).length;
    const untilLong = p.every > 0 ? p.every - (doneToday % p.every) : 0;
    const carried = carriedFlow(st);
    const flow = flowMinutes(st);
    q("status").textContent = {
      idle: carried ? `In flow for ${carried} min. Start now to keep it going.`
        : untilLong ? `Long break after ${untilLong} more ${untilLong === 1 ? "session" : "sessions"}` : "",
      focus: st.goalHit ? `Overtime. Every extra minute counts. Flow ${flow} min` : flow >= 1 && st.flow ? `Focusing. Flow ${flow} min` : "Focusing",
      paused: "Paused",
      done: `Session done. Flow ${st.flow} min. Skip the break to keep it going.`,
      break: st.longBreak ? "Long break" : "Short break",
    }[phase];
    q("lengths").hidden = phase !== "idle";
    q("length").value = String(p.minutes);
    const ot = focusing(st) && st.goalHit;
    q("primary").textContent = ot ? "Finish" : { idle: "Start focus", focus: "Pause", paused: "Resume", done: "Take a break", break: "" }[phase];
    q("primary").hidden = phase === "break";
    const second = ot ? (phase === "focus" ? "Pause" : "Resume") : { focus: "Give up", paused: "Give up", done: "Skip break", break: "End break" }[phase];
    q("secondary").hidden = !second;
    q("secondary").textContent = second || "";
    q("fullBtn").hidden = phase === "idle";
    q("pipBtn").hidden = phase === "idle";
    for (const b of el.querySelectorAll("[data-look]")) b.setAttribute("aria-checked", String(b.dataset.look === p.look));
    q("sound").classList.toggle("on", p.sound);
    q("who").textContent = S.user ? `Signed in as ${S.user.email}. The same login works on Vox.` : "";
    for (const field of el.querySelectorAll("[data-pref]")) {
      if (document.activeElement === field) continue;
      if (field.type === "checkbox") field.checked = !!p[field.dataset.pref];
      else field.value = String(p[field.dataset.pref]);
    }
    q("sound").setAttribute("aria-pressed", String(p.sound));
    const panel = q("panel");
    panel.classList.toggle("running", phase === "focus" || phase === "break");
    panel.classList.toggle("over", over);
    panel.classList.toggle("away", phase !== "idle");

    const sig = JSON.stringify([sessions.map((s) => s.id), p.period, loadError, new Date().toDateString()]);
    if (sig !== statsSig) { statsSig = sig; q("stats").innerHTML = statsHTML(); }

    // New marbles drop in only while the pile is in view, so a session just finished falls in when it comes back.
    if (phase === "idle") {
      const list = [...testMarbles, ...since(startOf(p.period))].slice(-150);
      const pileSig = JSON.stringify([list.map((s) => s.id), p.period]);
      if (pileSig !== shownSig) {
        shownSig = pileSig;
        q("empty").hidden = list.length > 0;
        q("pile").setAttribute("aria-label", `${completed(list).length} marbles`);
        pile.show(list, p.period !== shownPeriod);
        shownPeriod = p.period;
      }
    }
  }

  // Runs on every screen, so a session still ends on time while you are on Home.
  function tick() {
    if (!S.user) return;
    let st = readState();
    if (st.phase === "focus" && !st.goalHit && secondsLeft(st) <= 0) st = reachGoal(st);
    if (st.phase === "focus" && elapsed(st) >= (st.minutes + MAX_OVERTIME) * MINUTE) st = finishSession(st, true);
    if (st.phase === "break" && secondsLeft(st) === 0) {
      st = { phase: "idle" };
      saveState(st);
      playEnd("break");
    }
    const counting = focusing(st) || st.phase === "break";
    const label = st.goalHit && focusing(st) ? "Overtime" : { focus: "Focus", paused: "Paused", break: "Break" }[st.phase];
    const time = timeText(st);
    document.title = counting ? `${time} · ${label}` : BASE_TITLE;
    for (const b of document.querySelectorAll("[data-focus-clock]")) b.textContent = counting ? time : "Focus";
    refresh(st);
    updateFull(st);
    updatePip(st);
    updateDebug(st);
    if (el && el.isConnected) fetchSessions();
  }
  setInterval(tick, 500);

  // The space bar starts and pauses the timer, unless a control or a dialog has the keyboard.
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || !el || !el.isConnected) return;
    if (e.target.closest && e.target.closest("button, a, select, input, textarea, [contenteditable], .backdrop")) return;
    e.preventDefault();
    spaceAction();
  });

  function reset() {
    sessions = []; loadError = ""; lastFetch = 0; shownSig = null; statsSig = "";
    document.title = BASE_TITLE;
  }

  return { mount, tick, reset, refreshData: () => fetchSessions(true) };
})();
