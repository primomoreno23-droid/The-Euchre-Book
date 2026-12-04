/* The Daily Euchster: guess the mystery club member from stat clues.
   Stats come from data/games.json (regular club nights only, tournaments
   excluded). The answer for each day comes from data/daily.json, built by
   scripts/build_daily.py. Progress and streaks live in localStorage. */

(function () {
  "use strict";

  const MAX_GUESSES = 5;
  const POOL_MIN_GAMES = 5;           // keep in sync with MIN_GAMES in scripts/build_daily.py
  const STORE_KEY = "euchsters-daily";
  const HELP_SEEN_KEY = "euchsters-daily-help-seen";

  // clue tolerances: "hit" = green, "near" = yellow
  const TOL = {
    games:  { hit: 0, near: 15 },
    winPct: { hit: 1, near: 5 },     // percentage points
    nights: { hit: 0, near: 5 },
    debut:  { hit: 0, near: 1 },     // seasons
    diff:   { hit: 0, near: 10 },    // total point differential
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- seasons (same rules as js/app.js) ----------
  function seasonOf(date) {
    const m = date.getMonth() + 1;
    const y = date.getFullYear();
    if (m === 1) return `J-Term ${y}`;
    if (m >= 2 && m <= 7) return `Spring ${y}`;
    return `Fall ${y}`;
  }
  function seasonSortKey(season) {
    const [name, year] = season.split(" ");
    return parseInt(year, 10) * 10 + { "J-Term": 0, "Spring": 1, "Fall": 2 }[name];
  }
  const shortSeason = (s) => s.replace(/ 20(\d\d)$/, " '$1");

  // ---------- days ----------
  function localMidnight(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function dayIndex(startStr, now) {
    const [y, m, d] = startStr.split("-").map(Number);
    return Math.round((localMidnight(now) - new Date(y, m - 1, d)) / 86400000);
  }
  function decodeName(b64) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  // ---------- player stats ----------
  function buildPlayers(rawGames) {
    const games = rawGames.filter((g) => !g.tournament);
    const seasonSet = new Set();
    const P = new Map();
    for (const g of games) {
      const dateObj = new Date(g.date + "T00:00:00");
      const season = seasonOf(dateObj);
      seasonSet.add(season);
      for (const [pair, my, their] of [[g.pair1, g.score1, g.score2], [g.pair2, g.score2, g.score1]]) {
        pair.forEach((name, i) => {
          if (!P.has(name)) P.set(name, { name, games: 0, wins: 0, diff: 0, dates: new Set(), first: null, partners: new Map() });
          const p = P.get(name);
          p.games++;
          if (my > their) p.wins++;
          p.diff += my - their;
          p.dates.add(g.date);
          if (!p.first || dateObj < p.first.date) p.first = { date: dateObj, season };
          const partner = pair[1 - i];
          p.partners.set(partner, (p.partners.get(partner) || 0) + 1);
        });
      }
    }
    const seasons = [...seasonSet].sort((a, b) => seasonSortKey(a) - seasonSortKey(b));
    // { first: [all names tied for most], top: those plus the rest of the top 3 }
    const ranked = (m) => {
      const sorted = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const first = sorted.filter((e) => sorted.length && e[1] === sorted[0][1]).map((e) => e[0]);
      return { first, top: [...new Set([...first, ...sorted.slice(0, 3).map((e) => e[0])])] };
    };
    const out = new Map();
    for (const p of P.values()) {
      if (p.games < POOL_MIN_GAMES) continue;
      out.set(p.name, {
        name: p.name,
        games: p.games,
        winPct: (p.wins / p.games) * 100,
        nights: p.dates.size,
        debut: p.first.season,
        debutIdx: seasons.indexOf(p.first.season),
        diff: p.diff,
        partners: ranked(p.partners),
      });
    }
    return out;
  }

  // ---------- clues ----------
  function numericClue(label, gv, av, tol, display) {
    const d = av - gv;
    const status = Math.abs(d) <= tol.hit ? "hit" : Math.abs(d) <= tol.near ? "near" : "miss";
    return { label, value: display, status, dir: status === "hit" ? null : d > 0 ? "up" : "down" };
  }
  // ties count: a player tied between top partners matches on any of them
  function listClue(label, g, a) {
    const shared = g.first.find((x) => a.first.includes(x));
    if (shared) return { label, value: shared, status: "hit", dir: null };
    const close = g.first.find((x) => a.top.includes(x));
    if (close) return { label, value: close, status: "near", dir: null };
    return { label, value: g.first[0] || "—", status: "miss", dir: null };
  }
  function compare(g, a) {
    return [
      numericClue("Games", g.games, a.games, TOL.games, String(g.games)),
      numericClue("Win %", g.winPct, a.winPct, TOL.winPct, Math.round(g.winPct) + "%"),
      numericClue("Nights", g.nights, a.nights, TOL.nights, String(g.nights)),
      numericClue("Debut", g.debutIdx, a.debutIdx, TOL.debut, shortSeason(g.debut)),
      numericClue("Point diff.", g.diff, a.diff, TOL.diff, (g.diff > 0 ? "+" : "") + g.diff),
      listClue("Top partner", g.partners, a.partners),
    ];
  }
  const CLUE_LABELS = ["Games", "Win %", "Nights", "Debut", "Point diff.", "Top partner"];

  function clueEmoji(c) {
    if (c.status === "hit") return "🟩";
    if (c.status === "near") return "🟨";
    return c.dir === "up" ? "⬆️" : c.dir === "down" ? "⬇️" : "⬛";
  }

  // ---------- storage ----------
  function freshState() {
    return { v: 1, stats: { played: 0, wins: 0, streak: 0, maxStreak: 0, dist: [], lastWonDay: null }, days: {} };
  }
  function loadState() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY));
      if (s && s.v === 1) return s;
    } catch (e) { /* corrupted: start over */ }
    return freshState();
  }
  function saveState(state) {
    // keep only the last 30 days of boards
    const keys = Object.keys(state.days).map(Number).sort((a, b) => b - a);
    for (const k of keys.slice(30)) delete state.days[k];
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* private mode etc. */ }
  }

  // ---------- main ----------
  Promise.all([
    fetch("data/games.json").then((r) => r.json()),
    fetch("data/daily.json", { cache: "no-cache" }).then((r) => r.json()),
  ])
    .then(([games, schedule]) => start(buildPlayers(games), schedule))
    .catch((err) => {
      $("dg-game").innerHTML = `<p class="empty-state">Couldn't load today's puzzle (${esc(err.message)}).</p>`;
    });

  function start(players, schedule) {
    document.querySelectorAll(".dg-max").forEach((el) => { el.textContent = MAX_GUESSES; });

    const now = new Date();
    const idx = Math.max(0, dayIndex(schedule.start, now));
    const puzzleNo = idx + 1;

    let answerName = idx < schedule.answers.length ? decodeName(schedule.answers[idx]) : null;
    if (!answerName || !players.has(answerName)) {
      // schedule ran out or the name changed: fall back to a fixed pick for the day
      const pool = [...players.keys()].sort();
      answerName = pool[(idx * 7919) % pool.length];
    }
    const answer = players.get(answerName);
    const names = [...players.keys()].sort((a, b) => a.localeCompare(b));

    const state = loadState();
    let day = state.days[idx];
    if (!day || day.answer !== answerName) day = state.days[idx] = { answer: answerName, guesses: [], done: false, won: false };

    // help panel: open on first visit only
    const help = $("dg-help");
    if (!localStorage.getItem(HELP_SEEN_KEY)) {
      help.open = true;
      try { localStorage.setItem(HELP_SEEN_KEY, "1"); } catch (e) { /* ignore */ }
    }

    $("dg-title").textContent = `Puzzle #${puzzleNo}`;
    $("dg-date").textContent = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

    const input = $("dg-input"), suggest = $("dg-suggest"), msg = $("dg-msg");
    let matches = [], active = -1;

    function renderBoard(revealLast) {
      const board = $("dg-board");
      const head = `<div class="dg-head"><span>Player</span>${CLUE_LABELS.map((l) => `<span>${l}</span>`).join("")}</div>`;
      const rows = day.guesses.map((name, i) => {
        const clues = compare(players.get(name), answer);
        const reveal = revealLast && i === day.guesses.length - 1 ? " dg-reveal" : "";
        return `<div class="dg-row${reveal}">
          <div class="dg-name">${esc(name)}</div>
          ${clues.map((c, j) => `
            <div class="dg-cell dg-${c.status}" style="--i:${j}" title="${esc(cellTitle(c))}">
              <span class="dg-cell-label">${c.label}</span>
              <span class="dg-cell-val">${esc(c.value)}</span>
              ${c.dir ? `<span class="dg-arrow" aria-label="${c.dir === "up" ? "mystery player is higher" : "mystery player is lower"}">${c.dir === "up" ? "▲" : "▼"}</span>` : ""}
            </div>`).join("")}
        </div>`;
      });
      const empties = [];
      for (let i = day.guesses.length; i < MAX_GUESSES; i++) {
        empties.push(`<div class="dg-row dg-empty"><div class="dg-name">Guess ${i + 1}</div>${CLUE_LABELS.map(() => `<div class="dg-cell"></div>`).join("")}</div>`);
      }
      board.innerHTML = head + rows.join("") + empties.join("");
      $("dg-count").textContent = `${day.guesses.length} / ${MAX_GUESSES} guesses`;
    }

    function cellTitle(c) {
      const what = { hit: "match", near: "close", miss: "not close" }[c.status];
      const dir = c.dir ? (c.label === "Debut" ? (c.dir === "up" ? ", mystery player debuted later" : ", mystery player debuted earlier")
                                               : (c.dir === "up" ? ", mystery player is higher" : ", mystery player is lower")) : "";
      return `${c.label}: ${what}${dir}`;
    }

    function hideSuggest() { suggest.hidden = true; suggest.innerHTML = ""; matches = []; active = -1; }
    function showSuggest() {
      const q = input.value.trim().toLowerCase();
      if (!q) { hideSuggest(); return; }
      const avail = names.filter((n) => !day.guesses.includes(n));
      const starts = avail.filter((n) => n.toLowerCase().startsWith(q) || n.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)));
      const contains = avail.filter((n) => !starts.includes(n) && n.toLowerCase().includes(q));
      matches = [...starts, ...contains].slice(0, 8);
      active = matches.length ? 0 : -1;
      if (!matches.length) { suggest.innerHTML = `<li class="dg-none">No player with 5+ games matches</li>`; suggest.hidden = false; return; }
      suggest.innerHTML = matches.map((n, i) => `<li role="option" data-name="${esc(n)}" aria-selected="${i === active}">${esc(n)}</li>`).join("");
      suggest.hidden = false;
    }
    function moveActive(delta) {
      if (!matches.length) return;
      active = (active + delta + matches.length) % matches.length;
      suggest.querySelectorAll("li[role=option]").forEach((li, i) => li.setAttribute("aria-selected", i === active));
    }

    function submit(name) {
      if (day.done) return;
      if (!name) {
        const q = input.value.trim().toLowerCase();
        name = names.find((n) => n.toLowerCase() === q) || (matches.length === 1 ? matches[0] : active >= 0 ? matches[active] : null);
      }
      if (!name) { msg.textContent = "Pick a player from the list."; return; }
      if (day.guesses.includes(name)) { msg.textContent = `You already guessed ${name}.`; return; }
      msg.textContent = "";
      day.guesses.push(name);
      input.value = "";
      hideSuggest();
      if (name === answerName || day.guesses.length >= MAX_GUESSES) finish(name === answerName, idx);
      saveState(state);
      renderBoard(true);
      if (day.done) renderResult();
      else input.focus();
    }

    function finish(won, dayIdx) {
      day.done = true; day.won = won;
      const s = state.stats;
      s.played++;
      if (won) {
        s.wins++;
        const n = day.guesses.length;
        while (s.dist.length < n) s.dist.push(0);
        s.dist[n - 1]++;
        s.streak = s.lastWonDay === dayIdx - 1 ? s.streak + 1 : 1;
        s.lastWonDay = dayIdx;
        s.maxStreak = Math.max(s.maxStreak, s.streak);
      } else {
        s.streak = 0;
      }
    }

    function currentStreak() {
      const s = state.stats;
      return s.lastWonDay !== null && s.lastWonDay >= idx - 1 ? s.streak : 0;
    }

    function shareText() {
      const streak = currentStreak();
      const lines = day.guesses.map((n) => compare(players.get(n), answer).map(clueEmoji).join(""));
      const url = location.origin + location.pathname;
      return `The Daily Euchster #${puzzleNo} ${day.won ? day.guesses.length : "X"}/${MAX_GUESSES}${streak >= 2 ? ` 🔥${streak}` : ""}\n${lines.join("\n")}\n${url}`;
    }

    function copyText(text) {
      if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
      return new Promise((resolve, reject) => {
        const ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        ok ? resolve() : reject(new Error("copy failed"));
      });
    }

    function renderResult() {
      $("dg-input-wrap").hidden = true;
      msg.textContent = "";
      const s = state.stats;
      const n = day.guesses.length;
      const dist = Array.from({ length: MAX_GUESSES }, (_, i) => s.dist[i] || 0);
      const maxDist = Math.max(1, ...dist);
      const link = `<a href="profile.html?player=${encodeURIComponent(answerName)}">${esc(answerName)}</a>`;
      $("dg-result").innerHTML = `
        <div class="card dg-result">
          <h3 class="dg-result-title">${day.won ? (n === 1 ? "First try. Unreal. 🤯" : `Got it in ${n}/${MAX_GUESSES}! 🎉`) : "Out of guesses 😬"}</h3>
          <p class="dg-result-sub">Today's mystery Euchster was <strong>${link}</strong>.</p>
          <div class="dg-share-row">
            <button type="button" class="dg-btn" id="dg-share">Share result</button>
            <span class="muted" id="dg-share-msg" role="status"></span>
          </div>
          <div class="tiles dg-stats">
            <div class="tile"><div class="tile-label">Played</div><div class="tile-value">${s.played}</div></div>
            <div class="tile"><div class="tile-label">Win %</div><div class="tile-value">${s.played ? Math.round((s.wins / s.played) * 100) : 0}%</div></div>
            <div class="tile"><div class="tile-label">Current streak</div><div class="tile-value">${currentStreak()}</div></div>
            <div class="tile"><div class="tile-label">Best streak</div><div class="tile-value">${s.maxStreak}</div></div>
          </div>
          <h4 class="dg-dist-title">Guess distribution</h4>
          <div class="dg-dist">
            ${dist.map((c, i) => `
              <div class="dg-dist-row">
                <span class="dg-dist-n">${i + 1}</span>
                <span class="dg-dist-bar${day.won && i === n - 1 ? " dg-dist-today" : ""}" style="width:${Math.max(8, (c / maxDist) * 100)}%">${c}</span>
              </div>`).join("")}
          </div>
          <p class="dg-next">Next puzzle in <strong id="dg-countdown"></strong></p>
        </div>`;

      $("dg-share").addEventListener("click", () => {
        const text = shareText();
        const out = $("dg-share-msg");
        const coarse = window.matchMedia("(pointer: coarse)").matches;
        if (coarse && navigator.share) {
          navigator.share({ text }).catch(() => {});
          return;
        }
        copyText(text)
          .then(() => { out.textContent = "Copied! Paste it in the group chat."; })
          .catch(() => { out.textContent = "Couldn't copy automatically. Here it is:"; out.insertAdjacentHTML("afterend", `<pre class="dg-share-fallback">${esc(text)}</pre>`); });
      });

      tickCountdown();
    }

    function tickCountdown() {
      const el = $("dg-countdown");
      if (!el) return;
      const nowT = new Date();
      const next = new Date(nowT.getFullYear(), nowT.getMonth(), nowT.getDate() + 1);
      const ms = next - nowT;
      if (ms <= 0) { location.reload(); return; }
      const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), sec = Math.floor((ms % 60000) / 1000);
      el.textContent = `${h}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s`;
    }
    setInterval(tickCountdown, 1000);

    // a tab left open overnight moves on to the new puzzle
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && dayIndex(schedule.start, new Date()) !== dayIndex(schedule.start, now)) location.reload();
    });

    // ---------- wire input ----------
    input.addEventListener("input", () => { msg.textContent = ""; showSuggest(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); moveActive(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); moveActive(-1); }
      else if (e.key === "Enter") { e.preventDefault(); submit(null); }
      else if (e.key === "Escape") hideSuggest();
    });
    input.addEventListener("blur", () => setTimeout(hideSuggest, 150));
    suggest.addEventListener("mousedown", (e) => {
      const li = e.target.closest("li[data-name]");
      if (li) { e.preventDefault(); submit(li.dataset.name); }
    });
    $("dg-submit").addEventListener("click", () => submit(null));

    renderBoard(false);
    if (day.done) renderResult();
  }
})();
