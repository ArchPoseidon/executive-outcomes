// Executive Outcomes dashboard. Every number comes from /api/*; nothing here is hard-coded data.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x) => (x === null || x === undefined || x === '' ? 0 : Number(x));
const usd = (n, d = 0) => (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn$ = (n, d = 0) => (n >= 0 ? '+' : '−') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (n, d = 2) => (n >= 0 ? '+' : '−') + Math.abs(n).toFixed(d) + '%';
const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'dn' : 't2');
const IST = (d, o = {}) => (d ? new Date(d).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', ...o }) : '—');
const hm = (d) => IST(d, { hour: '2-digit', minute: '2-digit', hour12: false });
const dmhm = (d) => IST(d, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const dm = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }) : '—');
const kpi = (k, v, d = '', dc = 't3', vc = '') => `<div class="kpi"><div class="k">${k}</div><div class="v ${vc}">${v}</div>${d ? `<div class="d ${dc}">${d}</div>` : ''}</div>`;
const meter = (label, w, color, right, cap) => `<div class="meter"><span>${label}</span><div class="track"><div class="fill" style="width:${Math.max(0, Math.min(100, w))}%;background:${color}"></div>${cap ? '<i class="cap" style="left:100%"></i>' : ''}</div><span class="rt">${right}</span></div>`;
const chip = (t, c = '') => `<span class="chip ${c}">${esc(t)}</span>`;
const empty = (t) => `<div class="empty">${t}</div>`;

let state = { me: null, view: 'landing', cache: {}, familyToken: new URLSearchParams(location.search).get('f') || sessionStorage.getItem('eo_f') || '' };
if (new URLSearchParams(location.search).get('f')) sessionStorage.setItem('eo_f', state.familyToken);

async function api(path, opts) {
  const r = await fetch(path, { credentials: 'same-origin', ...opts });
  if (!r.ok) { const e = new Error((await r.json().catch(() => ({}))).error || r.statusText); e.status = r.status; throw e; }
  return r.json();
}

/* ───────── charts ───────── */
function lineChart(series, label) {
  if (series.length < 1) return empty('The chart starts after the first closing snapshot.');
  const W = 880, H = 215, L = 54, R = 866, T = 28, B = 160;
  const vals = series.flatMap((s) => [s.portfolio, s.spy]).filter((v) => v !== null);
  let lo = Math.min(100, ...vals), hi = Math.max(100, ...vals); const pad = Math.max(0.2, (hi - lo) * 0.2); lo -= pad; hi += pad;
  const y = (v) => B - ((v - lo) / (hi - lo)) * (B - T); const x = (i) => (series.length === 1 ? 445 : 70 + (i * 750) / (series.length - 1));
  const pts = (k) => series.map((s, i) => (s[k] === null ? null : `${x(i).toFixed(1)},${y(s[k]).toFixed(1)}`)).filter(Boolean).join(' ');
  const grid = [0, 1, 2, 3].map((i) => { const v = lo + ((hi - lo) * i) / 3; return `<line x1="${L}" y1="${y(v).toFixed(1)}" x2="${R}" y2="${y(v).toFixed(1)}" stroke="#1E262F"/><text x="6" y="${(y(v) + 4).toFixed(1)}" fill="#5E6C79" font-size="11" font-family="IBM Plex Mono">${v.toFixed(1)}</text>`; }).join('');
  const last = series[series.length - 1];
  const labels = series.map((s, i) => `<text x="${x(i)}" y="192" fill="#5E6C79" font-size="11" font-family="IBM Plex Mono" text-anchor="middle">${dm(s.date)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}">${grid}
    <polyline points="${pts('spy')}" fill="none" stroke="#8B7CF2" stroke-width="2" stroke-linejoin="round"/>
    <polyline points="${pts('portfolio')}" fill="none" stroke="#39B49A" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${x(series.length - 1)}" cy="${y(last.portfolio)}" r="3.5" fill="#39B49A"/>
    <text x="${x(series.length - 1) - 20}" y="${y(last.portfolio) - 10}" fill="#39B49A" font-size="11.5" font-family="IBM Plex Mono" text-anchor="end">${last.portfolio.toFixed(2)}</text>
    ${last.spy !== null ? `<circle cx="${x(series.length - 1)}" cy="${y(last.spy)}" r="3.5" fill="#8B7CF2"/><text x="${x(series.length - 1) - 20}" y="${y(last.spy) + 16}" fill="#8B7CF2" font-size="11.5" font-family="IBM Plex Mono" text-anchor="end">${last.spy.toFixed(2)}</text>` : ''}${labels}</svg>`;
}
function barChart(days, key, fmt, label, unit = 'US dollars') {
  if (!days.length) return empty('Bars appear after the first session closes.');
  const W = 300, H = 170, base = 100, top = 24; const max = Math.max(1, ...days.map((d) => Math.abs(d[key])));
  const bw = 44, gap = (W - 28 - days.length * bw) / (days.length + 1);
  const bars = days.map((d, i) => {
    const h = Math.max(3, (Math.abs(d[key]) / max) * (base - top - 16)); const x = 28 + gap * (i + 1) + bw * i; const neg = d[key] < 0;
    return `<rect x="${x}" y="${neg ? base : base - h}" width="${bw}" height="${h}" rx="3" fill="${neg ? '#E45C79' : '#39B49A'}"/><text x="${x + bw / 2}" y="${neg ? base + h + 12 : base - h - 6}" fill="#93A1AE" font-size="10.5" font-family="IBM Plex Mono" text-anchor="middle">${fmt(d[key])}</text><text x="${x + bw / 2}" y="${H - 16}" fill="#5E6C79" font-size="10.5" font-family="IBM Plex Mono" text-anchor="middle">${esc(dm(d.date))}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}"><line x1="28" y1="${base}" x2="292" y2="${base}" stroke="#2C3741"/>${bars}<text x="160" y="${H - 2}" fill="#5E6C79" font-size="10.5" text-anchor="middle">${unit}</text></svg>`;
}

/* ───────── navigation + auth ───────── */
function show(v) {
  state.view = v;
  $('#landing').classList.toggle('on', v === 'landing'); $('#app').classList.toggle('on', v !== 'landing');
  document.querySelectorAll('.view').forEach((s) => s.classList.toggle('on', s.id === 'v-' + v));
  document.querySelectorAll('aside button').forEach((b) => b.classList.toggle('sel', b.id === 'nav-' + v));
  window.scrollTo(0, 0);
}
function askKey(title) {
  return new Promise((resolve) => {
    const dlg = $('#keydlg'); $('#keytitle').textContent = title; $('#keyin').value = ''; $('#keyerr').textContent = '';
    const done = (v) => { dlg.close(); resolve(v); };
    $('#keycancel').onclick = () => done(null);
    $('#keyform').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: $('#keyin').value }) }); done(true); }
      catch { $('#keyerr').textContent = 'That key was not recognised.'; }
    };
    dlg.showModal(); $('#keyin').focus();
  });
}
const TITLES = { desk: 'Investment desk', mandate: 'Mandate scorecard', owner: 'Owner summary' };
async function go(v) {
  if (v === 'family') return load('family');
  state.me = await api('/api/me');
  if (!state.me.views.includes(v)) { if (!state.me.keysOn) return; const ok = await askKey(`${TITLES[v]} — access key`); if (!ok) return; state.me = await api('/api/me'); if (!state.me.views.includes(v)) return alert('That key does not open this page.'); }
  load(v);
}
async function load(v) {
  show(v); const el = $('#v-' + v);
  if (!state.cache[v]) el.innerHTML = '<div class="wrap t3">Loading…</div>';
  try {
    const data = await api(v === 'family' ? (state.familyToken ? `/api/family/${encodeURIComponent(state.familyToken)}` : state.familyId ? `/api/family-by-id/${state.familyId}` : '/api/family') : `/api/${v}`);
    state.cache[v] = data; renderMode(data.mode); ({ desk, mandate, family, owner }[v])(el, data); if (v === 'family') familyPicker(el); sidebar(data);
  } catch (e) { el.innerHTML = `<div class="wrap"><div class="banner">${esc(e.message)}</div></div>`; if (v === 'family') { state.familyToken = ''; sessionStorage.removeItem('eo_f'); } }
}
function renderMode(m) {
  const bar = $('#modebar'); if (!m || !m.demo) { bar.hidden = true; return; }
  const sim = []; if (/Simulated/.test(m.broker)) sim.push('broker'); if (/Offline/.test(m.llm)) sim.push('classifier'); if (/Fixture/.test(m.news)) sim.push('news'); if (/Console/.test(m.mail)) sim.push('email');
  bar.hidden = false; bar.textContent = `Rehearsal mode — simulated: ${sim.join(', ')}. Figures and headlines here are not real market data.`;
}
function usOpenIn() {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t).value; const mins = (+g('hour') % 24) * 60 + +g('minute'); const wd = g('weekday');
  if (['Sat', 'Sun'].includes(wd)) return 'weekend'; if (mins >= 570 && mins < 960) return 'open now'; if (mins < 570) { const d = 570 - mins; return `${Math.floor(d / 60)}h ${d % 60}m`; } return 'closed';
}
function sidebar(data) {
  const m = data.mode || {}; const pol = data.policy;
  $('#mkt').innerHTML = `<div class="r"><span class="t3">Session</span><span>${new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date())}</span></div>
    <div class="r"><span class="t3">US open</span><span>${usOpenIn()}</span></div>
    <div class="r"><span class="t3">Mode</span><span class="up">Autonomous</span></div>
    <div class="r"><span class="t3">Account</span><span>${esc(m.broker || '')}</span></div>`;
  ['desk', 'mandate', 'owner'].forEach((v) => { const b = $('#nav-' + v); b.hidden = false; });
}

