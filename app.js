'use strict';

const POS = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
const POS_CLASS = { GK: 'pos-gk', DEF: 'pos-def', MID: 'pos-mid', FWD: 'pos-fwd' };
const NEXT_FIXTURES = 5;
const XI_BUDGET = 83.0;
const XI_FORMATION = { GK: 1, DEF: 4, MID: 4, FWD: 2 };

const state = {
  teams: [],
  teamById: {},
  players: [],
  playerMap: new Map(),
  nextGw: null,
  currentGw: null,
  nextDeadline: null,
  gamesPlayed: 0,
  tabs: [],
  activeTab: 'value',
  sort: { key: 'value', dir: -1 },
  filters: { q: '', pos: 'all', team: 'all', maxPrice: 16 },
  xi: null,
  updatedAt: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPrice = (p) => `£${p.toFixed(1)}m`;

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
  } catch (err) {
    console.error('FPL load failed:', err);
    showError(err);
  }
}

function applyModel(boot, fixtures) {
  const teams = boot.teams.map((t) => ({
    id: t.id,
    short: t.short_name,
    name: t.name,
    attackHome: t.strength_attack_home,
    attackAway: t.strength_attack_away,
    defenceHome: t.strength_defence_home,
    defenceAway: t.strength_defence_away,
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
      id: p.id,
      name: p.web_name || p.known_name || `${p.first_name} ${p.second_name}`,
      fullName: `${p.first_name} ${p.second_name}`,
      teamId: p.team,
      team: team.short,
      teamName: team.name,
      posId: p.element_type,
      pos: POS[p.element_type] || '?',
      price,
      totalPoints: num(p.total_points),
      eventPoints: num(p.event_points),
      form, ppg, ep,
      ownership: num(p.selected_by_percent),
      minutes, starts: num(p.starts),
      goals: num(p.goals_scored),
      assists: num(p.assists),
      xg: num(p.expected_goals),
      xa: num(p.expected_assists),
      xgi: num(p.expected_goal_involvements),
      ict: num(p.ict_index), ict90,
      bonus: num(p.bonus),
      cleanSheets: num(p.clean_sheets),
      saves: num(p.saves),
      goalsConceded: num(p.goals_conceded),
      defContrib: num(p.defensive_contribution),
      bps: num(p.bps),
      status: p.status, avail, news: p.news || '', chance,
      fixtures: team.fixtures,
      avgDiff3: team.avgDiff3,
      avgDiff5: team.avgDiff5,
      proj, value,
      ppm: price > 0 ? num(p.total_points) / price : 0,
      valueForm: num(p.value_form),
      costChange: num(p.cost_change_event),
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
    <div class="kpi">
      <span class="kpi-label">${k.label}</span>
      <span class="kpi-value">${k.value}</span>
      <span class="kpi-sub">${k.sub}</span>
    </div>
  `).join('');
}

function renderTabs() {
  const tabs = state.tabs;
  $('#tabs').innerHTML = tabs.map((t) => `
    <button class="tab ${t.id === state.activeTab ? 'active' : ''}" data-tab="${t.id}" type="button">${t.label}</button>
  `).join('');
}

function renderPicks() {
  const active = state.tabs.find((t) => t.id === state.activeTab) || state.tabs[0];
  if (!active) return;
  const list = active.pool.slice(0, 6);
  const barMax = Math.max(...list.map((p) => active.bar(p)), 0.001);
  $('#picks-sub').textContent = `${list.length} players · ${active.hint}`;
  $('#pick-cards').innerHTML = list.map((p) => {
    const pct = Math.round((active.bar(p) / barMax) * 100);
    return `
      <article class="pick-card" data-player="${p.id}" tabindex="0">
        <div class="pick-top">
          <span class="pos ${POS_CLASS[p.pos]}">${p.pos}</span>
          <span class="pick-team">${esc(p.team)}</span>
          <span class="pick-price">${fmtPrice(p.price)}</span>
        </div>
        <h3>${esc(p.name)}</h3>
        <div class="pick-metric"><strong>${active.metric(p)}</strong></div>
        <div class="bar"><span style="width:${pct}%"></span></div>
        <div class="pick-stats">
          <div><span>Proj</span><b>${p.proj.toFixed(1)}</b></div>
          <div><span>Form</span><b>${p.form.toFixed(1)}</b></div>
          <div><span>PPG</span><b>${p.ppg.toFixed(1)}</b></div>
          <div><span>Own</span><b>${p.ownership.toFixed(0)}%</b></div>
        </div>
        <div class="fixture-row">${fixtureBadges(p.fixtures, true)}</div>
        <p class="pick-why">${pickReason(p)}</p>
      </article>
    `;
  }).join('');
}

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
  tbody.innerHTML = rows.map((p) => `
    <tr data-player="${p.id}" class="${p.avail ? '' : 'unavail'}">
      <td class="col-player"><b>${esc(p.name)}</b><span class="team-tag">${esc(p.team)}${p.avail ? '' : ' ⚠'}</span></td>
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

  // header sort indicators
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
  const yTicks = [];
  for (let v = 0; v <= yMax; v += Math.max(20, yMax / 6 > 0 ? Math.round(yMax / 6 / 10) * 10 || 20 : 20)) yTicks.push(v);
  // ensure sensible y ticks
  const yStep = yMax >= 200 ? 50 : (yMax >= 100 ? 20 : 10);
  const yTickVals = [];
  for (let v = 0; v <= yMax; v += yStep) yTickVals.push(v);

  let html = '';
  // grid lines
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
  // axes
  html += `<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${H - pad.b}" stroke="rgba(148,163,184,0.35)" />`;
  html += `<line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="rgba(148,163,184,0.35)" />`;
  // axis titles
  html += `<text x="${W / 2}" y="${H - 6}" text-anchor="middle" fill="#94a3b8" font-size="11">Price</text>`;
  html += `<text x="14" y="${H / 2}" text-anchor="middle" fill="#94a3b8" font-size="11" transform="rotate(-90 14 ${H / 2})">Season points</text>`;

  // dots (sorted so high points on top)
  const ordered = [...pts].sort((a, b) => a.totalPoints - b.totalPoints);
  ordered.forEach((p) => {
    const x = xScale(p.price);
    const y = yScale(p.totalPoints);
    html += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="${color(p)}" fill-opacity="0.72" stroke="rgba(0,0,0,0.25)" stroke-width="0.5" data-player="${p.id}" style="cursor:pointer" />`;
  });

  svg.innerHTML = html;

  // legend
  const counts = {};
  pts.forEach((p) => { counts[p.pos] = (counts[p.pos] || 0) + 1; });
  $('#scatter-legend').innerHTML = Object.keys(POS).map((k) => POS[k]).map((pos) => `
    <span class="legend-item"><span class="legend-dot" style="background:var(${pos === 'GK' ? '--gk' : pos === 'DEF' ? '--def' : pos === 'MID' ? '--mid' : '--fwd'})"></span>${pos} <span style="opacity:.6">(${counts[pos] || 0})</span></span>
  `).join('');

  // tooltip handlers (re-bind)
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

function hideTooltip() {
  $('#chart-tooltip').classList.add('hidden');
}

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
      <span class="pos ${POS_CLASS[p.pos]}">${p.pos}</span>
      <div>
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
}

function wireEvents() {
  $('#refresh-btn').addEventListener('click', () => load());

  $('#tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    state.activeTab = btn.dataset.tab;
    renderTabs();
    renderPicks();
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

  // keyboard support for pick cards
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const card = e.target.closest('.pick-card');
      if (card) openModal(Number(card.dataset.player));
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  wireEvents();
  load();
});
