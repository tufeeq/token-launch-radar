// Token Launch Radar dashboard: renders window.RADAR (written by main.ts from the sealed
// snapshot), filters/sorts the board, shows a per-protocol detail view with the valuation
// breakdown and farm plan, and re-prices the board live from the model sandbox sliders.
'use strict';
const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const fmtUsd = (n) => '$' + Math.round(n).toLocaleString('en-US');
const fmtShort = (n) => n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : fmtUsd(n);
const fmtPct = (n) => n === null || n === undefined ? '—' : (n >= 0 ? '+' : '') + n.toFixed(1) + '%';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  rows: R.rows.map((r) => ({ ...r })),
  selected: null,
  sandbox: {
    growth_weight: R.constants.growth_weight,
    maturity_floor: R.constants.maturity_floor,
    multiple_cap: R.constants.multiple_cap,
  },
};

// Re-price one row under sandbox constants, from the row's own snapshot figures and peer data.
function reprice(row) {
  const c = R.constants;
  const s = state.sandbox;
  const mult = Math.min(s.multiple_cap, Math.max(c.multiple_floor, row.model.peer_multiple));
  const growth = Math.min(c.growth_cap_pct, Math.max(c.growth_floor_pct, row.change_7d ?? 0));
  const momentum = 1 + (growth / 100) * s.growth_weight;
  const age = row.age_days ?? c.unknown_age_days;
  const maturity = s.maturity_floor + (Math.min(Math.max(age, 0), c.maturity_days) / c.maturity_days) * (1 - s.maturity_floor);
  const breadth = 1 + c.breadth_per_chain * Math.min(Math.max(row.chains.length - 1, 0), c.breadth_max_chains);
  const implied = Math.max(1, Math.round(row.tvl_usd * mult * momentum * maturity * breadth));
  const bandRatio = row.implied_value_usd > 0 ? implied / row.implied_value_usd : 1;
  return {
    ...row,
    implied_value_usd: implied,
    implied_low_usd: Math.max(1, Math.round(row.implied_low_usd * bandRatio)),
    implied_high_usd: Math.max(1, Math.round(row.implied_high_usd * bandRatio)),
    model: { ...row.model, peer_multiple: mult, momentum_factor: momentum, maturity_factor: maturity, breadth_factor: breadth },
  };
}

function applySandbox() {
  state.rows = R.rows.map(reprice).sort((a, b) => b.implied_value_usd - a.implied_value_usd);
  state.rows.forEach((r, i) => { r.rank = i + 1; });
  render();
}

function filtered() {
  const q = $('q').value.trim().toLowerCase();
  const cat = $('cat').value;
  const chain = $('chain').value;
  const minScore = Number($('score').value);
  const watchOnly = $('watchOnly').checked;
  let rows = state.rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
    (!cat || r.category === cat) &&
    (!chain || r.chains.includes(chain)) &&
    r.launch_score >= minScore &&
    (!watchOnly || r.on_watchlist));
  const sort = $('sort').value;
  const by = {
    rank: (a, b) => a.rank - b.rank,
    score: (a, b) => b.launch_score - a.launch_score || a.rank - b.rank,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd,
    growth: (a, b) => (b.change_7d ?? -999) - (a.change_7d ?? -999),
    age: (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1),
  }[sort];
  return rows.sort(by);
}

function scoreClass(s) { return s >= 65 ? 'hi' : s >= 45 ? 'mid' : 'lo'; }

function render() {
  const rows = filtered();
  const maxImplied = Math.max(...state.rows.map((r) => r.implied_value_usd), 1);
  $('count').textContent = `Showing ${rows.length} of ${state.rows.length} ranked protocols · snapshot as of ${R.as_of} · model ${R.model_version}`;
  $('empty').hidden = rows.length > 0;
  $('rows').innerHTML = rows.map((r) => `
    <tr data-slug="${esc(r.slug)}" class="${state.selected === r.slug ? 'sel' : ''}" tabindex="0">
      <td>${r.rank}</td>
      <td><span class="pname">${esc(r.name)}</span><span class="pslug">${esc(r.slug)}${r.on_watchlist ? ' · watchlist' : ' · early'}</span></td>
      <td>${esc(r.category ?? '—')}</td>
      <td class="num">${fmtShort(r.tvl_usd)}</td>
      <td class="num ${r.change_7d !== null && r.change_7d < 0 ? 'neg' : 'pos'}">${fmtPct(r.change_7d)}</td>
      <td class="num"><strong>${fmtShort(r.implied_value_usd)}</strong></td>
      <td><div class="bar"><i style="width:${Math.max(2, (r.implied_value_usd / maxImplied) * 100)}%"></i></div><span class="band">${fmtShort(r.implied_low_usd)} – ${fmtShort(r.implied_high_usd)}</span></td>
      <td class="num"><span class="score ${scoreClass(r.launch_score)}">${r.launch_score}</span></td>
      <td><span class="conf ${r.confidence}">${r.confidence}</span></td>
    </tr>`).join('');
  for (const tr of document.querySelectorAll('#rows tr')) {
    tr.addEventListener('click', () => select(tr.dataset.slug));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') select(tr.dataset.slug); });
  }
  if (state.selected) renderDetail(state.rows.find((r) => r.slug === state.selected));
}