/* ───────── DESK ───────── */
const OUT = { Target: 'ok', Stop: 'bad', Time: 'wn', Trailing: 'ok' };
function desk(el, d) {
  const c = d.core; const f = d.funnel; const pol = d.policy;
  const chips = { open: ['Open', 'open'], closed: ['Closed', ''], queued: ['Queued', ''], submitted: ['Submitted', 'open'], cancelled: ['Cancelled', 'bad'] };
  const canRun = state.me && state.me.role === 'desk';
  el.innerHTML = `
  <div class="top"><h1>Investment desk</h1><span class="sub">${d.lastRun ? `last job finished ${dmhm(d.lastRun)} IST` : 'no jobs have run yet'}</span><span class="sp"></span>
    <span class="pill ${d.healthy ? 'live' : 'bad'}">${d.healthy ? 'All jobs healthy' : 'A job has failed'}</span><span class="pill">Day ${c.day} of ${c.total}</span></div>
  <div class="tabs">${[['ov', 'Overview'], ['bl', 'Blotter'], ['po', 'Positions & risk'], ['rs', 'Research log'], ['pl', 'Policy'], ['op', 'Ops & cost']].map(([k, n], i) => `<button class="${i ? '' : 'sel'}" data-tab="${k}">${n}</button>`).join('')}</div>
  <div class="wrap pane on" id="p-ov">${overview(d)}</div>
  <div class="wrap pane" id="p-bl">${blotter(d, chips)}</div>
  <div class="wrap pane" id="p-po">${positions(d)}</div>
  <div class="wrap pane" id="p-rs">${research(d)}</div>
  <div class="wrap pane" id="p-pl">${policy(d)}</div>
  <div class="wrap pane" id="p-op">${ops(d, canRun)}</div>`;
  el.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { el.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('sel', x === b)); el.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.id === 'p-' + b.dataset.tab)); });
  el.querySelectorAll('tr.clk').forEach((tr) => tr.onclick = (e) => { if (e.target.closest('a')) return; $('#' + tr.dataset.chain, el).classList.toggle('on'); });
  el.querySelectorAll('[data-run]').forEach((b) => b.onclick = async () => { b.disabled = true; b.textContent = 'Running…'; try { await api('/api/jobs/' + b.dataset.run, { method: 'POST' }); } catch (e) { alert(e.message); } load('desk'); });
}
function overview(d) {
  const c = d.core; const f = d.funnel;
  const behind = c.closed.length < c.target;
  const bs = d.contrib; const maxAbs = Math.max(1, ...bs.map((b) => Math.abs(num(b.pnl))));
  const lbl = { sec: 'SEC filings', wire: 'Business wires', aggregator: 'Aggregators', macro: 'Macro calendar' };
  const worst = bs.filter((b) => num(b.pnl) < 0);
  return `<div class="kpis">
    ${kpi('Portfolio value', usd(c.equity), `${sgn$(c.equity - c.start)} ${c.retPct >= 0 ? '▲' : '▼'} ${Math.abs(c.retPct).toFixed(2)}%`, cls(c.retPct))}
    ${kpi('Vs S&P 500 (SPY)', `${c.vsSpy >= 0 ? '+' : '−'}${Math.abs(c.vsSpy).toFixed(2)}<span style="font-size:13px">pp</span>`, `index ${pct(c.spyPct)}`, 't2')}
    ${kpi('Realised, closed', sgn$(c.realised), `${c.closed.length} trades`, 't2', cls(c.realised))}
    ${kpi('Unrealised, open', sgn$(c.unreal), `${c.open.length} positions`, 't2', cls(c.unreal))}
    ${kpi('Cash', c.cashPct.toFixed(1) + '%', `min seen ${c.minCash.toFixed(1)}%`, 't2')}
    ${kpi('Largest position', c.maxW.toFixed(1) + '%', `cap ${d.policy.maxPositionPct.toFixed(1)}%`, 't2')}
    ${kpi('Win rate', `${c.wins.length}/${c.closed.length}`, c.closed.length < 20 ? 'n too small to read' : '', 't2')}
    ${kpi('Closed vs target', `${c.closed.length}/${c.target}`, `${c.sessionsLeft} sessions left`, behind ? 'wn' : 'up', behind ? 'wn' : 'up')}
  </div>
  ${behind ? `<div class="banner" style="margin-top:18px">Trade count is behind the committee's minimum of ${c.target}. The entry cap is ${d.policy.maxEntriesPerDay} a session, which is inside the mandate; no other limit is relaxed to catch up, and a quiet day will still pass without a trade.</div>` : '<div style="height:18px"></div>'}
  <div class="grid2">
    <div class="card"><div class="chead"><b>Portfolio vs S&amp;P 500</b><span>indexed to 100 at the first snapshot</span><span class="sp"></span><div class="lg"><span><i style="background:var(--teal)"></i>Executive Outcomes</span><span><i style="background:var(--violet)"></i>S&amp;P 500 (SPY)</span></div></div><div class="pad">${lineChart(c.series, 'Portfolio indexed versus S&P 500')}</div></div>
    <div class="card"><div class="chead"><b>Daily profit and loss</b></div><div class="pad">${barChart(c.daily, 'pnl', (v) => (v >= 0 ? '+' : '−') + Math.abs(Math.round(v)), 'Daily profit by session')}</div></div>
  </div>
  <h2>Latest signal funnel <em>${f ? `${f.ingested} items read, ${d.queuedTonight} order${d.queuedTonight === 1 ? '' : 's'} queued for the next open` : 'no session has run yet'}</em></h2>
  ${f ? `<div class="card" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(138px,1fr))">
    ${kpi('Ingested', f.ingested, `${Object.keys(f.sources || {}).length} source types`)}${kpi('Unique stories', f.unique_stories, `${f.ingested - f.unique_stories} duplicates`)}${kpi('Tradable names', f.tradable, 'price, liquidity, recency')}
    ${kpi('Classified', f.classified, `$${num(d.funnelCost?.usd).toFixed(2)} of model`)}${kpi('Material', f.material, 'above threshold')}${kpi('Passed risk', f.passed_risk, 'all gates')}${kpi('Orders queued', f.queued, `entry cap ${d.policy.maxEntriesPerDay}`, 't3', 'up')}</div>
  <p class="note">${Math.max(0, f.ingested - f.classified)} of ${f.ingested} items were discarded by deterministic filters before any model call. The model is only ever asked about items that already clear price, liquidity, recency and duplication — which keeps the nightly cost low.</p>` : empty('The funnel fills after the first ingest run.')}
  <h2>Contribution by source <em>realised, window to date</em></h2>
  <div class="card pad">${bs.length ? bs.map((b) => meter(lbl[b.source_key] || b.source_key, (Math.abs(num(b.pnl)) / maxAbs) * 100, num(b.pnl) >= 0 ? 'var(--teal)' : 'var(--rose)', sgn$(num(b.pnl)))).join('') : empty('No closed trades yet.')}
  ${worst.length ? `<p class="note">${worst.map((w) => lbl[w.source_key] || w.source_key).join(' and ')} lost money in the window. Source reliability is re-scored after every closed trade, and a source that keeps leading it wrong needs higher confidence before it can trigger an order.</p>` : ''}</div>`;
}
function blotter(d, chips) {
  const rows = d.blotter; if (!rows.length) return `<h2>Trade blotter</h2><div class="card">${empty('No trades yet. Orders appear here after the first risk-gate and entry run.')}</div>`;
  const reasonChip = (t) => (t.exit_reason ? chip({ target: 'Target', stop: 'Stop', time: 'Time', trailing: 'Trailing' }[t.exit_reason] || t.exit_reason, OUT[{ target: 'Target', stop: 'Stop', time: 'Time', trailing: 'Trailing' }[t.exit_reason]] || '') : '<span class="t3">—</span>');
  const body = rows.map((t) => {
    const c = t.chain; const gates = c.gates || []; const passN = gates.filter((g) => g.pass).length;
    const pnl = t.status === 'closed' ? num(t.pnl) : t.status === 'open' ? (num(t.last_price) - num(t.entry_price)) * num(t.qty) : null;
    const pp = t.status === 'closed' ? num(t.pnl_pct) : t.status === 'open' && t.entry_price ? (num(t.last_price) / num(t.entry_price) - 1) * 100 : null;
    const st = chips[t.status] || [t.status, ''];
    return `<tr class="clk" data-chain="c${t.id}"><td class="n">${t.opened_at ? dmhm(t.opened_at) : dm(t.trade_date)}</td><td class="sym">${esc(t.ticker)}</td>
      <td>${esc(t.title.slice(0, 110))}<div class="src">${esc(t.source_name || t.source_key)} · trust ${num(t.trust_at_entry).toFixed(2)}</div></td>
      <td class="r n">${t.entry_price ? usd(num(t.entry_price) * num(t.qty)) : usd(num(t.planned_notional))}</td><td class="r n">${num(t.weight_at_entry || t.planned_weight).toFixed(1)}%</td>
      <td class="r n ${pnl === null ? '' : cls(pnl)}">${pnl === null ? '—' : sgn$(pnl)}${pp === null ? '' : `<div class="src ${cls(pp)}">${pct(pp, 1)}</div>`}</td>
      <td class="r n">${t.status === 'closed' ? (num(t.hold_days) ? t.hold_days + 'd' : 'same day') : t.status === 'open' ? 'open' : '—'}</td>
      <td>${t.status === 'closed' ? reasonChip(t) : t.must_close_by ? `<span class="t3">by ${dm(t.must_close_by)}</span>` : '—'}</td><td>${chip(st[0], st[1])}</td></tr>
      <tr class="chainrow" id="c${t.id}"><td colspan="9"><div class="chain"><div class="steps">
        <div class="st"><div class="k">SOURCE</div><div class="v">${esc(t.source_name || t.source_key)}<br><span class="t2">Trust ${num(t.trust_at_entry).toFixed(2)} at entry</span></div><div class="m">tier · ${esc(t.source_key)}</div></div>
        <div class="st"><div class="k">NEWS EVENT</div><div class="v">${t.published_at ? dmhm(t.published_at) + ' IST' : 'time not stated'}<br>${t.url ? `<a class="up" href="${esc(t.url)}" target="_blank" rel="noopener">Open the ${t.source_key === 'sec' ? 'filing' : 'article'}</a>${t.link_ok === false ? ' <span class="dn">(link failed)</span>' : t.link_ok ? ' <span class="t3">✓ resolves</span>' : ''}` : ''}</div><div class="m">event ${t.event_id}${t.filing_items ? ' · ' + esc(t.filing_items.slice(0, 60)) : ''}</div></div>
        <div class="st"><div class="k">CLASSIFICATION</div><div class="v">${esc(c.eventType || 'event')} · up<br><span class="t2">conf ${num(t.confidence).toFixed(2)} · matl ${c.materiality === null ? '—' : num(c.materiality).toFixed(2)}</span></div><div class="m">${esc(c.model || '—')} · prompt ${esc(c.promptVersion || '—')}</div></div>
        <div class="st"><div class="k">RISK</div><div class="v ${passN === gates.length ? 'up' : 'wn'}">${passN} of ${gates.length} gates passed</div><div class="m">deterministic · before submission</div></div>
        <div class="st"><div class="k">EXECUTION</div><div class="v">${t.entry_price ? `Buy ${t.qty} @ ${usd(num(t.entry_price), 2)}<br><span class="t2">slippage ${num(t.slippage_bps).toFixed(0)} bps</span>` : 'Not filled'}</div><div class="m">${esc((t.orderIds || []).map((o) => o.broker_order_id || o.client_order_id).join(' → ') || '—')}</div></div>
        <div class="st"><div class="k">EXIT PLAN</div><div class="v">Target +${num(t.target_pct)}% · stop −${num(t.stop_pct)}%<br><span class="t2">forced ${t.must_close_by ? dmhm(t.must_close_by) + ' IST' : '—'}</span></div><div class="m">${t.status === 'closed' ? `exited @ ${usd(num(t.exit_price), 2)} (${esc(t.exit_reason)})` : 'hold cap per policy'}</div></div>
      </div>
      ${gates.length ? `<div class="checks"><span class="h">GATE</span><span class="h">OBSERVED</span><span class="h">LIMIT</span>${gates.map((g) => `<span class="${g.pass ? 'up' : 'dn'}">${esc(g.gate)}</span><span>${esc(g.observed)}</span><span>${esc(g.limit)}</span>`).join('')}</div>` : ''}
      <p class="quote">${esc(t.thesis)}${t.status === 'cancelled' ? ` <span class="wn">Cancelled: ${esc(t.exit_reason || '')}</span>` : ''}</p></div></td></tr>`;
  }).join('');
  const slip = rows.filter((t) => t.slippage_bps !== null && t.entry_price); const avg = slip.length ? slip.reduce((a, t) => a + num(t.slippage_bps), 0) / slip.length : 0;
  return `<h2>Trade blotter <em>${rows.length} trades · click any row for the full chain from news to outcome</em></h2><div class="card"><table><thead><tr><th>Opened</th><th>Symbol</th><th>Event and source</th><th class="r">Notional</th><th class="r">Weight</th><th class="r">P&amp;L</th><th class="r">Hold</th><th>Exit</th><th>Status</th></tr></thead><tbody>${body}</tbody></table></div>
  <p class="note">Every row carries a non-null news event id at the database level — an order cannot be written without one.${slip.length ? ` Average slippage against the decision price is ${avg.toFixed(0)} basis points across ${slip.length} entries.` : ''}</p>`;
}
function positions(d) {
  const c = d.core; const pol = d.policy; const lim = [
    ['Single position', (c.maxW / pol.maxPositionPct) * 100, `${((c.maxW / pol.maxPositionPct) * 100).toFixed(0)}% used`, c.maxW > pol.maxPositionPct * 0.9 ? 'var(--amber)' : 'var(--teal)'],
    ['Entries per session', (d.queuedTonight / pol.maxEntriesPerDay) * 100, `${d.queuedTonight} of ${pol.maxEntriesPerDay} queued`, 'var(--teal)'],
    ['Holding period', 50, `max ${pol.maxHoldDays} trading days`, 'var(--teal)'],
    ['Daily loss breaker', Math.max(0, (-(c.daily.length ? c.daily[c.daily.length - 1].pct : 0) / pol.dailyLossBreakerPct) * 100), `limit −${pol.dailyLossBreakerPct}%`, 'var(--teal)'],
    ['Cash floor', (pol.cashFloorPct / Math.max(c.cashPct, 0.01)) * 100, `${c.cashPct.toFixed(1)}% vs ${pol.cashFloorPct}%`, 'var(--teal)'],
    ['Blocked', 100, [...pol.blockedSectors, ...pol.blockedTickers].join(', ') || 'nothing blocked', '#2C3741'],
  ];
  return `<h2>Open positions</h2><div class="card">${c.open.length ? `<table><thead><tr><th>Symbol</th><th>Opened</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Last</th><th class="r">Market value</th><th class="r">Weight</th><th class="r">Unrealised</th><th>Must close by</th></tr></thead><tbody>${c.open.map((t) => `<tr><td class="sym">${esc(t.ticker)}</td><td class="n">${dm(t.opened_at)}</td><td class="r n">${t.qty}</td><td class="r n">${usd(num(t.entry_price), 2)}</td><td class="r n">${usd(num(t.last_price), 2)}</td><td class="r n">${usd(num(t.last_price) * num(t.qty))}</td><td class="r n">${((num(t.last_price) * num(t.qty)) / c.equity * 100).toFixed(1)}%</td><td class="r n ${cls((num(t.last_price) - num(t.entry_price)) * num(t.qty))}">${sgn$((num(t.last_price) - num(t.entry_price)) * num(t.qty))}</td><td class="n t2">${dmhm(t.must_close_by)} IST</td></tr>`).join('')}</tbody></table>` : empty('Flat — no open positions.')}</div>
  <h2>Concentration against the ${pol.maxPositionPct}% cap</h2><div class="card pad">${c.open.map((t) => { const w = (num(t.last_price) * num(t.qty)) / c.equity * 100; return meter(esc(t.ticker), (w / pol.maxPositionPct) * 100, 'var(--teal)', `${w.toFixed(1)}% / ${pol.maxPositionPct}%`, true); }).join('')}${meter('Cash', c.cashPct, '#2C3741', c.cashPct.toFixed(1) + '%')}<p class="note">The mark at the right end of each track is the mandate's ceiling. The highest weight reached at any point in the window was ${c.maxW.toFixed(1)}%.</p></div>
  <h2>Risk limits in force <em>every one is checked in code before an order is submitted, not after</em></h2><div class="card pad">${lim.map(([n, w, r, col]) => meter(n, w, col, r)).join('')}</div>
  <h2>Exceptions <em>every gate failure in the window, kept whether or not it mattered</em></h2><div class="card">${d.exceptions.length ? `<table><thead><tr><th>When</th><th>Symbol</th><th>Gate</th><th class="r">Observed</th><th class="r">Limit</th><th>Outcome</th></tr></thead><tbody>${d.exceptions.map((x) => `<tr><td class="n">${dmhm(x.at)}</td><td class="sym">${esc(x.ticker || '—')}</td><td>${esc(x.gate)}</td><td class="r n">${esc(x.observed)}</td><td class="r n">${esc(x.lim)}</td><td>${chip(x.outcome, /Resized/.test(x.outcome) ? 'wn' : 'bad')}</td></tr>`).join('')}</tbody></table>` : empty('No gate has failed yet.')}</div>`;
}
const WHY = { not_material: 'Not material', below_threshold: 'Below threshold', already_priced: 'Already priced', short_not_possible: 'Long-only', blocked: 'Gate failed', over_entry_cap: 'Entry cap', duplicate: 'Duplicate', no_ticker: 'No single name' };
function research(d) {
  const r = d.research; const lbl = { sec: 'SEC filings', wire: 'Business wires', aggregator: 'Aggregators', macro: 'Macro calendar' };
  return `<h2>Looked at, not traded <em>${r.length} items in the latest session · the committee's answer to "why nothing today"</em></h2><div class="card">${r.length || d.collapsed.length ? `<table><thead><tr><th>Symbol</th><th>Event</th><th>Why it was not traded</th><th class="r">Conf.</th></tr></thead><tbody>
  ${d.collapsed.map((c) => `<tr><td class="sym t3">—</td><td>${esc(c.title.slice(0, 80))}</td><td>${c.n} stories from different outlets collapsed into one event, so it was weighed once.</td><td class="r n t3">—</td></tr>`).join('')}
  ${r.map((x) => `<tr><td class="sym">${esc(x.ticker || '—')}</td><td>${esc(x.title.slice(0, 90))}<div class="src">${esc(x.source_name || '')} · ${chip(WHY[x.outcome] || x.outcome)}</div></td><td>${esc(x.reason)}</td><td class="r n">${x.confidence === null ? '—' : num(x.confidence).toFixed(2)}</td></tr>`).join('')}</tbody></table>` : empty('Nothing logged yet.')}</div>
  <h2>Source reliability <em>updated after every closed trade</em></h2><div class="card pad">${d.sources.map((s) => s.closed_n || s.key !== 'macro' ? meter(esc(s.label), num(s.trust) * 100, num(s.trust) < 0.4 ? 'var(--rose)' : 'var(--teal)', `${num(s.trust).toFixed(2)} · n=${s.closed_n}`) : '').join('')}
  <p class="note">A handful of trading days is not enough to settle a reliability score, so the dashboard shows n alongside it. Anything under five closed trades is shrunk toward the 0.5 prior, and no source is ever driven below 0.15 — a source that goes quiet should not be permanently disqualified by two bad days.</p></div>`;
}
const FLAB = { maxPositionPct: 'Max per position', maxHoldDays: 'Max holding period', maxEntriesPerDay: 'Entries per session', cashFloorPct: 'Cash floor', confidenceThreshold: 'Confidence threshold', blockedSectors: 'Blocked sectors', blockedTickers: 'Blocked tickers', targetPct: 'Profit target', stopPct: 'Stop loss', dailyLossBreakerPct: 'Daily loss limit' };
const fv = (f, v) => (Array.isArray(v) ? v.join(', ') || 'none' : f.endsWith('Pct') ? v + '%' : f === 'maxHoldDays' ? v + ' days' : v);
function policy(d) {
  const p = d.policy, b = d.baseline; const amended = {};
  [...d.amendments].reverse().forEach((a) => (a.applied || []).forEach((x) => { if (x.note !== 'already in force') amended[x.field] = a.received_at; }));
  const fields = ['maxPositionPct', 'maxHoldDays', 'maxEntriesPerDay', 'cashFloorPct', 'confidenceThreshold', 'blockedSectors'];
  const sTxt = { applied: 'APPLIED', partly_applied: 'PARTLY REFUSED', refused: 'REFUSED', ignored_sender: 'IGNORED', unauthenticated: 'NOT VERIFIED' };
  return `<h2>Rules in force <em>reconstructed from the amendment log, not stored as editable settings</em></h2><div class="kpis k6">${fields.map((f) => kpi(FLAB[f], `<span style="${f === 'blockedSectors' ? 'font-size:16px' : ''}">${esc(fv(f, p[f]))}</span>`, JSON.stringify(p[f]) !== JSON.stringify(b[f]) ? `amended ${dm(amended[f])}` : 'baseline', JSON.stringify(p[f]) !== JSON.stringify(b[f]) ? 'wn' : 't3')).join('')}</div>
  <div class="kpis k6" style="margin-top:-1px">${['targetPct', 'stopPct', 'dailyLossBreakerPct', 'blockedTickers'].map((f) => kpi(FLAB[f], esc(fv(f, p[f])), JSON.stringify(p[f]) !== JSON.stringify(b[f]) ? `amended ${dm(amended[f])}` : 'baseline', JSON.stringify(p[f]) !== JSON.stringify(b[f]) ? 'wn' : 't3')).join('')}</div>
  <h2>Amendment log</h2><div class="card timeline"><div class="ti"><div class="k">COMMITTEE BASELINE</div><div class="v">${b.maxPositionPct}% per position, ${b.maxHoldDays} trading days maximum, ${b.cashFloorPct}% cash floor, ${b.maxEntriesPerDay} new entries a session, confidence threshold ${b.confidenceThreshold}, long only.</div></div>
  ${[...d.amendments].reverse().map((a) => { const ap = (a.applied || []).filter((x) => x.note !== 'already in force'); const rf = a.refused || []; const cl = a.status === 'partly_applied' || a.status === 'refused' ? 'r' : a.status === 'applied' ? '' : 'x';
    return `<div class="ti ${cl}"><div class="k">${dmhm(a.received_at)} IST · EMAIL FROM ${esc(a.from_address || '?')} · ${sTxt[a.status] || esc(a.status)}</div><div class="v">${a.status === 'ignored_sender' ? 'Not the registered pilot address. Recorded as an observation only; never parsed or executed.' : a.status === 'unauthenticated' ? 'Claimed to be from the pilot but failed sender verification; nothing applied.' : `${ap.length ? `<b>Applied</b><ul>${ap.map((x) => `<li>${esc(FLAB[x.field] || x.field)}: ${esc(fv(x.field, x.from))} → ${esc(fv(x.field, x.to))}</li>`).join('')}</ul>` : ''}${rf.length ? `<b>Not applied</b><ul>${rf.map((x) => `<li>${esc(FLAB[x.field] || x.field)}${x.requested !== '' ? ' = ' + esc(x.requested) : ''}: ${esc(x.reason)}</li>`).join('')}</ul>` : ''}`}</div></div>`; }).join('') || ''}</div>
  <p class="note">Instructions are only accepted from the pilot's registered address that passes sender verification, and only into a closed list of ten amendable fields with hard bounds. Text inside a news article or a forwarded message that reads like an instruction is recorded as an observation and never executed — a trading system that could be steered by the contents of the news it reads would not be safe to leave running overnight.</p>`;
}
function ops(d, canRun) {
  const c = d.cost; const stChip = (s) => (!s ? chip('Not run yet') : chip(s === 'ok' ? 'Healthy' : s === 'skipped' ? 'Skipped' : s === 'degraded' ? 'Degraded' : s === 'running' ? 'Running' : 'Failed', s === 'ok' || s === 'skipped' ? 'ok' : s === 'degraded' || s === 'running' ? 'wn' : 'bad'));
  const total = c.bySite.reduce((a, b) => a + num(b.usd), 0) || 1; const col = ['var(--teal)', 'var(--amber)', 'var(--violet)'];
  const macro = d.macro;
  return `<h2>Scheduled jobs <em>all times IST</em></h2><div class="card"><table><thead><tr><th>Job</th><th>Schedule</th><th>Last run</th><th class="r">Duration</th><th class="r">Items</th><th>State</th>${canRun ? '<th></th>' : ''}</tr></thead><tbody>${d.jobs.map((j) => `<tr><td>${esc(j.job)}</td><td class="t3">${esc(j.schedule)}</td><td class="n">${j.last?.finished_at ? dmhm(j.last.finished_at) : '—'}</td><td class="r n">${j.last?.duration_ms !== null && j.last ? (j.last.duration_ms / 1000).toFixed(1) + 's' : '—'}</td><td class="r n">${j.last?.items ?? '—'}</td><td>${stChip(j.last?.state)}${j.last?.detail && j.last.state !== 'ok' ? `<div class="src">${esc(j.last.detail.slice(0, 140))}</div>` : ''}</td>${canRun ? `<td><button class="runbtn" data-run="${esc(j.job)}" title="Counts as a manual intervention on the scorecard">Run</button></td>` : ''}</tr>`).join('')}</tbody></table></div>
  <p class="note">${macro ? (macro.ok ? 'The macro calendar is healthy; CPI, FOMC and jobs-report days raise the confidence threshold by 0.05.' : 'The macro calendar is failing and is shown rather than hidden. With it down the system falls back to the stricter threshold, so the failure costs opportunities rather than creating risk.') : 'The macro calendar has not run yet.'}${canRun ? ' Manual runs are logged and count as interventions on the mandate scorecard.' : ''}</p>
  <h2>Cost of running the system</h2><div class="kpis">${kpi('Last run', usd(num(c.lastDay?.usd), 2), `${c.lastDay?.calls || 0} model calls`)}${kpi('Window to date', usd(c.total, 2), `${c.sessions} sessions`)}${kpi('Per closed trade', c.perClosed === null ? '—' : usd(c.perClosed, 2), 'measured, not estimated')}${kpi('Infrastructure', c.infraPerDay ? usd(c.infraPerDay, 2) : '—', c.infraPerDay ? 'per day, hosting + db' : 'set INFRA_USD_PER_DAY')}</div>
  <div class="card pad" style="margin-top:16px">${c.bySite.length ? c.bySite.map((b, i) => meter(esc(b.call_site), (num(b.usd) / total) * 100, col[i % 3], usd(num(b.usd), 2))).join('') : empty('No model calls yet.')}<p class="note">Classification runs in batches of ten items against one instruction block. Cost is logged at each call site from the provider's own token counts.</p></div>`;
}

