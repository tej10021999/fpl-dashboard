'use strict';

const POS = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
const POS_CLASS = { GK: 'pos-gk', DEF: 'pos-def', MID: 'pos-mid', FWD: 'pos-fwd' };
const POS_COLOR = { GK: 'var(--gk)', DEF: 'var(--def)', MID: 'var(--mid)', FWD: 'var(--fwd)' };
const NEXT_FIXTURES = 5;
const XI_BUDGET = 83.0;
const XI_FORMATION = { GK: 1, DEF: 4, MID: 4, FWD: 2 };
const DRAFT_BUDGET = 100.0;
const DRAFT_SQUAD = 15;
const DRAFT_STARTERS = 11;
const FORMATIONS = {
  '3-4-3': { GK:1, DEF:3, MID:4, FWD:3 },
  '3-5-2': { GK:1, DEF:3, MID:5, FWD:2 },
  '4-3-3': { GK:1, DEF:4, MID:3, FWD:3 },
  '4-4-2': { GK:1, DEF:4, MID:4, FWD:2 },
  '4-5-1': { GK:1, DEF:4, MID:5, FWD:1 },
  '5-3-2': { GK:1, DEF:5, MID:3, FWD:2 },
};

const state = {
  teams: [], teamById: {}, players: [], playerMap: new Map(),
  nextGw: null, currentGw: null, nextDeadline: null, gamesPlayed: 0,
  tabs: [], activeTab: 'value', sort: { key: 'value', dir: -1 },
  filters: { q: '', pos: 'all', team: 'all', maxPrice: 16 },
  xi: null, updatedAt: null,
  view: 'dashboard',
  statsTab: 'points',
  fixtureTeam: null,
  // draft
  draft: { formation: '4-3-3', slots: [], bench: [] },
  draftFilters: { q: '', pos: 'all', sort: 'value' },
  // gamification
  xp: 0, level: 1, badges: new Set(), toasts: [],
  scoutCount: 0,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>\"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPrice = (p) => `£${p.toFixed(1)}m`;

function photoUrl(p) {
  if (!p) return '';
  const code = p.code || p.id;
  return `https://resources.premierleague.com/premierleague/photos/players/110x140/p${code}.png`;
}
function initialsAvatar(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  const letters = parts.length > 1 ? parts[0][0] + parts[parts.length-1][0] : parts[0].slice(0,2);
  return letters.toUpperCase();
}
function avatarDataUri(name) {
  const letters = initialsAvatar(name);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="110" height="140"><rect width="100%" height="100%" fill="#1f2937"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" font-size="44" font-weight="800" fill="rgba(255,255,255,0.55)">${letters}</text></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

function fmtDateTime(d) {
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) +
    ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
function fmtCountdown(ms) {
  if (ms <= 0) return 'deadline passed';
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const mins = Math.floor((ms % 3600000) / 60000);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

async function fetchFpl(path) {
  const res = await fetch(`/api/fpl?path=${encodeURIComponent(path)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`FPL request "${path}" failed (${res.status})`);
  return res.json();
}

async function load() {
  setLoading();
  try {
    const loadingEl = $('#loading');
    if (loadingEl) loadingEl.textContent = 'Loading live FPL data… (fetching)';
    const [boot, fixtures] = await Promise.all([fetchFpl('bootstrap-static'), fetchFpl('fixtures')]);
    if (loadingEl) loadingEl.textContent = 'Loading live FPL data… (building model)';
    applyModel(boot, fixtures);
    state.tabs = computeTabs();
    if (!state.tabs.some(t => t.id === state.activeTab)) state.activeTab = state.tabs[0].id;
    state.xi = computeValueXI();
    if (loadingEl) loadingEl.textContent = 'Loading live FPL data… (rendering)';
    state.updatedAt = new Date();
    renderAll();
    grantXp(20, 'Loaded live data');
    unlockBadge('first_load', 'First Whistle', 'Loaded live FPL data');
    initDraft();
  } catch (err) {
    console.error('FPL load failed:', err);
    showError(err);
  }
}

function applyModel(boot, fixtures) {
  const teams = boot.teams.map((t) => ({
    id: t.id, short: t.short_name, name: t.name,
    attackHome: t.strength_attack_home, attackAway: t.strength_attack_away,
    defenceHome: t.strength_defence_home, defenceAway: t.strength_defence_away,
  }));
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const events = boot.events;
  const nextEvent = events.find((e) => e.is_next) || events.find((e) => !e.finished) || events[events.length - 1];
  const currentEvent = events.find((e) => e.is_current) || nextEvent;
  const nextGw = nextEvent.id;
  const gamesPlayed = events.filter((e) => e.finished).length;

  const perTeam = {};
  teams.forEach((t) => { perTeam[t.id] = []; });
  fixtures
    .filter((f) => !f.finished && f.event != null && f.event >= nextGw)
    .sort((a, b) => (a.event - b.event) || (a.kickoff_time || '').localeCompare(b.kickoff_time || ''))
    .forEach((f) => {
      perTeam[f.team_h].push({ gw: f.event, opp: teamById[f.team_a]?.short || '?', home: true, diff: f.team_h_difficulty || 3 });
      perTeam[f.team_a].push({ gw: f.event, opp: teamById[f.team_h]?.short || '?', home: false, diff: f.team_a_difficulty || 3 });
    });
  teams.forEach((t) => {
    t.fixtures = perTeam[t.id].slice(0, NEXT_FIXTURES);
    const d3 = t.fixtures.slice(0, 3);
    t.avgDiff3 = d3.length ? d3.reduce((s, x) => s + x.diff, 0) / d3.length : 3;
    t.avgDiff5 = t.fixtures.length ? t.fixtures.reduce((s, x) => s + x.diff, 0) / t.fixtures.length : 3;
  });

  const players = boot.elements.map((p) => {
    const team = teamById[p.team] || { short: '?', name: 'Unknown', fixtures: [], avgDiff3: 3, avgDiff5: 3 };
    const price = p.now_cost / 10;
    const form = num(p.form);
    const ppg = num(p.points_per_game);
    const ep = num(p.ep_next);
    const chance = p.chance_of_playing_next_round == null ? 100 : p.chance_of_playing_next_round;
    const avail = p.status === 'a' && chance >= 75;
    const minsFactor = clamp(Math.min(chance / 100, p.starts / Math.max(gamesPlayed, 1)), 0, 1);
    const ease = clamp(1 + (3 - team.avgDiff3) * 0.15, 0.7, 1.3);
    const proj = (0.45 * ep + 0.3 * ppg + 0.25 * form) * ease * minsFactor;
    const value = price > 0 ? proj / price : 0;
    const minutes = num(p.minutes);
    const ict90 = minutes > 0 ? num(p.ict_index) * 90 / minutes : 0;
    return {
      id: p.id, code: p.code, photo: p.photo,
      name: p.web_name || p.known_name || `${p.first_name} ${p.second_name}`,
      fullName: `${p.first_name} ${p.second_name}`,
      teamId: p.team, team: team.short, teamName: team.name,
      posId: p.element_type, pos: POS[p.element_type] || '?',
      price, totalPoints: num(p.total_points), eventPoints: num(p.event_points),
      form, ppg, ep, ownership: num(p.selected_by_percent),
      minutes, starts: num(p.starts), goals: num(p.goals_scored), assists: num(p.assists),
      xg: num(p.expected_goals), xa: num(p.expected_assists), xgi: num(p.expected_goal_involvements),
      ict: num(p.ict_index), ict90, bonus: num(p.bonus), cleanSheets: num(p.clean_sheets),
      saves: num(p.saves), goalsConceded: num(p.goals_conceded), defContrib: num(p.defensive_contribution),
      bps: num(p.bps), status: p.status, avail, news: p.news || '', chance,
      fixtures: team.fixtures, avgDiff3: team.avgDiff3, avgDiff5: team.avgDiff5,
      proj, value, ppm: price > 0 ? num(p.total_points) / price : 0,
      valueForm: num(p.value_form), costChange: num(p.cost_change_event),
    };
  });

  state.teams = teams;
  state.teamById = teamById;
  state.players = players;
  state.playerMap = new Map(players.map((p) => [p.id, p]));
  state.nextGw = nextGw;
  state.currentGw = currentEvent.id;
  state.nextDeadline = nextEvent.deadline_time;
  state.gamesPlayed = gamesPlayed;
}

function fixtureBadges(fixtures, compact = false) {
  return (fixtures || []).map((f) => {
    const d = clamp(Math.round(f.diff), 1, 5);
    const label = compact ? f.opp : `${f.opp} <small>${f.home ? 'H' : 'A'}</small>`;
    return `<span class="fx diff-${d}" title="GW${f.gw}: ${esc(f.opp)} (${f.home ? 'home' : 'away'}) — difficulty ${f.diff}">${label}</span>`;
  }).join('');
}
function diffClass(d) { return `diff-${clamp(Math.round(d), 1, 5)}`; }

function computeTabs() {
  const pool = state.players.filter((p) => p.avail && p.minutes >= 180);
  const byValue = [...pool].sort((a, b) => b.value - a.value || b.proj - a.proj);
  const budget = byValue.filter((p) => p.price <= 5.5);
  const premium = pool.filter((p) => p.price >= 8).sort((a, b) => b.proj - a.proj || b.value - a.value);
  const diffs = byValue.filter((p) => p.ownership < 10 && p.minutes >= 180);
  const captain = [...pool].sort((a, b) => b.proj - a.proj);
  return [
    { id: 'value', label: 'Best Value', pool: byValue, metric: (p) => `${p.value.toFixed(2)} pts/£m`, bar: (p) => p.value, hint: 'Top projected points per million.' },
    { id: 'budget', label: 'Budget Gems', pool: budget, metric: (p) => `${p.value.toFixed(2)} pts/£m`, bar: (p) => p.value, hint: '£5.5m and under: best cheap enablers.' },
    { id: 'premium', label: 'Premium Picks', pool: premium, metric: (p) => `${p.proj.toFixed(1)} proj pts`, bar: (p) => p.proj, hint: '£8.0m and over: safest heavy hitters.' },
    { id: 'diff', label: 'Differentials', pool: diffs, metric: (p) => `${p.value.toFixed(2)} pts/£m · ${p.ownership.toFixed(0)}%`, bar: (p) => p.value, hint: 'Below 10% ownership with strong value.' },
    { id: 'captain', label: 'Captain Picks', pool: captain, metric: (p) => `${p.proj.toFixed(1)} proj pts`, bar: (p) => p.proj, hint: 'Highest projected next-gameweek score.' },
  ];
}

function pickReason(p) {
  const bits = [];
  if (p.avgDiff3 <= 2.34) bits.push(`Easy run: next 3 avg difficulty ${p.avgDiff3.toFixed(1)}`);
  else if (p.avgDiff3 >= 3.34) bits.push(`Tough run: next 3 avg difficulty ${p.avgDiff3.toFixed(1)}`);
  if (p.form >= 5) bits.push(`hot form (${p.form.toFixed(1)})`);
  else if (p.form > 0 && p.form < 2) bits.push(`quiet form (${p.form.toFixed(1)})`);
  if (p.ownership <= 5) bits.push('low ownership');
  if (p.price <= 5) bits.push('cheap enabler');
  bits.push(`${p.totalPoints} pts this season`);
  return esc(bits.join(' · '));
}

function renderHeader() {
  $('#gw-info').innerHTML = `<span class="pill">GW ${state.currentGw} live</span> <span>Next: GW ${state.nextGw} · deadline ${esc(fmtDateTime(new Date(state.nextDeadline)))}</span>`;
}

function renderKpis() {
  const pool = state.players.filter((p) => p.avail && p.minutes >= 180);
  const bestValue = [...pool].sort((a, b) => b.value - a.value)[0];
  const bestCaptain = [...pool].sort((a, b) => b.proj - a.proj)[0];
  const easiest = [...state.teams].sort((a, b) => a.avgDiff5 - b.avgDiff5)[0];
  const now = new Date();
  const dl = new Date(state.nextDeadline);
  const countdown = fmtCountdown(dl - now);
  const kpis = [
    { label: 'Next deadline', value: `GW ${state.nextGw}`, sub: `${esc(fmtDateTime(dl))} · ${countdown}` },
    { label: 'Best value pick', value: bestValue ? esc(bestValue.name) : '—', sub: bestValue ? `${esc(bestValue.team)} · ${fmtPrice(bestValue.price)} · ${bestValue.value.toFixed(2)} pts/£m` : '' },
    { label: 'Best captain', value: bestCaptain ? esc(bestCaptain.name) : '—', sub: bestCaptain ? `${esc(bestCaptain.team)} · ${bestCaptain.proj.toFixed(1)} proj pts` : '' },
    { label: 'Easiest fixtures', value: easiest ? esc(easiest.short) : '—', sub: easiest ? `Avg difficulty ${easiest.avgDiff5.toFixed(1)} over next 5 GWs` : '' },
  ];
  $('#kpis').innerHTML = kpis.map((k) => `
    <div class="kpi" data-tilt>
      <span class="kpi-label">${k.label}</span>
      <span class="kpi-value">${k.value}</span>
      <span class="kpi-sub">${k.sub}</span>
    </div>
  `).join('');
  attachTilt();
}

function renderTabs() {
  const tabs = state.tabs;
  $('#tabs').innerHTML = tabs.map((t) => `
    <button class="tab ${t.id === state.activeTab ? 'active' : ''}" data-tab="${t.id}" type="button">${t.label}</button>
  `).join('');
}

function playerPhotoImg(p, cls = '') {
  const url = photoUrl(p);
  const fb = avatarDataUri(p.name);
  return `<img class="${cls}" src="${url}" alt="${esc(p.name)}" width="110" height="140" loading="lazy" onerror="this.onerror=null;this.src='${fb}'">`;
}

function renderPicks() {
  const active = state.tabs.find((t) => t.id === state.activeTab) || state.tabs[0];
  if (!active) return;
  const list = active.pool.slice(0, 6);
  if (!list.length) {
    $('#picks-sub').textContent = 'No players match this filter.';
    $('#pick-cards').innerHTML = '<p class="sub">No players found. Try another tab.</p>';
    return;
  }
  const barMax = Math.max(...list.map((p) => active.bar(p)), 0.001);
  $('#picks-sub').textContent = `${list.length} players · ${active.hint}`;
  $('#pick-cards').innerHTML = list.map((p) => {
    const pct = Math.round((active.bar(p) / barMax) * 100);
    const rating = Math.round(p.proj * 4 + 40);
    return `
      <article class="pick-card" data-player="${p.id}" tabindex="0" data-tilt>
        <div class="card-photo">
          <span class="pos-badge pos ${POS_CLASS[p.pos]}">${p.pos}</span>
          <div class="rating">${rating}<small>OVR</small></div>
          ${playerPhotoImg(p, '')}
        </div>
        <div class="pick-top">
          <span class="card-team">${esc(p.team)} · ${esc(p.teamName)}</span>
          <span class="pick-price">${fmtPrice(p.price)}</span>
        </div>
        <h3 class="card-name">${esc(p.name)}</h3>
        <div class="card-metric"><strong>${active.metric(p)}</strong></div>
        <div class="bar"><span style="width:${pct}%"></span></div>
        <div class="card-stats">
          <div><span>Proj</span><b>${p.proj.toFixed(1)}</b></div>
          <div><span>Form</span><b>${p.form.toFixed(1)}</b></div>
          <div><span>PPG</span><b>${p.ppg.toFixed(1)}</b></div>
          <div><span>Own</span><b>${p.ownership.toFixed(0)}%</b></div>
        </div>
        <div class="fixture-row">${fixtureBadges(p.fixtures, true)}</div>
        <p class="card-why">${pickReason(p)}</p>
      </article>
    `;
  }).join('');
  attachTilt();
  $$('.pick-card').forEach((c) => {
    c.addEventListener('mouseenter', () => grantXp(1, 'Scouted a pick'));
  });
}

// fix pos badge color inline hack: redo cleaner

function computeValueXI() {
  const pool = state.players.filter((p) => p.avail && p.minutes >= 270 && p.starts >= 3);
  const quota = { ...XI_FORMATION };
  const take = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
  const picked = [];
  const teamCount = {};
  let budget = XI_BUDGET;
  const cheapest = {};
  Object.keys(quota).forEach((pos) => {
    cheapest[pos] = pool.filter((p) => p.pos === pos).map((p) => p.price).sort((a, b) => a - b);
  });
  function minCost() {
    let total = 0;
    for (const pos of Object.keys(quota)) {
      const need = quota[pos] - take[pos];
      for (let i = 0; i < need; i++) {
        const arr = cheapest[pos];
        if (!arr || i >= arr.length) return Infinity;
        total += arr[i];
      }
    }
    return total;
  }
  const sorted = [...pool].sort((a, b) => b.value - a.value || b.proj - a.proj);
  for (const p of sorted) {
    if (picked.length >= 11) break;
    if (take[p.pos] >= quota[p.pos]) continue;
    if ((teamCount[p.teamId] || 0) >= 3) continue;
    take[p.pos] += 1; budget -= p.price;
    const need = minCost();
    take[p.pos] -= 1; budget += p.price;
    if (budget - p.price < need) continue;
    picked.push(p);
    take[p.pos] += 1;
    budget -= p.price;
    teamCount[p.teamId] = (teamCount[p.teamId] || 0) + 1;
  }
  const cost = XI_BUDGET - budget;
  const proj = picked.reduce((s, p) => s + p.proj, 0);
  return { players: picked, cost, proj };
}

function renderXI() {
  if (!state.xi) return;
  const { players, cost, proj } = state.xi;
  $('#xi-total').innerHTML = `${players.length} players · £${cost.toFixed(1)}m · ${proj.toFixed(1)} proj pts`;
  const groups = ['FWD', 'MID', 'DEF', 'GK'];
  const rows = groups.map((pos) => {
    const group = players.filter((p) => p.pos === pos);
    return `<div class="pitch-row">${group.map((p) => `
      <div class="slot" data-player="${p.id}">
        <span class="slot-pos">${pos}</span>
        <img class="slot-photo" src="${photoUrl(p)}" alt="${esc(p.name)}" onerror="this.onerror=null;this.src='${avatarDataUri(p.name)}'" style="width:46px;height:54px;object-fit:contain;margin:0 auto 0.2rem;display:block;filter:drop-shadow(0 4px 8px rgba(0,0,0,0.4))">
        <span class="slot-name">${esc(p.name)}</span>
        <span class="slot-meta">${esc(p.team)} · <span class="slot-price">${fmtPrice(p.price)}</span></span>
        <span class="slot-meta">${p.proj.toFixed(1)} proj</span>
      </div>
    `).join('')}</div>`;
  }).join('');
  $('#pitch').innerHTML = rows || '<p class="sub">Not enough available players to build a squad.</p>';
}

const SORT_FIELDS = {
  name: (p) => p.name.toLowerCase(),
  pos: (p) => p.posId,
  price: (p) => p.price,
  pts: (p) => p.totalPoints,
  form: (p) => p.form,
  ppg: (p) => p.ppg,
  ep: (p) => p.ep,
  own: (p) => p.ownership,
  proj: (p) => p.proj,
  value: (p) => p.value,
};

function renderTable() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  let rows = state.players.filter((p) => {
    if (q && !(p.name.toLowerCase().includes(q) || p.fullName.toLowerCase().includes(q) || p.team.toLowerCase().includes(q) || p.teamName.toLowerCase().includes(q))) return false;
    if (f.pos !== 'all' && p.pos !== f.pos) return false;
    if (f.team !== 'all' && p.team !== f.team) return false;
    if (p.price > f.maxPrice + 0.001) return false;
    return true;
  });
  const getter = SORT_FIELDS[state.sort.key] || SORT_FIELDS.value;
  rows.sort((a, b) => {
    const av = getter(a), bv = getter(b);
    if (av < bv) return state.sort.dir;
    if (av > bv) return -state.sort.dir;
    return b.proj - a.proj;
  });

  const tbody = $('#player-tbody');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="11" class="sub" style="text-align:center;padding:1.5rem">No players match these filters.</td></tr>';
    $('#table-sub').textContent = `0 of ${state.players.length} players`;
    return;
  }
  tbody.innerHTML = rows.map((p) => `
    <tr data-player="${p.id}" class="${p.avail ? '' : 'unavail'}">
      <td class="col-player">
        <div style="display:flex;align-items:center;gap:0.4rem">
          <img class="row-photo" src="${photoUrl(p)}" alt="${esc(p.name)}" onerror="this.onerror=null;this.src='${avatarDataUri(p.name)}'">
          <div><b>${esc(p.name)}</b><span class="team-tag">${esc(p.team)}${p.avail ? '' : ' ⚠'}</span></div>
        </div>
      </td>
      <td><span class="pos ${POS_CLASS[p.pos]}">${p.pos}</span></td>
      <td>${fmtPrice(p.price)}</td>
      <td>${p.totalPoints}</td>
      <td>${p.form.toFixed(1)}</td>
      <td>${p.ppg.toFixed(1)}</td>
      <td>${p.ep.toFixed(1)}</td>
      <td>${p.ownership.toFixed(1)}%</td>
      <td><b>${p.proj.toFixed(1)}</b></td>
      <td>${p.value.toFixed(2)}</td>
      <td class="col-fx">${fixtureBadges(p.fixtures, true)}</td>
    </tr>
  `).join('');

  const sub = `${rows.length} players shown · ${state.players.length} total · unavailable players are dimmed`;
  $('#table-sub').textContent = sub;

  document.querySelectorAll('#player-table thead th[data-sort]').forEach((th) => {
    const key = th.dataset.sort;
    th.classList.toggle('sorted', key === state.sort.key);
    const arrow = th.querySelector('.sort-arrow');
    if (arrow) arrow.remove();
    if (key === state.sort.key) {
      const span = document.createElement('span');
      span.className = 'sort-arrow';
      span.textContent = state.sort.dir === -1 ? '▼' : '▲';
      th.appendChild(span);
    }
  });
}

function renderScatter() {
  const svg = $('#scatter');
  const W = 760, H = 420;
  const pad = { l: 52, r: 18, t: 18, b: 46 };
  const pts = state.players.filter((p) => p.minutes > 0 && p.totalPoints > 0);
  const prices = pts.map((p) => p.price);
  const xMin = 3.5;
  const xMax = Math.max(15, Math.ceil(Math.max(...prices)));
  const yMax = Math.ceil(Math.max(...pts.map((p) => p.totalPoints)) / 10) * 10;
  const xScale = (v) => pad.l + ((v - xMin) / (xMax - xMin)) * (W - pad.l - pad.r);
  const yScale = (v) => H - pad.b - (v / yMax) * (H - pad.t - pad.b);
  const color = (p) => ({ GK: 'var(--gk)', DEF: 'var(--def)', MID: 'var(--mid)', FWD: 'var(--fwd)' }[p.pos] || '#94a3b8');

  const xTicks = [];
  for (let v = Math.ceil(xMin); v <= xMax; v += 1) xTicks.push(v);
  const yStep = yMax >= 200 ? 50 : (yMax >= 100 ? 20 : 10);
  const yTickVals = [];
  for (let v = 0; v <= yMax; v += yStep) yTickVals.push(v);

  let html = '';
  yTickVals.forEach((v) => {
    const y = yScale(v);
    html += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="rgba(148,163,184,0.12)" />`;
    html += `<text x="${pad.l - 6}" y="${y + 3}" text-anchor="end" fill="#94a3b8" font-size="10">${v}</text>`;
  });
  xTicks.forEach((v) => {
    const x = xScale(v);
    html += `<line x1="${x}" y1="${pad.t}" x2="${x}" y2="${H - pad.b}" stroke="rgba(148,163,184,0.08)" />`;
    html += `<text x="${x}" y="${H - pad.b + 16}" text-anchor="middle" fill="#94a3b8" font-size="10">£${v}m</text>`;
  });
  html += `<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${H - pad.b}" stroke="rgba(148,163,184,0.35)" />`;
  html += `<line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="rgba(148,163,184,0.35)" />`;
  html += `<text x="${W / 2}" y="${H - 6}" text-anchor="middle" fill="#94a3b8" font-size="11">Price</text>`;
  html += `<text x="14" y="${H / 2}" text-anchor="middle" fill="#94a3b8" font-size="11" transform="rotate(-90 14 ${H / 2})">Season points</text>`;

  const ordered = [...pts].sort((a, b) => a.totalPoints - b.totalPoints);
  ordered.forEach((p) => {
    const x = xScale(p.price);
    const y = yScale(p.totalPoints);
    html += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.8" fill="${color(p)}" fill-opacity="0.75" stroke="rgba(0,0,0,0.25)" stroke-width="0.5" data-player="${p.id}" style="cursor:pointer" />`;
  });

  svg.innerHTML = html;

  const counts = {};
  pts.forEach((p) => { counts[p.pos] = (counts[p.pos] || 0) + 1; });
  $('#scatter-legend').innerHTML = Object.keys(POS).map((k) => POS[k]).map((pos) => `
    <span class="legend-item"><span class="legend-dot" style="background:var(${pos === 'GK' ? '--gk' : pos === 'DEF' ? '--def' : pos === 'MID' ? '--mid' : '--fwd'})"></span>${pos} <span style="opacity:.6">(${counts[pos] || 0})</span></span>
  `).join('');

  svg.onmousemove = (e) => {
    const target = e.target;
    if (!target || target.nodeName !== 'circle') { hideTooltip(); return; }
    const id = Number(target.getAttribute('data-player'));
    const p = state.playerMap.get(id);
    if (!p) return;
    const wrap = $('#scatter-wrap');
    const rect = wrap.getBoundingClientRect();
    const tt = $('#chart-tooltip');
    tt.innerHTML = `<b>${esc(p.name)}</b><br>${esc(p.team)} · ${p.pos} · ${fmtPrice(p.price)}<br>Total: ${p.totalPoints} pts · Proj: ${p.proj.toFixed(1)}<br>Value: ${p.value.toFixed(2)} pts/£m`;
    tt.classList.remove('hidden');
    let x = e.clientX - rect.left + 12;
    let y = e.clientY - rect.top + 12;
    if (x + 230 > rect.width) x = e.clientX - rect.left - 230;
    if (y + 120 > rect.height) y = e.clientY - rect.top - 120;
    tt.style.left = `${x}px`;
    tt.style.top = `${y}px`;
  };
  svg.onmouseleave = () => hideTooltip();
  svg.onclick = (e) => {
    const target = e.target;
    if (target && target.nodeName === 'circle') openModal(Number(target.getAttribute('data-player')));
  };
}

function hideTooltip() { $('#chart-tooltip').classList.add('hidden'); }

function renderHeatmap() {
  const teams = [...state.teams].sort((a, b) => a.avgDiff5 - b.avgDiff5 || a.short.localeCompare(b.short));
  const gws = [];
  for (let i = 0; i < NEXT_FIXTURES; i++) gws.push(state.nextGw + i);
  const header = `<div class="heat-head"></div>` + gws.map((g) => `<div class="heat-head">GW${g}</div>`).join('');
  const rows = teams.map((t) => {
    const byGw = Object.fromEntries((t.fixtures || []).map((f) => [f.gw, f]));
    const cells = gws.map((g) => {
      const f = byGw[g];
      if (!f) return `<div class="heat-cell blank">—</div>`;
      const d = clamp(Math.round(f.diff), 1, 5);
      return `<div class="heat-cell diff-${d}" title="GW${g}: ${esc(f.opp)} (${f.home ? 'home' : 'away'}) — difficulty ${f.diff}">${esc(f.opp)}<small>${f.home ? 'H' : 'A'} · ${f.diff}</small></div>`;
    }).join('');
    return `<div class="heat-label">${esc(t.short)} <span class="heat-avg">${t.avgDiff5.toFixed(1)}</span></div>${cells}`;
  }).join('');
  $('#heatmap').innerHTML = `<div class="heat-grid">${header}${rows}</div>`;
}

function openModal(id) {
  const p = state.playerMap.get(id);
  if (!p) return;
  const body = $('#modal-body');
  body.innerHTML = `
    <div class="modal-head">
      <img class="modal-photo" src="${photoUrl(p)}" alt="${esc(p.name)}" onerror="this.onerror=null;this.src='${avatarDataUri(p.name)}'">
      <div>
        <span class="pos ${POS_CLASS[p.pos]}">${p.pos}</span>
        <h2 id="modal-title">${esc(p.name)}</h2>
        <p>${esc(p.fullName)} · ${esc(p.teamName)} (${esc(p.team)})</p>
      </div>
      <div class="modal-price">${fmtPrice(p.price)}</div>
    </div>
    ${p.news ? `<p class="news">⚠ ${esc(p.news)} (chance of playing: ${p.chance}%)</p>` : ''}
    <div class="stat-grid">
      <div class="stat"><span class="stat-label">Proj next GW</span><span class="stat-value">${p.proj.toFixed(1)}</span></div>
      <div class="stat"><span class="stat-label">Value pts/£m</span><span class="stat-value">${p.value.toFixed(2)}</span></div>
      <div class="stat"><span class="stat-label">Total points</span><span class="stat-value">${p.totalPoints}</span></div>
      <div class="stat"><span class="stat-label">Form</span><span class="stat-value">${p.form.toFixed(1)}</span></div>
      <div class="stat"><span class="stat-label">PPG</span><span class="stat-value">${p.ppg.toFixed(1)}</span></div>
      <div class="stat"><span class="stat-label">EP next</span><span class="stat-value">${p.ep.toFixed(1)}</span></div>
      <div class="stat"><span class="stat-label">Ownership</span><span class="stat-value">${p.ownership.toFixed(1)}%</span></div>
      <div class="stat"><span class="stat-label">Minutes</span><span class="stat-value">${p.minutes}</span></div>
      <div class="stat"><span class="stat-label">Starts</span><span class="stat-value">${p.starts}</span></div>
      <div class="stat"><span class="stat-label">Goals</span><span class="stat-value">${p.goals}</span></div>
      <div class="stat"><span class="stat-label">Assists</span><span class="stat-value">${p.assists}</span></div>
      <div class="stat"><span class="stat-label">xG / xA</span><span class="stat-value">${p.xg.toFixed(2)} / ${p.xa.toFixed(2)}</span></div>
      <div class="stat"><span class="stat-label">xGI</span><span class="stat-value">${p.xgi.toFixed(2)}</span></div>
      <div class="stat"><span class="stat-label">ICT</span><span class="stat-value">${p.ict.toFixed(1)}</span></div>
      <div class="stat"><span class="stat-label">Bonus</span><span class="stat-value">${p.bonus}</span></div>
      <div class="stat"><span class="stat-label">Clean sheets</span><span class="stat-value">${p.cleanSheets}</span></div>
    </div>
    <h3 style="margin:0 0 0.5rem;font-size:1rem;">Next 5 fixtures</h3>
    <div class="fx-list">
      ${(p.fixtures || []).map((f) => `
        <div class="fx-item">
          <span>GW ${f.gw}</span>
          <span>${esc(f.opp)}</span>
          <span class="diff-label">${f.home ? 'Home' : 'Away'}</span>
          <span class="diff-label">Diff ${f.diff}</span>
          <span class="fx diff-${clamp(Math.round(f.diff), 1, 5)}">${f.diff}</span>
        </div>
      `).join('') || '<p class="sub">No fixtures found.</p>'}
    </div>
  `;
  $('#modal').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  grantXp(2, 'Inspected a player');
}

function closeModal() {
  $('#modal').classList.add('hidden');
  document.body.style.overflow = '';
}

function populateTeamFilter() {
  const sel = $('#filter-team');
  const current = sel.value;
  const opts = state.teams.map((t) => `<option value="${esc(t.short)}">${esc(t.short)} — ${esc(t.name)}</option>`).join('');
  sel.innerHTML = '<option value="all">All teams</option>' + opts;
  sel.value = current || 'all';
}

function setLoading() {
  $('#loading').classList.remove('hidden');
  $('#error').classList.add('hidden');
  $('#content').classList.add('hidden');
}
function showContent() {
  $('#loading').classList.add('hidden');
  $('#error').classList.add('hidden');
  $('#content').classList.remove('hidden');
}
function showError(err) {
  $('#loading').classList.add('hidden');
  $('#content').classList.add('hidden');
  const box = $('#error');
  box.classList.remove('hidden');
  box.classList.add('error');
  box.innerHTML = `Could not load FPL data: ${esc(err.message || err)}<br><button class="btn btn-ghost" id="retry-btn" type="button" style="margin-top:0.6rem">Retry</button>`;
  const btn = $('#retry-btn');
  if (btn) btn.addEventListener('click', () => load());
}

/* ---------- STATS VIEW ---------- */
const STAT_TABS = [
  { id: 'points', label: 'Top Points', key: (p) => p.totalPoints, fmt: (p) => p.totalPoints },
  { id: 'goals', label: 'Goals', key: (p) => p.goals, fmt: (p) => p.goals },
  { id: 'assists', label: 'Assists', key: (p) => p.assists, fmt: (p) => p.assists },
  { id: 'xg', label: 'xG', key: (p) => p.xg, fmt: (p) => p.xg.toFixed(2) },
  { id: 'cleansheets', label: 'Clean Sheets', key: (p) => p.cleanSheets, fmt: (p) => p.cleanSheets },
  { id: 'form', label: 'Form', key: (p) => p.form, fmt: (p) => p.form.toFixed(1) },
  { id: 'value', label: 'Value', key: (p) => p.value, fmt: (p) => p.value.toFixed(2) },
  { id: 'ppg', label: 'PPG', key: (p) => p.ppg, fmt: (p) => p.ppg.toFixed(1) },
];

function renderStats() {
  const tabsEl = $('#stats-tabs');
  if (tabsEl) {
    tabsEl.innerHTML = STAT_TABS.map((t) => `
      <button class="tab ${t.id === state.statsTab ? 'active' : ''}" data-stat="${t.id}" type="button">${t.label}</button>
    `).join('');
  }
  const active = STAT_TABS.find((t) => t.id === state.statsTab) || STAT_TABS[0];
  let pool = state.players.filter((p) => p.minutes > 0);
  // for clean sheets filter to defenders + keepers-ish but keep all
  const sorted = [...pool].sort((a, b) => active.key(b) - active.key(a) || b.proj - a.proj).slice(0, 20);
  const max = Math.max(...sorted.map((p) => active.key(p)), 1);
  const body = $('#stats-body');
  if (!body) return;
  body.innerHTML = `
    <div class="stats-list">
      ${sorted.map((p, i) => {
        const pct = Math.round((active.key(p) / max) * 100);
        return `
        <div class="stats-row" data-player="${p.id}">
          <span class="stats-rank">${i + 1}</span>
          <img class="stats-photo" src="${photoUrl(p)}" alt="${esc(p.name)}" onerror="this.onerror=null;this.src='${avatarDataUri(p.name)}'">
          <div class="stats-info">
            <b>${esc(p.name)}</b>
            <span class="team-tag">${esc(p.team)} · ${p.pos}</span>
          </div>
          <div class="stats-bar-wrap"><div class="stats-bar"><span style="width:${pct}%"></span></div></div>
          <span class="stats-val">${active.fmt(p)}</span>
        </div>
      `;
      }).join('')}
    </div>
  `;
  body.querySelectorAll('[data-player]').forEach((el) => {
    el.addEventListener('click', () => openModal(Number(el.dataset.player)));
  });
}

/* ---------- FIXTURES VIEW ---------- */
function renderFixtures() {
  const teams = [...state.teams].sort((a, b) => a.avgDiff5 - b.avgDiff5 || a.short.localeCompare(b.short));
  const gws = [];
  for (let i = 0; i < NEXT_FIXTURES; i++) gws.push(state.nextGw + i);
  const header = `<div class="heat-head"></div>` + gws.map((g) => `<div class="heat-head">GW${g}</div>`).join('');
  const rows = teams.map((t) => {
    const byGw = Object.fromEntries((t.fixtures || []).map((f) => [f.gw, f]));
    const cells = gws.map((g) => {
      const f = byGw[g];
      if (!f) return `<div class="heat-cell blank">—</div>`;
      const d = clamp(Math.round(f.diff), 1, 5);
      return `<div class="heat-cell diff-${d}" title="GW${g}: ${esc(f.opp)} (${f.home ? 'home' : 'away'}) — difficulty ${f.diff}">${esc(f.opp)}<small>${f.home ? 'H' : 'A'} · ${f.diff}</small></div>`;
    }).join('');
    return `<div class="heat-label">${esc(t.short)} <span class="heat-avg">${t.avgDiff5.toFixed(1)}</span></div>${cells}`;
  }).join('');
  const body = $('#fixtures-body');
  if (body) body.innerHTML = `<div class="heat-grid">${header}${rows}</div>`;

  // team ticker select
  const sel = $('#fixture-team');
  if (sel) {
    const cur = state.fixtureTeam || (state.teams[0] ? state.teams[0].short : null);
    if (!state.fixtureTeam) state.fixtureTeam = cur;
    sel.innerHTML = state.teams.map((t) => `<option value="${esc(t.short)}" ${t.short === state.fixtureTeam ? 'selected' : ''}>${esc(t.short)} — ${esc(t.name)}</option>`).join('');
    renderTeamFixtureDetail();
  }
}

function renderTeamFixtureDetail() {
  const el = $('#team-fixture-detail');
  if (!el) return;
  const team = state.teams.find((t) => t.short === state.fixtureTeam);
  if (!team) { el.innerHTML = ''; return; }
  const fixtures = team.fixtures || [];
  const avg = team.avgDiff5;
  el.innerHTML = `
    <div class="team-fixture-head">
      <h3>${esc(team.name)} <span class="team-tag">${esc(team.short)}</span></h3>
      <span class="heat-avg">Avg difficulty over next 5: ${avg.toFixed(1)}</span>
    </div>
    <div class="fx-list">
      ${fixtures.map((f) => `
        <div class="fx-item">
          <span>GW ${f.gw}</span>
          <span>${esc(f.opp)}</span>
          <span class="diff-label">${f.home ? 'Home' : 'Away'}</span>
          <span class="diff-label">Diff ${f.diff}</span>
          <span class="fx diff-${clamp(Math.round(f.diff), 1, 5)}">${f.diff}</span>
        </div>
      `).join('') || '<p class="sub">No fixtures found.</p>'}
    </div>
  `;
}

/* ---------- TRANSFERS VIEW ---------- */
function renderTransfers() {
  const body = $('#transfers-body');
  if (!body) return;
  const risers = [...state.players].filter((p) => p.costChange > 0).sort((a, b) => b.costChange - a.costChange).slice(0, 8);
  const fallers = [...state.players].filter((p) => p.costChange < 0).sort((a, b) => a.costChange - b.costChange).slice(0, 8);
  const owned = [...state.players].filter((p) => p.minutes > 0).sort((a, b) => b.ownership - a.ownership).slice(0, 8);
  const diffs = [...state.players].filter((p) => p.avail && p.minutes >= 180 && p.ownership < 10).sort((a, b) => b.value - a.value).slice(0, 8);

  function list(title, items, metric) {
    return `
      <div class="analysis-card transfer-card">
        <h4>${title}</h4>
        <ul class="transfer-list">
          ${items.map((p) => `
            <li data-player="${p.id}">
              <img src="${photoUrl(p)}" alt="${esc(p.name)}" onerror="this.onerror=null;this.src='${avatarDataUri(p.name)}'">
              <span class="tl-name">${esc(p.name)} <span class="team-tag">${esc(p.team)}</span></span>
              <span class="tl-metric">${metric(p)}</span>
            </li>
          `).join('') || '<li class="sub">None</li>'}
        </ul>
      </div>
    `;
  }
  body.innerHTML = `
    <div class="analysis-grid">
      ${list('Price Risers', risers, (p) => `+£${p.costChange.toFixed(1)}m`)}
      ${list('Price Fallers', fallers, (p) => `£${p.costChange.toFixed(1)}m`)}
      ${list('Most Owned', owned, (p) => `${p.ownership.toFixed(1)}%`)}
      ${list('Differentials (<10%)', diffs, (p) => `${p.value.toFixed(2)} pts/£m`)}
    </div>
  `;
  body.querySelectorAll('[data-player]').forEach((el) => {
    el.addEventListener('click', () => openModal(Number(el.dataset.player)));
  });
}

function renderAll() {
  renderHeader();
  renderKpis();
  renderTabs();
  renderPicks();
  renderXI();
  renderScatter();
  renderHeatmap();
  populateTeamFilter();
  renderTable();
  showContent();
  state.updatedAt = new Date();
  renderDraft();
  renderArena();
  renderStats();
  renderFixtures();
  renderTransfers();
  renderLevel();
}

/* ---------- DRAFT BUILDER ---------- */
function initDraft() {
  state.draft.formation = '4-3-3';
  state.draft.slots = [];
  state.draft.bench = [];
  const sel = $('#draft-formation');
  if (sel) sel.value = '4-3-3';
  renderDraft();
}

function draftFormation() {
  return FORMATIONS[state.draft.formation] || FORMATIONS['4-3-3'];
}

function draftSlotsFilled() {
  return state.draft.slots.length;
}
function draftCost() {
  return state.draft.slots.reduce((s, p) => s + p.price, 0);
}
function draftProj() {
  return state.draft.slots.reduce((s, p) => s + p.proj, 0);
}
function draftPoints() {
  // starters = top by proj within formation; bench rest
  const slots = [...state.draft.slots];
  // assign starters: pick best per position according to formation quotas
  const q = draftFormation();
  const byPos = { GK:[], DEF:[], MID:[], FWD:[] };
  slots.forEach((p) => byPos[p.pos].push(p));
  const starters = [];
  Object.keys(q).forEach((pos) => {
    const sorted = byPos[pos].sort((a,b) => b.proj - a.proj);
    starters.push(...sorted.slice(0, q[pos]));
  });
  const starterPts = starters.reduce((s,p) => s + p.proj, 0);
  const benchPts = slots.filter((p) => !starters.includes(p)).reduce((s,p) => s + p.proj * 0.1, 0);
  return { starters, starterPts, benchPts, total: starterPts + benchPts };
}

function addDraftPlayer(p) {
  if (state.draft.slots.find((x) => x.id === p.id)) return;
  // enforce max 3 per team
  const teamCount = {};
  state.draft.slots.forEach((x) => { teamCount[x.teamId] = (teamCount[x.teamId]||0)+1; });
  if ((teamCount[p.teamId]||0) >= 3) { toast('Max 3 players per team', 'warn'); return; }
  const q = draftFormation();
  const posCount = state.draft.slots.filter((x) => x.pos === p.pos).length;
  const maxPos = q[p.pos] + (DRAFT_SQUAD - DRAFT_STARTERS); // allow bench extras
  // simple: cap positions loosely
  if (state.draft.slots.length >= DRAFT_SQUAD) { toast('Squad full (15 players)', 'warn'); return; }
  if (draftCost() + p.price > DRAFT_BUDGET) { toast('Over budget', 'warn'); return; }
  state.draft.slots.push(p);
  grantXp(3, 'Added a player');
  unlockBadge('first_pick', 'First Signing', 'Added a player to your draft');
  renderDraft();
}

function removeDraftPlayer(id) {
  state.draft.slots = state.draft.slots.filter((p) => p.id !== id);
  renderDraft();
}

function autoFillDraft() {
  const pool = state.players.filter((p) => p.avail && p.minutes >= 180);
  const q = draftFormation();
  const teamCount = {};
  const picked = [];
  let budget = DRAFT_BUDGET;
  // need 11 starters + 4 bench (1 GK, 2 DEF, ... approx). Simpler: fill starters by value per position, then bench best remaining.
  const starters = [];
  Object.keys(q).forEach((pos) => {
    const candidates = pool.filter((p) => p.pos === pos && !picked.includes(p))
      .sort((a,b) => b.value - a.value);
    let taken = 0;
    for (const p of candidates) {
      if (taken >= q[pos]) break;
      if ((teamCount[p.teamId]||0) >= 3) continue;
      if (budget - p.price < 0) continue;
      starters.push(p); picked.push(p);
      teamCount[p.teamId] = (teamCount[p.teamId]||0)+1;
      budget -= p.price; taken++;
    }
  });
  // bench: 4 players (1 GK, 2 DEF/MID, 1 FWD) best value remaining
  const benchTargets = { GK:1, DEF:2, MID:2, FWD:1 };
  // adjust to 4 total
  const bench = [];
  let benchLeft = 4;
  const remaining = pool.filter((p) => !picked.includes(p)).sort((a,b) => b.value - a.value);
  for (const p of remaining) {
    if (bench.length >= 4) break;
    if ((teamCount[p.teamId]||0) >= 3) continue;
    if (budget - p.price < 0) continue;
    // limit bench GK to 1 etc - loose
    bench.push(p); picked.push(p);
    teamCount[p.teamId] = (teamCount[p.teamId]||0)+1;
    budget -= p.price;
  }
  state.draft.slots = [...starters, ...bench];
  grantXp(15, 'Auto-filled squad');
  unlockBadge('autofill', 'Tactician', 'Auto-filled a squad');
  toast('Squad auto-filled with best value picks', 'success');
  renderDraft();
}

function clearDraft() {
  state.draft.slots = [];
  renderDraft();
}

function renderDraft() {
  // stats
  const cost = draftCost();
  const remaining = DRAFT_BUDGET - cost;
  const { starterPts, benchPts, total } = draftPoints();
  const count = state.draft.slots.length;
  const budgetClass = remaining >= 0 ? 'budget-ok' : 'budget-bad';
  const statsEl = $('#draft-stats');
  if (statsEl) {
    statsEl.innerHTML = `
      <div class="draft-stat">
        <div class="ds-label">Budget used</div>
        <div class="ds-value ${budgetClass}">£${cost.toFixed(1)}m</div>
        <div class="ds-bar"><span style="width:${Math.min(100,(cost/DRAFT_BUDGET)*100)}%"></span></div>
      </div>
      <div class="draft-stat">
        <div class="ds-label">Remaining</div>
        <div class="ds-value ${budgetClass}">£${remaining.toFixed(1)}m</div>
        <div class="ds-bar"><span style="width:${Math.min(100,(remaining/DRAFT_BUDGET)*100)}%"></span></div>
      </div>
      <div class="draft-stat">
        <div class="ds-label">Squad size</div>
        <div class="ds-value">${count}/${DRAFT_SQUAD}</div>
        <div class="ds-bar"><span style="width:${(count/DRAFT_SQUAD)*100}%"></span></div>
      </div>
      <div class="draft-stat">
        <div class="ds-label">Projected pts</div>
        <div class="ds-value" style="color:var(--accent-2)">${total.toFixed(1)}</div>
        <div class="ds-bar"><span style="width:${Math.min(100,(total/80)*100)}%"></span></div>
      </div>
    `;
  }
  renderDraftPitch();
  renderDraftBench();
  renderDraftPool();
  renderDraftAnalysis();
}

function renderDraftPitch() {
  const pitch = $('#draft-pitch');
  if (!pitch) return;
  const q = draftFormation();
  const slots = state.draft.slots;
  const byPos = { GK:[], DEF:[], MID:[], FWD:[] };
  slots.forEach((p) => byPos[p.pos].push(p));
  const rows = ['FWD','MID','DEF','GK'].map((pos) => {
    const need = q[pos];
    const filled = byPos[pos];
    const cells = [];
    for (let i = 0; i < need; i++) {
      const p = filled[i];
      if (p) {
        cells.push(`
          <div class="draft-slot filled" data-remove="${p.id}">
            <span class="ds-pos">${pos}</span>
            <img class="ds-photo" src="${photoUrl(p)}" alt="${esc(p.name)}" onerror="this.onerror=null;this.src='${avatarDataUri(p.name)}'">
            <span class="ds-name">${esc(p.name)}</span>
            <span class="ds-meta">${esc(p.team)} · ${fmtPrice(p.price)}</span>
            <span class="remove-x">✕</span>
          </div>
        `);
      } else {
        cells.push(`
          <div class="draft-slot empty" data-pos="${pos}">
            <span class="ds-pos">${pos}</span>
            <span style="font-size:1.4rem;opacity:0.4">+</span>
            <span class="ds-meta">empty</span>
          </div>
        `);
      }
    }
    return `<div class="draft-row">${cells.join('')}</div>`;
  });
  pitch.innerHTML = rows.join('');
  // remove handlers
  pitch.querySelectorAll('[data-remove]').forEach((el) => {
    el.addEventListener('click', (e) => { e.stopPropagation(); removeDraftPlayer(Number(el.dataset.remove)); });
  });
}

function renderDraftBench() {
  const bench = $('#draft-bench');
  if (!bench) return;
  const q = draftFormation();
  const slots = state.draft.slots;
  const byPos = { GK:[], DEF:[], MID:[], FWD:[] };
  slots.forEach((p) => byPos[p.pos].push(p));
  const benchPlayers = [];
  Object.keys(q).forEach((pos) => {
    const extra = byPos[pos].slice(q[pos]);
    benchPlayers.push(...extra);
  });
  bench.innerHTML = benchPlayers.map((p) => `
    <div class="draft-slot filled" style="width:100px;min-height:80px" data-remove="${p.id}">
      <span class="ds-pos">BENCH</span>
      <img class="ds-photo" src="${photoUrl(p)}" alt="${esc(p.name)}" style="width:36px;height:42px" onerror="this.onerror=null;this.src='${avatarDataUri(p.name)}'">
      <span class="ds-name" style="font-size:0.75rem">${esc(p.name)}</span>
      <span class="remove-x">✕</span>
    </div>
  `).join('') || '<span style="color:var(--muted);font-size:0.85rem">No bench players yet.</span>';
  bench.querySelectorAll('[data-remove]').forEach((el) => {
    el.addEventListener('click', (e) => { e.stopPropagation(); removeDraftPlayer(Number(el.dataset.remove)); });
  });
}

function renderDraftPool() {
  const pool = $('#draft-pool');
  if (!pool) return;
  const f = state.draftFilters;
  const q = f.q.trim().toLowerCase();
  let rows = state.players.filter((p) => p.avail && p.minutes >= 90);
  if (q) rows = rows.filter((p) => p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q));
  if (f.pos !== 'all') rows = rows.filter((p) => p.pos === f.pos);
  const sortKey = f.sort;
  const getter = sortKey === 'price' ? (p) => p.price : sortKey === 'pts' ? (p) => p.totalPoints : sortKey === 'proj' ? (p) => p.proj : (p) => p.value;
  rows.sort((a,b) => getter(b) - getter(a));
  const inSquad = new Set(state.draft.slots.map((p) => p.id));
  pool.innerHTML = rows.slice(0, 80).map((p) => `
    <div class="pool-card ${inSquad.has(p.id) ? 'in-squad' : ''}" data-add="${p.id}">
      <img class="pc-photo" src="${photoUrl(p)}" alt="${esc(p.name)}" onerror="this.onerror=null;this.src='${avatarDataUri(p.name)}'">
      <span class="pc-name">${esc(p.name)}</span>
      <span class="pc-meta">${esc(p.team)} · ${p.pos}</span>
      <span class="pc-price">${fmtPrice(p.price)}</span>
      <span class="pc-value">${p.value.toFixed(2)} pts/£m</span>
    </div>
  `).join('');
  pool.querySelectorAll('[data-add]').forEach((el) => {
    el.addEventListener('click', () => {
      const p = state.playerMap.get(Number(el.dataset.add));
      if (p) addDraftPlayer(p);
    });
  });
}

function renderDraftAnalysis() {
  const body = $('#draft-analysis-body');
  if (!body) return;
  const slots = state.draft.slots;
  if (!slots.length) {
    body.innerHTML = '<p class="sub">Add players to see squad analysis.</p>';
    return;
  }
  const { starters, starterPts, benchPts, total } = draftPoints();
  const cost = draftCost();
  const byPos = { GK:0, DEF:0, MID:0, FWD:0 };
  slots.forEach((p) => byPos[p.pos]++);
  const teamCount = {};
  slots.forEach((p) => { teamCount[p.team] = (teamCount[p.team]||0)+1; });
  const topTeams = Object.entries(teamCount).sort((a,b) => b[1]-a[1]).slice(0,4);
  const avgValue = slots.reduce((s,p) => s + p.value, 0) / slots.length;
  const avgPrice = cost / slots.length;
  const maxPlayer = [...slots].sort((a,b) => b.proj - a.proj)[0];
  body.innerHTML = `
    <div class="analysis-grid">
      <div class="analysis-card">
        <h4>Projected Score</h4>
        <div class="ac-value" style="color:var(--accent-2)">${total.toFixed(1)} pts</div>
        <ul>
          <li>Starters: ${starterPts.toFixed(1)}</li>
          <li>Bench: ${benchPts.toFixed(1)}</li>
          <li>Best captain: ${maxPlayer ? esc(maxPlayer.name) + ' (' + maxPlayer.proj.toFixed(1) + ')' : '—'}</li>
        </ul>
      </div>
      <div class="analysis-card">
        <h4>Composition</h4>
        <div class="ac-value">${slots.length} players</div>
        <ul>
          <li>GK ${byPos.GK} · DEF ${byPos.DEF}</li>
          <li>MID ${byPos.MID} · FWD ${byPos.FWD}</li>
          <li>Avg value ${avgValue.toFixed(2)} pts/£m</li>
          <li>Avg price £${avgPrice.toFixed(1)}m</li>
        </ul>
      </div>
      <div class="analysis-card">
        <h4>Team Spread</h4>
        <div class="ac-value">${Object.keys(teamCount).length} teams</div>
        <ul>${topTeams.map(([t,n]) => `<li>${esc(t)}: ${n}</li>`).join('')}</ul>
      </div>
      <div class="analysis-card">
        <h4>Budget Health</h4>
        <div class="ac-value" style="color:${DRAFT_BUDGET-cost>=0?'var(--accent-2)':'#f87171'}">£${(DRAFT_BUDGET-cost).toFixed(1)}m left</div>
        <ul>
          <li>Spent £${cost.toFixed(1)}m of £${DRAFT_BUDGET.toFixed(1)}m</li>
          <li>${cost/DRAFT_BUDGET*100 > 95 ? '⚠ Tight budget' : '✓ Healthy'}</li>
        </ul>
      </div>
    </div>
  `;
}

/* ---------- ARENA / GAMIFICATION ---------- */
const BADGES = [
  { id: 'first_load', icon: '⚽', name: 'First Whistle', desc: 'Loaded live data' },
  { id: 'first_pick', icon: '✍️', name: 'First Signing', desc: 'Added a draft player' },
  { id: 'autofill', icon: '🧠', name: 'Tactician', desc: 'Auto-filled a squad' },
  { id: 'scout', icon: '🔍', name: 'Scout', desc: 'Inspected 5 players' },
  { id: 'explorer', icon: '🧭', name: 'Explorer', desc: 'Viewed all tabs' },
  { id: 'level5', icon: '⭐', name: 'Rising Star', desc: 'Reached level 5' },
];
const ARENA_CHALLENGES = [
  { icon: '🎯', title: 'Value Hunter', desc: 'Find the player with highest pts/£m and open their card.', xp: 10 },
  { icon: '💰', title: 'Budget Boss', desc: 'Build a full 15-player squad under £95m.', xp: 25 },
  { icon: '👑', title: 'Captain Call', desc: 'Pick a captain with projected points above 8.', xp: 15 },
  { icon: '🛡️', title: 'Clean Sheet Seeker', desc: 'Find a defender with 5+ clean sheets.', xp: 10 },
  { icon: '🔥', title: 'Form Chaser', desc: 'Find a player with form above 7.', xp: 10 },
];

function renderArena() {
  const grid = $('#arena-grid');
  if (grid) {
    grid.innerHTML = ARENA_CHALLENGES.map((c) => `
      <div class="arena-card" data-challenge="${c.title}">
        <span class="ac-xp">+${c.xp} XP</span>
        <div class="ac-icon">${c.icon}</div>
        <div class="ac-title">${c.title}</div>
        <div class="ac-desc">${c.desc}</div>
      </div>
    `).join('');
    grid.querySelectorAll('[data-challenge]').forEach((el) => {
      el.addEventListener('click', () => {
        grantXp(5, 'Challenge accepted');
        toast('Challenge accepted! Explore to complete.', 'success');
      });
    });
  }
  const badges = $('#badges');
  if (badges) {
    badges.innerHTML = BADGES.map((b) => `
      <span class="badge ${state.badges.has(b.id) ? 'unlocked' : 'locked'}" title="${esc(b.desc)}">
        <span>${b.icon}</span><span>${b.name}</span>
      </span>
    `).join('');
  }
}

function grantXp(amount, reason) {
  state.xp += amount;
  const newLevel = Math.floor(state.xp / 100) + 1;
  if (newLevel > state.level) {
    state.level = newLevel;
    toast(`Level up! You are now level ${state.level}`, 'success');
    if (state.level >= 5) unlockBadge('level5', 'Rising Star', 'Reached level 5');
  }
  renderLevel();
  if (reason) console.debug('XP', amount, reason);
}

function unlockBadge(id, name, desc) {
  if (state.badges.has(id)) return;
  state.badges.add(id);
  toast(`Badge unlocked: ${name}`, 'success');
  renderArena();
}

function renderLevel() {
  const txt = $('#level-text');
  const bar = $('#level-bar');
  if (txt) txt.textContent = `Lvl ${state.level}`;
  if (bar) bar.style.width = `${state.xp % 100}%`;
}

function toast(msg, type = 'info') {
  const stack = $('#toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<div class="toast-title">${esc(msg)}</div>`;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

/* ---------- CURSOR EFFECTS ---------- */
function initCursor() {
  const glow = $('#cursor-glow');
  let mx = window.innerWidth / 2, my = window.innerHeight / 2;
  let gx = mx, gy = my;
  document.addEventListener('mousemove', (e) => {
    mx = e.clientX; my = e.clientY;
    if (glow) { glow.style.left = mx + 'px'; glow.style.top = my + 'px'; }
    // update panel/card mouse vars for hover glow
    document.querySelectorAll('.panel, .kpi, .pick-card').forEach((el) => {
      const r = el.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (inside) {
        el.style.setProperty('--mx', ((e.clientX - r.left) / r.width * 100) + '%');
        el.style.setProperty('--my', ((e.clientY - r.top) / r.height * 100) + '%');
      }
    });
  });
  // 3D tilt on cards
  document.addEventListener('mousemove', (e) => {
    document.querySelectorAll('[data-tilt]').forEach((el) => {
      const r = el.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (inside) {
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        el.style.setProperty('--rx', (-y * 8) + 'deg');
        el.style.setProperty('--ry', (x * 10) + 'deg');
        el.style.setProperty('--cx', (x * 40) + 'px');
        el.style.setProperty('--cy', (y * 40) + 'px');
      } else {
        el.style.setProperty('--rx', '0deg');
        el.style.setProperty('--ry', '0deg');
      }
    });
  });
  // background particles
  initParticles();
}

function initParticles() {
  const canvas = $('#bg-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let w, h, particles;
  function resize() {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
    particles = Array.from({ length: Math.min(90, Math.floor(w * h / 18000)) }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.35,
      vy: (Math.random() - 0.5) * 0.35,
      r: Math.random() * 1.6 + 0.4,
      a: Math.random() * 0.5 + 0.2,
    }));
  }
  resize();
  window.addEventListener('resize', resize);
  let mx = w/2, my = h/2;
  document.addEventListener('mousemove', (e) => { mx = e.clientX; my = e.clientY; });
  function step() {
    ctx.clearRect(0, 0, w, h);
    particles.forEach((p) => {
      // gentle attraction to cursor
      const dx = mx - p.x, dy = my - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 220 && dist > 0) {
        p.vx += (dx / dist) * 0.012;
        p.vy += (dy / dist) * 0.012;
      }
      p.vx *= 0.985; p.vy *= 0.985;
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0) p.x = w; if (p.x > w) p.x = 0;
      if (p.y < 0) p.y = h; if (p.y > h) p.y = 0;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(120,180,255,${p.a})`;
      ctx.fill();
    });
    // connect nearby
    for (let i = 0; i < particles.length; i++) {
      for (let j = i + 1; j < particles.length; j++) {
        const a = particles[i], b = particles[j];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < 110) {
          ctx.strokeStyle = `rgba(34,197,94,${(1 - d/110) * 0.18})`;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }
    requestAnimationFrame(step);
  }
  step();
}

function attachTilt() {
  // tilt already handled by global mousemove over [data-tilt]
}

/* ---------- VIEW SWITCHING ---------- */
function switchView(v) {
  if (!['dashboard','draft','arena','stats','fixtures','transfers'].includes(v)) v = 'dashboard';
  state.view = v;
  $$('.view').forEach((el) => el.classList.toggle('hidden', el.id !== `view-${v}`));
  $$('#main-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
  try { if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v); } catch (e) {}
  grantXp(2, 'Switched view');
  if (v === 'draft') unlockBadge('explorer', 'Explorer', 'Viewed all tabs');
  if (v === 'arena') renderArena();
  if (v === 'stats') renderStats();
  if (v === 'fixtures') renderFixtures();
  if (v === 'transfers') renderTransfers();
}

/* ---------- WIRE EVENTS ---------- */
function wireEvents() {
  // main tabs
  $('#main-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view]');
    if (!btn) return;
    switchView(btn.dataset.view);
  });

  $('#refresh-btn').addEventListener('click', () => load());

  // dashboard picks tabs
  $('#tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    state.activeTab = btn.dataset.tab;
    renderTabs();
    renderPicks();
    grantXp(1, 'Changed tab');
  });

  $('#filter-search').addEventListener('input', (e) => { state.filters.q = e.target.value; renderTable(); });
  $('#filter-pos').addEventListener('change', (e) => { state.filters.pos = e.target.value; renderTable(); });
  $('#filter-team').addEventListener('change', (e) => { state.filters.team = e.target.value; renderTable(); });
  const priceRange = $('#filter-price');
  const priceLabel = $('#filter-price-label');
  priceRange.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    state.filters.maxPrice = v;
    priceLabel.textContent = v >= 16 ? 'Any' : `£${v.toFixed(1)}m`;
    renderTable();
  });
  $('#filter-reset').addEventListener('click', () => {
    state.filters = { q: '', pos: 'all', team: 'all', maxPrice: 16 };
    $('#filter-search').value = '';
    $('#filter-pos').value = 'all';
    $('#filter-team').value = 'all';
    priceRange.value = 16;
    priceLabel.textContent = 'Any';
    renderTable();
  });

  document.querySelector('#player-table thead').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (!th) return;
    const key = th.dataset.sort;
    if (state.sort.key === key) state.sort.dir = state.sort.dir === -1 ? 1 : -1;
    else { state.sort.key = key; state.sort.dir = -1; }
    renderTable();
  });

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-player]');
    if (el) openModal(Number(el.dataset.player));
  });

  $('#modal-close').addEventListener('click', closeModal);
  $('#modal-backdrop').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const card = e.target.closest('.pick-card');
      if (card) openModal(Number(card.dataset.player));
    }
  });

  // draft events
  const formSel = $('#draft-formation');
  if (formSel) formSel.addEventListener('change', (e) => {
    state.draft.formation = e.target.value;
    renderDraft();
    grantXp(2, 'Changed formation');
  });
  const af = $('#draft-autofill');
  if (af) af.addEventListener('click', () => autoFillDraft());
  const cl = $('#draft-clear');
  if (cl) cl.addEventListener('click', () => { clearDraft(); toast('Squad cleared', 'info'); });

  const ds = $('#draft-search');
  if (ds) ds.addEventListener('input', (e) => { state.draftFilters.q = e.target.value; renderDraftPool(); });
  const dp = $('#draft-pos');
  if (dp) dp.addEventListener('change', (e) => { state.draftFilters.pos = e.target.value; renderDraftPool(); });
  const dsort = $('#draft-sort');
  if (dsort) dsort.addEventListener('change', (e) => { state.draftFilters.sort = e.target.value; renderDraftPool(); });

  // stats tabs
  const statsTabs = $('#stats-tabs');
  if (statsTabs) statsTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-stat]');
    if (!btn) return;
    state.statsTab = btn.dataset.stat;
    renderStats();
    grantXp(1, 'Changed stat');
  });

  // fixture team select
  const ft = $('#fixture-team');
  if (ft) ft.addEventListener('change', (e) => {
    state.fixtureTeam = e.target.value;
    renderTeamFixtureDetail();
  });
}

document.addEventListener('DOMContentLoaded', () => {
  wireEvents();
  initCursor();
  window.addEventListener('hashchange', () => {
    const v = (location.hash || '').replace(/^#/, '');
    if (v && v !== state.view) switchView(v);
  });
  load().then(() => {
    const v = (location.hash || '').replace(/^#/, '');
    if (v && v !== state.view) switchView(v);
  });
});

// scout badge: count player-card opens
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-player]');
  if (el) {
    state.scoutCount++;
    if (state.scoutCount >= 5) unlockBadge('scout', 'Scout', 'Inspected 5 players');
  }
});