function factorBar(label, value, max) {
  const pct = Math.min(100, Math.max(2, (value / max) * 100));
  return `<div class="factor"><span>${label}</span><div class="bar"><i style="width:${pct}%"></i></div><span>${value.toFixed(2)}×</span></div>`;
}

function renderDetail(r) {
  if (!r) return;
  const comp = R.comps.find((c) => c.category === r.category);
  const peerNote = r.model.peer_source === 'category'
    ? `${r.model.peer_count} launched peers in ${esc(r.category ?? 'this category')}`
    : r.model.peer_source === 'blended'
      ? `${r.model.peer_count} category peers, shrunk toward the global median`
      : 'no launched peers in category; global median used';
  $('detail').innerHTML = `
    <p class="kicker">RANK #${r.rank} · ${r.on_watchlist ? 'WATCHLIST' : 'EARLY RADAR'}</p>
    <h2>${esc(r.name)}</h2>
    <p>${r.chains.map((c) => `<span class="tag">${esc(c)}</span>`).join('')}<span class="tag">${esc(r.category ?? 'Uncategorized')}</span></p>
    <dl class="kv">
      <dt>Implied launch value</dt><dd><strong>${fmtUsd(r.implied_value_usd)}</strong></dd>
      <dt>Value band (p25–p75 peers)</dt><dd>${fmtShort(r.implied_low_usd)} – ${fmtShort(r.implied_high_usd)}</dd>
      <dt>TVL (snapshot)</dt><dd>${fmtUsd(r.tvl_usd)}</dd>
      <dt>7-day TVL change</dt><dd>${fmtPct(r.change_7d)}</dd>
      <dt>Tracked since</dt><dd>${esc(r.listed_at ?? 'not recorded')}${r.age_days !== null ? ` (${r.age_days} days)` : ''}</dd>
      <dt>Launch score</dt><dd>${r.launch_score} / 100</dd>
      <dt>Confidence</dt><dd>${r.confidence}</dd>
    </dl>
    <h3>Valuation breakdown</h3>
    ${factorBar('Peer multiple', r.model.peer_multiple, 3)}
    ${factorBar('Momentum', r.model.momentum_factor, 1.4)}
    ${factorBar('Maturity', r.model.maturity_factor, 1)}
    ${factorBar('Breadth', r.model.breadth_factor, 1.1)}
    <p class="mini">TVL ${fmtShort(r.tvl_usd)} × ${r.model.peer_multiple.toFixed(2)}× peers (${peerNote}) × ${r.model.momentum_factor.toFixed(2)} momentum × ${r.model.maturity_factor.toFixed(2)} maturity × ${r.model.breadth_factor.toFixed(2)} breadth = <strong>${fmtUsd(r.implied_value_usd)}</strong>.${comp ? ` Category peers price at ${comp.p25_multiple.toFixed(2)}×–${comp.p75_multiple.toFixed(2)}× (median ${comp.median_multiple.toFixed(2)}×, ${comp.peers} protocols).` : ''}</p>
    <h3>Farm plan</h3>
    <ol class="steps">${r.farm_steps.map((s, i) => `<li><label><input type="checkbox" data-step="${i}">${esc(s)}</label></li>`).join('')}</ol>
    <p class="risk">Reality check: ${esc(r.name)} records no token in this snapshot. It may launch one, launch none, or reward activity in a way nobody can predict today. Farm only with funds you can afford to lose, and treat every figure here as an estimate.</p>`;
}

function select(slug) {
  state.selected = slug;
  render();
  if (window.innerWidth <= 980) $('detail').scrollIntoView({ behavior: 'smooth' });
}