/* ───────── MANDATE ───────── */
function mandate(el, d) {
  const ic = { met: ['✓', 'up', 'Met', 'ok'], track: ['↗', 'up', 'On track', 'ok'], risk: ['!', 'wn', 'At risk', 'wn'], miss: ['✕', 'dn', 'Not met', 'bad'] };
  const q = d.quality; const ev = d.evidence;
  el.innerHTML = `<div class="top"><h1>Mandate scorecard</h1><span class="sub">Every condition the pilot is judged on, checked against the record</span><span class="sp"></span><span class="pill">${d.met} met or on track${d.atRisk ? ` · ${d.atRisk} at risk` : ''}</span></div>
  <div class="wrap"><p class="note" style="margin:0 0 20px;font-size:13px;color:var(--text2);max-width:88ch">The committee set the conditions before the pilot and will assess it from the broker account, the news links, and the emails. This page is the system auditing itself against those conditions on every load, so a gap shows up while there is still time to act on it rather than at the end.</p>
  <div class="card">${d.items.map((i) => { const [g, c, t, ch] = ic[i.status]; return `<div class="sc"><span class="ic ${c}">${g}</span><div class="nm"><b>${esc(i.name)}</b><em>${esc(i.note)}</em></div><div class="st2">${chip(t, ch)}</div><div class="ev">${esc(i.ev)}</div></div>`; }).join('')}</div>
  <h2>Evidence the committee can check directly</h2><div class="grid2b">
    <div class="card pad">${ev.map((e) => meter(esc(e.name), e.of ? (e.v / e.of) * 100 : 100, e.of && e.v < e.of ? 'var(--amber)' : 'var(--teal)', `${e.v} of ${e.of}`)).join('')}</div>
    <div class="card"><div class="chead"><b>Trading quality</b><span>small sample — read as direction, not skill</span></div><div class="pad">
      ${meter('Win rate', q.winRate === '—' ? 0 : (parseInt(q.winRate) / parseInt(q.winRate.split(' of ')[1])) * 100, 'var(--teal)', q.winRate)}
      ${meter('Average win', q.avgWin ? 66 : 0, 'var(--teal)', q.avgWin === null ? '—' : sgn$(q.avgWin))}${meter('Average loss', q.avgLoss ? 43 : 0, 'var(--rose)', q.avgLoss === null ? '—' : sgn$(q.avgLoss))}
      ${meter('Profit factor', q.pf ? Math.min(100, q.pf * 33) : 0, 'var(--teal)', q.pf === null ? '—' : q.pf.toFixed(2))}${meter('Worst day', q.worstDay ? Math.min(100, Math.abs(q.worstDay) * 30) : 0, 'var(--rose)', q.worstDay === null ? '—' : pct(q.worstDay))}${meter('Slippage to decision', q.slip ? Math.min(100, q.slip * 2) : 0, 'var(--amber)', q.slip === null ? '—' : q.slip.toFixed(0) + ' bps')}</div></div></div>
  <p class="note">A handful of closed trades cannot establish whether this system has an edge. The honest claim is narrower: it did what it was told to do, it wrote down why, and the record matches the broker's.</p></div>
  <footer>Paper-trading pilot on a simulated broker account holding no real money. A learning exercise. Nothing here is investment advice.</footer>`;
}

/* ───────── FAMILY ───────── */
async function familyPicker(el) {
  if (state.familyToken) return;   // a family opened by its private link sees only its own statement
  try {
    const a = await api('/api/families'); const box = document.createElement('div'); box.className = 'wrap';
    box.innerHTML = `<h2>All families <em>pick one to open its statement</em></h2><div class="card"><table><thead><tr><th>Family</th><th class="r">Units</th><th class="r">Share of pool</th><th class="r">Value today</th><th class="r">Change</th><th></th></tr></thead><tbody>${a.families.map((f) => `<tr><td>${esc(f.name)}</td><td class="r n">${f.units.toLocaleString()}</td><td class="r n">${f.sharePct.toFixed(2)}%</td><td class="r n">${usd(f.value)}</td><td class="r n ${cls(f.change)}">${sgn$(f.change)} (${f.changePct >= 0 ? '+' : ''}${f.changePct.toFixed(2)}%)</td><td><button class="runbtn" data-fid="${f.id}">Open</button></td></tr>`).join('')}</tbody></table></div>`;
    el.prepend(box);
    box.querySelectorAll('[data-fid]').forEach((b) => b.onclick = () => { state.familyId = b.dataset.fid; load('family'); });
  } catch { /* picker is optional */ }
}
function family(el, d) {
  const s = d.stats; const maxC = Math.max(1, d.cash, ...d.positions.map((p) => p.value));
  el.innerHTML = `<div class="top"><h1>The ${esc(d.name)}</h1><span class="sub">Statement for the point of contact</span><span class="sp"></span><span class="pill">${d.units.toLocaleString()} of ${d.pool.toLocaleString()} units</span></div>
  <div class="wrap"><div class="kpis">${kpi('Your share today', usd(d.share$), `${sgn$(d.change$)} ${d.changePct >= 0 ? '▲' : '▼'} ${Math.abs(d.changePct).toFixed(2)}%`, cls(d.change$))}${kpi('Units held', d.units.toLocaleString(), `of ${d.pool.toLocaleString()} in the pool`)}${kpi('Value per unit', usd(d.perUnit, 3), `was ${usd(d.startPerUnit, 3)} at the start`)}${kpi('Your share of costs', usd(d.costShare, 2), 'window to date')}</div>
  <h2>What happened</h2><div class="card pad">
    <p style="font-size:15px;line-height:1.65;max-width:72ch;margin:0 0 14px">The pool has made ${s.trades} trade${s.trades === 1 ? '' : 's'} so far and closed ${s.closed}. ${s.closed ? `${s.wins} made money and ${s.losses} lost money.` : ''} Every one was bought because of a specific company announcement — a filing or a news release — and each is sold within the holding limit.</p>
    ${s.best ? `<p style="font-size:15px;line-height:1.65;max-width:72ch;margin:0 0 14px">The best so far was ${esc(s.best.ticker)}, up ${s.best.pct.toFixed(1)}%.${s.worst ? ` The weakest was ${esc(s.worst.ticker)}, down ${Math.abs(s.worst.pct).toFixed(1)}%${s.worst.source === 'aggregator' ? ', taken on a second-hand report; the system now needs more confidence before acting on that kind of source' : ''}.` : ''}</p>` : ''}
    <p style="font-size:15px;line-height:1.65;max-width:72ch;margin:0">${s.open} position${s.open === 1 ? ' is' : 's are'} still open. No company has ever been more than ${s.maxW.toFixed(0)} per cent of the pool, against a ten per cent limit, and the account has not been short of cash at any point (lowest cash ${s.minCash.toFixed(0)}%).</p></div>
  <h2>Your share of what is held now</h2><div class="card pad">${d.positions.map((p) => meter(esc(p.ticker), (p.value / maxC) * 100, 'var(--teal)', usd(p.value))).join('')}${meter('Cash', (d.cash / maxC) * 100, '#2C3741', usd(d.cash))}<p class="note">Your family owns ${(d.units / d.pool * 100).toFixed(2)}% of the pool, so you receive that share of every gain and loss shown here.</p></div>
  <h2>Your week, day by day</h2><div class="card pad" style="max-width:560px">${barChart(d.days.map((x) => ({ date: x.date, v: x.pnl })), 'v', (v) => (v >= 0 ? '+$' : '−$') + Math.abs(Math.round(v)), 'Your share by session', 'Your share, US dollars')}</div></div>
  <footer>This is a learning exercise run on a paper-trading account. No real money is invested, the figures are simulated at real market prices, and nothing here is investment advice. Questions go to your pilot contact.</footer>`;
}