function renderStatic() {
  const totalImplied = state.rows.reduce((a, r) => a + r.implied_value_usd, 0);
  const top = state.rows[0];
  $('stats').innerHTML = [
    [`${R.board_size}`, 'protocols ranked'],
    [`${R.watchlist_size}`, 'watchlist covered'],
    [`${R.early_size}`, 'early finds below floor'],
    [`${R.pretoken_size} / ${R.universe_size}`, 'pre-token in snapshot'],
    [fmtShort(totalImplied), 'combined implied value'],
    [`#1 ${esc(top.name)}`, fmtShort(top.implied_value_usd) + ' implied'],
  ].map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join('');

  const cats = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  $('chain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');

  $('comps').innerHTML = `<table class="mini"><thead><tr><th>Category</th><th class="num">Live peers</th><th class="num">Median ×TVL</th><th class="num">p25</th><th class="num">p75</th></tr></thead><tbody>${
    R.comps.map((c) => `<tr><td>${esc(c.category)}</td><td class="num">${c.peers}</td><td class="num">${c.median_multiple.toFixed(2)}×</td><td class="num">${c.p25_multiple.toFixed(2)}×</td><td class="num">${c.p75_multiple.toFixed(2)}×</td></tr>`).join('')
  }</tbody></table><p class="mini">Global median across all launched protocols: ${R.global_median_multiple.toFixed(2)}× TVL.</p>`;

  $('live').innerHTML = `<table class="mini"><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">×TVL</th><th class="num">7d</th></tr></thead><tbody>${
    R.live.map((l) => `<tr><td>${esc(l.name)}</td><td>${esc(l.category ?? '—')}</td><td class="num">${fmtShort(l.tvl_usd)}</td><td class="num">${fmtShort(l.mcap_usd)}</td><td class="num">${l.multiple.toFixed(2)}×</td><td class="num">${fmtPct(l.change_7d)}</td></tr>`).join('')
  }</tbody></table>`;

  $('foot').textContent = `Data: sealed DefiLlama snapshot as of ${R.as_of} (${R.source}). Watchlist floor ${fmtUsd(R.floor_usd)} TVL. Model ${R.model_version}: peer-comp pricing with momentum, maturity and breadth factors. Board generated by main.ts; this page renders offline from data.js.`;
}

function exportCsv() {
  const rows = filtered();
  const head = 'rank,slug,name,category,chains,tvl_usd,change_7d,implied_value_usd,implied_low_usd,implied_high_usd,launch_score,confidence,on_watchlist';
  const lines = rows.map((r) => [r.rank, r.slug, `"${r.name.replace(/"/g, '""')}"`, r.category ?? '', `"${r.chains.join(';')}"`, r.tvl_usd, r.change_7d ?? '', r.implied_value_usd, r.implied_low_usd, r.implied_high_usd, r.launch_score, r.confidence, r.on_watchlist].join(','));
  const blob = new Blob([[head, ...lines].join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'token-launch-radar.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

function sandboxLabels() {
  $('gwVal').textContent = state.sandbox.growth_weight.toFixed(2);
  $('mfVal').textContent = state.sandbox.maturity_floor.toFixed(2);
  $('mcVal').textContent = state.sandbox.multiple_cap.toFixed(2) + '×';
}

for (const id of ['q', 'cat', 'chain', 'sort']) $(id).addEventListener('input', render);
$('score').addEventListener('input', () => { $('scoreVal').textContent = $('score').value; render(); });
$('watchOnly').addEventListener('change', render);
$('reset').addEventListener('click', () => {
  $('q').value = ''; $('cat').value = ''; $('chain').value = ''; $('score').value = 0;
  $('scoreVal').textContent = '0'; $('watchOnly').checked = false; $('sort').value = 'rank'; render();
});
$('csv').addEventListener('click', exportCsv);
$('gw').value = state.sandbox.growth_weight;
$('mf').value = state.sandbox.maturity_floor;
$('mc').value = state.sandbox.multiple_cap;
for (const [id, key] of [['gw', 'growth_weight'], ['mf', 'maturity_floor'], ['mc', 'multiple_cap']]) {
  $(id).addEventListener('input', () => { state.sandbox[key] = Number($(id).value); sandboxLabels(); applySandbox(); });
}
$('sandboxReset').addEventListener('click', () => {
  state.sandbox = { growth_weight: R.constants.growth_weight, maturity_floor: R.constants.maturity_floor, multiple_cap: R.constants.multiple_cap };
  $('gw').value = state.sandbox.growth_weight; $('mf').value = state.sandbox.maturity_floor; $('mc').value = state.sandbox.multiple_cap;
  sandboxLabels(); applySandbox();
});

// Deep links: ?slug= selects a protocol, ?cat=&chain=&score=&watch=1&q=&sort= preset filters.
const params = new URLSearchParams(location.search);
renderStatic();
sandboxLabels();
if (params.get('q')) $('q').value = params.get('q');
if (params.get('cat')) $('cat').value = params.get('cat');
if (params.get('chain')) $('chain').value = params.get('chain');
if (params.get('score')) { $('score').value = params.get('score'); $('scoreVal').textContent = params.get('score'); }
if (params.get('watch')) $('watchOnly').checked = true;
if (params.get('sort')) $('sort').value = params.get('sort');
render();
const wantSlug = params.get('slug');
if (wantSlug && state.rows.some((r) => r.slug === wantSlug)) select(wantSlug);
else if (state.rows[0]) select(state.rows[0].slug);
if (params.get('focus') === 'detail') $('detail').scrollIntoView();