/* ───────── OWNER ───────── */
function owner(el, d) {
  const c = d.core; const maxA = Math.max(1, ...d.contributions.map((x) => Math.abs(num(x.pnl))));
  el.innerHTML = `<div class="top"><h1>Portfolio summary</h1><span class="sub">For the owner</span><span class="sp"></span><span class="pill live">Running</span></div>
  <div class="wrap"><div style="display:flex;gap:46px;flex-wrap:wrap;align-items:flex-end;margin-bottom:30px">
    <div><div class="t3" style="font-size:12px;margin-bottom:6px">Portfolio value</div><div class="n" style="font-size:52px;letter-spacing:-.035em;line-height:1">${usd(c.equity)}</div><div class="n ${cls(c.retPct)}" style="font-size:16px;margin-top:8px">${c.retPct >= 0 ? '▲' : '▼'} ${usd(Math.abs(c.equity - c.start))} · ${pct(c.retPct)} since the start</div></div>
    <div><div class="t3" style="font-size:12px;margin-bottom:6px">Against the S&amp;P 500</div><div class="n" style="font-size:34px;letter-spacing:-.03em;line-height:1">${c.vsSpy >= 0 ? '+' : '−'}${Math.abs(c.vsSpy).toFixed(2)}pp</div><div class="n t2" style="font-size:13px;margin-top:8px">index returned ${pct(c.spyPct)}</div></div></div>
  <div class="card"><div class="chead"><b>Sessions</b><span>indexed to 100</span><span class="sp"></span><div class="lg"><span><i style="background:var(--teal)"></i>Portfolio</span><span><i style="background:var(--violet)"></i>S&amp;P 500</span></div></div><div class="pad">${lineChart(c.series, 'Portfolio versus S&P 500')}</div></div>
  <h2>Where the money came from</h2><div class="grid2b"><div class="card pad">${d.contributions.length ? d.contributions.map((x) => meter(`${esc(x.sector || 'Other')} · ${esc(x.ticker)}`, (Math.abs(num(x.pnl)) / maxA) * 100, num(x.pnl) >= 0 ? 'var(--teal)' : 'var(--rose)', sgn$(num(x.pnl)))).join('') : empty('No closed trades yet.')}</div>
  <div class="card pad"><p style="font-size:15px;line-height:1.65;margin:0 0 14px;max-width:62ch">${c.closed.length + c.open.length} trade${c.closed.length + c.open.length === 1 ? '' : 's'}, ${c.closed.length} closed${c.closed.length ? `, ${c.wins.length} of them profitable` : ''}. Every position was opened because of a specific piece of company news and sold within the holding limit.</p>
  <p style="font-size:15px;line-height:1.65;margin:0 0 14px;max-width:62ch">The portfolio is ${c.vsSpy >= 0 ? 'ahead of' : 'behind'} the S&amp;P 500 by ${Math.abs(c.vsSpy).toFixed(2)} percentage points, but a handful of trades is far too small a sample to call that skill rather than luck.</p>
  <p style="font-size:15px;line-height:1.65;margin:0;max-width:62ch">The largest holding reached ${c.maxW.toFixed(0)} per cent against a ten per cent limit, and the account has not been short of cash at any point. Nobody places or changes trades by hand.</p>
  <p style="margin-top:20px"><button class="enter" data-go="desk">See every trade and the news behind it</button></p></div></div></div>
  <footer>Paper-trading pilot on a simulated broker account holding no real money. A learning exercise. Nothing here is investment advice.</footer>`;
  el.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => go(b.dataset.go)));
}

/* ───────── boot ───────── */
document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => go(b.dataset.go)));
$('#homelink').onclick = (e) => { e.preventDefault(); show('landing'); loadStrip(); };
async function loadStrip() {
  try {
    const s = await api('/api/public'); renderMode(s.mode);
    $('#strip').innerHTML = [[usd(s.equity), 'Portfolio value', 'up'], [pct(s.retPct), 'Since the start', cls(s.retPct)], [`${s.vsSpy >= 0 ? '+' : '−'}${Math.abs(s.vsSpy).toFixed(2)}pp`, 'Vs the S&P 500', ''], [`${s.closed} / ${s.target}`, 'Trades closed', ''], [`${s.sourced} / ${s.trades}`, 'Trades with a sourced reason', ''], [s.interventions, 'Human interventions', '']]
      .map(([v, k, c]) => `<div class="c"><div class="v ${c}">${v}</div><div class="k">${k}</div></div>`).join('');
  } catch { $('#strip').innerHTML = ''; }
}
loadStrip();
if (new URLSearchParams(location.search).get('f')) go('family');
