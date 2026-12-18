/* Lumina Energy client portal: overview (portfolio of the plants, findings, reports) and the dashboard viewer.
   All text from the database goes into the page as text, never as markup. */
'use strict';
(function () {
  if (window.top !== window.self) { document.body.textContent = ''; return; }   // never inside another site's frame
  const P = window.Portal;
  const $ = id => document.getElementById(id);
  const ORG_KEY = 'lumina.portal.org';
  const SANDBOX = 'allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox allow-modals';

  const PUB = { dashboard: 'Dashboard', report: 'Report', document: 'Document' };
  const STATUS = [['open', 'Open'], ['in_progress', 'In progress'], ['fixed', 'Fixed'], ['not_a_fault', 'Not a fault']];
  const STATUS_LBL = Object.fromEntries(STATUS);
  const nf = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });

  const state = { orgs: [], org: null, plants: [], pubs: [], findings: [], plantById: {}, summaries: {}, askable: new Set(), admin: false, reload: false };

  // ---------------------------------------------------------------- helpers
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k in n && typeof v !== 'string') n[k] = v;
      else n.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k.nodeType ? k : String(k));
    return n;
  }
  const pad = n => String(n).padStart(2, '0');
  const day = ts => { if (!ts) return ''; const d = new Date(ts); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const stamp = ts => { const d = new Date(ts); return day(ts) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const period = p => p.period_start && p.period_end ? p.period_start + ' to ' + p.period_end
    : p.period_end ? 'to ' + p.period_end : p.period_start ? 'from ' + p.period_start : '';
  const mb = b => !b ? '' : b < 1e6 ? nf.format(Math.max(1, b / 1e3)) + ' kB' : nf1.format(b / 1e6) + ' MB';
  const plantName = id => (state.plantById[id] && state.plantById[id].name) || '';
  const latest = (a, b) => String(b.period_end || '').localeCompare(String(a.period_end || '')) || String(b.published_at).localeCompare(String(a.published_at));

  function fail(e, where) {
    if (e && e.status === 401) { location.replace('index.html'); return; }
    const box = $(where);
    if (box) box.replaceChildren(el('p', { class: 'empty', text: 'This part could not be loaded. Please reload the page.' }));
  }

  // ---------------------------------------------------------------- loading
  async function start() {
    if (!P.configured() || !P.session()) { location.replace('index.html'); return; }
    const s = P.session();
    $('me').textContent = s.email || '';
    $('me2').textContent = s.email || '';
    $('app').hidden = false;
    // Portal admins get the Access page (2026-12-11). The database decides (is_portal_admin); hiding the link from
    // others is only cosmetics, the admin functions refuse anyone else. A project without the function answers with
    // an error, and the link stays hidden.
    const admin = P.rpc('is_portal_admin', {}).then(v => v === true, () => false).then(v => {
      state.admin = v && Boolean(window.PortalAccess);
      $('to-access').hidden = !state.admin;
      if (state.admin) window.PortalAccess.onSaved(() => { state.reload = true; });
    });
    const ok = await loadOrgs();
    await admin;
    if (ok) route();
  }

  // the clients this person is a member of; called again after a saved access change (it may be their own)
  async function loadOrgs() {
    try {
      state.orgs = await P.select('orgs', 'select=id,slug,name&order=name.asc');
    } catch (e) { fail(e, 'pf-msg'); return false; }
    const sel = $('org');
    if (!state.orgs.length) {
      state.org = null;
      state.plants = []; state.pubs = []; state.findings = []; state.plantById = {}; state.summaries = {};
      sel.hidden = true;
      pfClear();
      $('pf-pv').replaceChildren(); $('pf-bess').replaceChildren();
      $('sec-findings').hidden = false; $('sec-reports').hidden = false; $('f-filters').hidden = true; $('f-totals').replaceChildren();
      $('org-name').textContent = 'No access yet';
      $('org-sub').textContent = 'Your account is not linked to a client yet. Please write to info@lumina-energy.eu.';
      ['pf-msg', 'findings', 'reports'].forEach(id => $(id).replaceChildren(el('p', { class: 'empty', text: 'Nothing to show.' })));
      return true;
    }
    let saved = '';
    try { saved = localStorage.getItem(ORG_KEY) || ''; } catch (e) { /* storage blocked */ }
    state.org = state.orgs.find(o => o.id === (state.org && state.org.id)) || state.orgs.find(o => o.id === saved) || state.orgs[0];
    if (state.orgs.length > 1) {
      sel.replaceChildren(...state.orgs.map(o => el('option', { value: o.id, text: o.name })));
      sel.value = state.org.id;
    }
    sel.hidden = state.orgs.length < 2 || !$('access').hidden;
    await loadOrg();
    return true;
  }
  $('org').addEventListener('change', () => {
    const sel = $('org');
    state.org = state.orgs.find(o => o.id === sel.value);
    try { localStorage.setItem(ORG_KEY, state.org.id); } catch (e) { /* storage blocked */ }
    loadOrg();
  });

  async function loadOrg() {
    const o = state.org;
    $('org-name').textContent = o.name;
    document.title = o.name + ' | Lumina Energy client portal';
    const q = 'org_id=eq.' + encodeURIComponent(o.id);
    const [plants, pubs, findings, sums, asks] = await Promise.allSettled([
      P.select('plants', 'select=id,name,kind,capacity_mwp,energy_mwh,country&' + q + '&order=name.asc'),
      P.select('publications', 'select=id,plant_id,kind,title,period_start,period_end,storage_path,file_name,size_bytes,note,published_at&' + q + '&order=published_at.desc'),
      P.select('findings', 'select=id,plant_id,ref,title,category,eur_per_year,kwh_per_year,action,status,status_note,status_at,first_seen&' + q),
      // portfolio figures; a project without the summary column (migration 2026-12-08 not run) answers with an error
      P.select('publications', 'select=id,summary&kind=eq.dashboard&' + q),
      // dashboards the question assistant can answer for (their text stored); an error without the column (2026-12-17)
      P.select('publications', 'select=id&kind=eq.dashboard&facts=not.is.null&' + q),
    ]);
    state.askable = new Set(asks.status === 'fulfilled' && Array.isArray(asks.value) ? asks.value.map(r => r.id) : []);
    state.plants = plants.status === 'fulfilled' ? plants.value : [];
    state.pubs = pubs.status === 'fulfilled' ? pubs.value : [];
    state.findings = findings.status === 'fulfilled' ? findings.value : [];
    state.plantById = Object.fromEntries(state.plants.map(p => [p.id, p]));
    state.summaries = {};
    if (sums.status === 'fulfilled' && Array.isArray(sums.value)) {
      sums.value.forEach(r => { if (r && r.summary && typeof r.summary === 'object') state.summaries[r.id] = r.summary; });
    }
    const n = state.plants.length;
    $('org-sub').textContent = n ? n + (n === 1 ? ' plant' : ' plants') + ', results prepared by Lumina Energy' : 'Results prepared by Lumina Energy';
    if (plants.status === 'rejected') { pfClear(); fail(plants.reason, 'pf-msg'); }
    else { try { renderPortfolio(); } catch (e) { pfClear(); fail(e, 'pf-msg'); } }
    if (findings.status === 'rejected') { $('sec-findings').hidden = false; fail(findings.reason, 'findings'); } else renderFindings();
    if (pubs.status === 'rejected') { $('sec-reports').hidden = false; fail(pubs.reason, 'reports'); } else renderReports();
  }

  // ---------------------------------------------------------------- portfolio (2026-12-13, the table Denis chose)
  // One sentence for the portfolio, then Solar PV and battery storage each as a table: per plant the rating, the status,
  // the same three figures (so plants of one kind compare; a click on a figure's heading sorts by it), the main issue
  // and the way into the dashboard. It is also the plant list: every plant has its row, with or without figures, and
  // the latest report downloads from it. Every figure is the plant's dashboard's own (tools/plant_summary.mjs reads it
  // from the dashboard when it is published). The rating letters carry the dashboards' energy-label colours
  // (portal.css .rt-A to .rt-F; the page rules allow no inline styles). Text goes in as text.
  const LEVELS = [['plant', 'Plant', 'whole plant'], ['inv', 'Inverter', 'inverters'], ['str', 'String', 'strings'], ['data', 'Data', 'monitoring and data']];
  const SEV = { alarm: 0, watch: 1, info: 2 };
  const RANK = { act: 0, watch: 1, good: 2, none: 3 };
  const ST_TXT = { act: 'Needs action', watch: 'Keep an eye on', good: 'Fine', none: 'No figures yet' };
  const STALE_DAYS = 35;
  const pf = { sort: { pv: null, bess: null }, any: false };
  const fin = v => typeof v === 'number' && isFinite(v);
  const minus = v => (v < 0 ? '−' : '');
  const p1 = (v, d) => fin(v) ? minus(v) + Math.abs(v).toFixed(d == null ? 1 : d) + ' %' : '—';
  const sp1 = v => fin(v) ? (v > 0 ? '+' : '') + p1(v) : '—';
  const kwhTxt = v => fin(v) ? minus(v) + nf.format(Math.abs(Math.round(v))) + ' kWh' : '—';
  const eurTxt = v => fin(v) ? minus(v) + '€ ' + nf.format(Math.abs(Math.round(v))) : '—';
  const daysOld = d => { const t = Date.parse(d + 'T00:00:00Z'); return isNaN(t) ? null : Math.floor((Date.now() - t) / 864e5); };
  const RATING_SCALE = ' A up to 2 %, B up to 4 %, C up to 6 %, D up to 8 %, E up to 12 %, F above.';

  function pfRows() {
    return state.plants.map(pl => {
      const dash = state.pubs.filter(p => p.plant_id === pl.id && p.kind === 'dashboard').sort(latest)[0] || null;
      let s = dash ? state.summaries[dash.id] : null;
      if (!s || s.v !== 1 || s.ok === false || (s.kind !== 'pv' && s.kind !== 'bess')) s = null;
      const kind = s ? s.kind : (pl.kind === 'bess' ? 'bess' : 'pv');
      const r = { pl, dash, s, kind };
      r.state = pfState(r);
      return r;
    });
  }
  // Needs action: PV rated D or worse (the plant itself lost more than 6 % of its P50), battery status bad.
  // Keep an eye on: PV rated C or an alarm still present, battery status warn.
  function pfState(r) {
    const s = r.s;
    if (!s) return 'none';
    if (r.kind === 'bess') return s.status === 'bad' ? 'act' : (s.status === 'warn' || s.status === 'watch') ? 'watch' : 'good';
    if (!s.rating) return 'none';
    if ('DEF'.indexOf(s.rating.letter) >= 0) return 'act';
    const alarm = ((s.findings || {}).items || []).some(i => i.sev === 'alarm');
    return s.rating.letter === 'C' || alarm ? 'watch' : 'good';
  }

  function pfClear() {
    ['pf-top', 'pf-focus', 'pf-pv', 'pf-bess'].forEach(id => $(id).replaceChildren());
    ['pf-top', 'pf-focus', 'pf-foot'].forEach(id => { $(id).hidden = true; });
  }
  function renderPortfolio() {
    const rows = pfRows();
    pf.any = rows.some(r => r.s);
    $('pf-msg').replaceChildren(...(rows.length ? [] : [el('p', { class: 'empty', text: 'No plants yet.' })]));
    // without any figures (none published yet, or a project before the portfolio column) it is the plain plant list
    ['pf-top', 'pf-foot'].forEach(id => { $(id).hidden = !pf.any; });
    $('pf-focus').hidden = true; $('pf-focus').replaceChildren();
    const pv = rows.filter(r => r.kind === 'pv'), bess = rows.filter(r => r.kind === 'bess');
    if (pf.any) pfHead(rows);
    pfGroup('pf-pv', pv, 'pv');
    pfGroup('pf-bess', bess, 'bess');
    if (!pf.any) return;
    const gen = rows.map(r => r.s && r.s.generated_at).filter(Boolean).sort().pop();
    $('pf-foot').replaceChildren(
      el('span', { class: 'pf-scale-mini', 'aria-hidden': 'true' }, ['A', 'B', 'C', 'D', 'E', 'F'].map(L => el('b', { class: 'rt-' + L }, el('i', { class: 'cap', text: L })))),
      'Rating A to F: the share of its possible output a plant lost for technical reasons; A is best. Each figure is the one on '
      + 'the plant’s dashboard, for the dashboard’s own period, so the figures are not added up.' + (gen ? ' Figures read ' + day(gen) + '.' : ''));
  }

  // the answer first: how many plants need action, how many to keep an eye on
  function pfHead(rows) {
    const n = k => rows.filter(r => r.state === k).length;
    const fig = rows.filter(r => r.s).length, all = rows.length;
    const word = (k, one, many) => k === 1 ? one : many;
    const head = n('act') ? n('act') + ' of ' + all + ' ' + word(all, 'plant', 'plants') + ' ' + word(n('act'), 'needs', 'need') + ' action.'
      : n('watch') ? 'No plant needs action.' : 'All ' + fig + ' ' + word(fig, 'plant is', 'plants are') + ' performing as expected.';
    const sub = [n('watch') && n('act') ? n('watch') + ' to keep an eye on' : n('watch') ? n('watch') + ' to keep an eye on' : '',
      n('good') && (n('act') || n('watch')) ? n('good') + ' fine' : '', n('none') ? n('none') + ' without figures yet' : ''].filter(Boolean).join(', ');
    $('pf-top').replaceChildren(el('p', { class: 'pf-hl', text: head }),
      sub ? el('p', { class: 'pf-hs', text: sub.charAt(0).toUpperCase() + sub.slice(1) + '.' }) : null);
  }

  // the three figures per kind, as on each dashboard
  const KPIS = {
    pv: [
      { key: 'energy', label: 'Energy vs plan', v: s => (s.energy || {}).vs_plan_pct, txt: sp1, ref: () => '', need: 'energy' },
      { key: 'pr', label: 'Performance ratio', v: s => (s.pr || {}).pct, txt: p1, need: 'pr',
        ref: s => fin((s.pr || {}).plan_pct) ? 'plan ' + p1(s.pr.plan_pct) : 'no plan value',
        flag: s => s.confidence && s.confidence.level !== 'high'
          ? el('span', { class: 'pf-flag', title: 'Uncertain: ' + (s.confidence.reasons || []).join('; ') + '. This figure depends on the irradiance sensors.', text: '!' }) : null },
      { key: 'avail', label: 'Availability', v: s => (s.availability || {}).technical_pct, txt: p1, ref: () => 'technical', need: 'availability' },
    ],
    bess: [
      { key: 'soh', label: 'State of health', v: s => (s.soh || {}).pct, txt: p1, need: 'soh',
        ref: s => (s.soh || {}).basis === 'measured' ? 'measured' : 'reported' },   // 'reported': the battery's own figure (older dashboards)
      { key: 'rte', label: 'Round trip', v: s => s.rte_pct, txt: p1, ref: () => 'with auxiliaries', need: 'rte_pct' },
      { key: 'avail', label: 'Availability', v: s => (s.availability || {}).pct, txt: p1, need: 'availability',
        ref: s => (s.availability || {}).excluded ? 'after exclusions' : 'technical' },
    ],
  };

  // the main issue of a plant: its largest present issue, and what it costs
  function mainIssue(r) {
    const s = r.s, f = s.findings || {};
    if (r.kind === 'pv' && ((s.missing || []).indexOf('findings') >= 0 || !s.findings)) return { t: 'Findings come with the next dashboard update.' };
    const items = (f.items || []).filter(i => i && i.title);
    const sorted = r.kind === 'pv'
      ? items.slice().sort((a, b) => (a.level === 'data') - (b.level === 'data') || (b.eur || 0) - (a.eur || 0))
      : items.slice().sort((a, b) => (SEV[a.sev] ?? 3) - (SEV[b.sev] ?? 3) || (b.eur || 0) - (a.eur || 0));
    const top = sorted[0];
    const more = Math.max(0, items.length - 1), moreTxt = more ? more + ' more issue' + (more === 1 ? '' : 's') : '';
    if (top) {
      const cost = fin(top.eur) && top.eur > 0 ? eurTxt(top.eur) + ' lost so far' : fin(top.kwh) && top.kwh > 0 ? kwhTxt(top.kwh) + ' lost so far' : 'No energy lost';
      return { t: top.title, v: [cost, moreTxt].filter(Boolean).join(', ') };
    }
    // only when no check's result explains the loss (the dashboard counts every check's outcome; Denis 2026-12-13)
    if (r.state === 'act' && s.rating) return { t: 'Loss not located by the checks yet', v: nf1.format(s.rating.pct) + ' % of its possible output lost' };
    return { t: 'Nothing to act on', v: '' };
  }

  // worst first: the state, then the rating's share (PV: of P50, battery: of its potential output)
  function pfPriority() {
    const share = r => r.s && r.s.rating ? r.s.rating.pct : -1;
    return (a, b) => RANK[a.state] - RANK[b.state] || share(b) - share(a) || a.pl.name.localeCompare(b.pl.name);
  }

  function pfGroup(id, rows, kind) {
    const box = $(id);
    if (!rows.length) { box.replaceChildren(); return; }
    const K = KPIS[kind], srt = pf.sort[kind];
    const sortVal = (r, key) => !r.s ? null : key === 'rating' ? (r.s.rating ? r.s.rating.pct : null) : (v => fin(v) ? v : null)(K.find(k => k.key === key).v(r.s));
    let list = rows.slice().sort(pfPriority());
    if (srt) list.sort((a, b) => { const x = sortVal(a, srt.key), y = sortVal(b, srt.key);
      if (x == null || y == null) return (x == null) - (y == null); return (x - y) * srt.dir; });
    const mwp = rows.reduce((a, r) => a + (Number(r.pl.capacity_mwp) || 0), 0);
    const kw = rows.reduce((a, r) => a + ((r.s && r.s.power_kw) || 0), 0);
    const kwh = rows.reduce((a, r) => a + (Number(r.pl.energy_mwh) || 0) * 1000, 0);
    const meta = kind === 'pv' ? rows.length + (rows.length === 1 ? ' plant, ' : ' plants, ') + nf1.format(mwp) + ' MWp'
      : rows.length + (rows.length === 1 ? ' site, ' : ' sites, ') + (kw ? nf1.format(kw / 1000) + ' MW, ' : '') + nf.format(kwh) + ' kWh';
    const title = kind === 'pv' ? 'Solar PV' : 'Battery storage';
    const sortBtn = (key, label) => {
      const on = srt && srt.key === key;
      return el('button', { type: 'button', class: 'pf-sort' + (on ? ' on' : ''), title: 'Sort by ' + label.toLowerCase(),
        onclick: () => {
          const cur = pf.sort[kind];
          // the first click puts the worst first (rating: highest share first; figures: lowest first); again reverses;
          // a third click returns to the priority order
          const first = key === 'rating' ? -1 : 1;
          pf.sort[kind] = !cur || cur.key !== key ? { key, dir: first } : cur.dir === first ? { key, dir: -first } : null;
          pfGroup(id, rows, kind);
          const b = $(id).querySelector('th[data-key="' + key + '"] button'); if (b) b.focus();
        } }, label, el('i', { class: 'ar', 'aria-hidden': 'true', text: on ? (srt.dir > 0 ? '↑' : '↓') : '' }));
    };
    const th = (key, label, num) => el('th', { scope: 'col', class: num ? 'num' : null, 'data-key': key,
      'aria-sort': srt && srt.key === key ? (srt.dir > 0 ? 'ascending' : 'descending') : (key ? 'none' : null) },
      key ? sortBtn(key, label) : label);
    const figs = rows.some(r => r.s);
    const head = figs ? el('thead', null, el('tr', null, th('rating', 'Rating'), th(null, kind === 'pv' ? 'Plant' : 'Site'),
      K.map(k => th(k.key, k.label, true)), th(null, 'Main issue'), th(null, ''))) : null;
    box.replaceChildren(el('div', { class: 'pf-gh' }, el('h3', { text: title }), el('span', { class: 'pf-gm', text: meta })),
      el('table', { class: 'pf-tab ' + kind, 'aria-label': kind === 'pv' ? 'Solar PV plants' : 'Battery storage sites' },
        el('colgroup', null, el('col', { class: 'c-rt' }), el('col', { class: 'c-pl' }), K.map(() => el('col', { class: 'c-k' })), el('col'), el('col', { class: 'c-go' })),
        head, el('tbody', null, list.map(r => pfRow(r, kind)))));
  }

  function pfRow(r, kind) {
    const s = r.s, pl = r.pl, K = KPIS[kind];
    const go = r.dash ? () => openView(r.dash) : null;
    const facts = (kind === 'pv'
      ? [pl.capacity_mwp ? nf1.format(pl.capacity_mwp) + ' MWp' : '', pl.energy_mwh ? nf.format(pl.energy_mwh * 1000) + ' kWh storage' : '', pl.country]
      : [s && s.power_kw ? nf1.format(s.power_kw / 1000) + ' MW' : '', pl.energy_mwh ? nf.format(pl.energy_mwh * 1000) + ' kWh' : '', pl.country]).filter(Boolean).join(', ');
    const per = s && s.period, old = per && per.data_to ? daysOld(per.data_to) : null;
    const rt = s && s.rating, L = rt && rt.letter;
    const what = kind === 'pv' ? ' % of its P50 less than the measured weather allowed (commercial switch-offs left out).'
      : ' % of its potential output it could not deliver for technical reasons.';
    const letter = el('span', { class: 'pf-letter' + (L ? ' rt-' + L : ' none') + (rt && rt.indicative ? ' ind' : ''),
      title: rt ? 'Rating ' + L + (rt.indicative ? ', indicative (period shorter than three months)' : '') + ': ' + nf1.format(rt.pct) + what + RATING_SCALE : 'No rating' },
      el('i', { class: 'cap', text: L || '–' }));
    const plant = el('td', { class: 'pf-name' }, el('span', { class: 'n', text: pl.name }), el('span', { class: 'pf-sub', text: facts }),
      old != null && old > STALE_DAYS ? el('span', { class: 'pf-sub stale', text: 'data ' + old + ' days old' }) : null,
      s ? el('span', { class: 'pf-st2 ' + r.state }, el('i', { 'aria-hidden': 'true' }), ST_TXT[r.state]) : null);
    // what the plant list had: the latest report and the findings still open in the list below
    const rep = state.pubs.filter(p => p.plant_id === pl.id && p.kind === 'report').sort(latest)[0];
    const nOpen = state.findings.filter(f => f.plant_id === pl.id && (f.status === 'open' || f.status === 'in_progress')).length;
    const goCell = el('td', { class: 'pf-go' }, go ? el('span', { class: 'pf-open', text: 'Open' }) : null,
      rep ? el('button', { class: 'linkbtn pf-rep', type: 'button', text: 'Latest report', title: [rep.title, period(rep)].filter(Boolean).join(', '),
        onclick: ev => { ev.stopPropagation(); download(rep, ev.currentTarget); } }) : null);
    let mid;
    if (!s) {
      const d = r.dash;
      mid = [el('td', { class: 'pf-none', colspan: String(K.length + 1) }, d
        ? ['Dashboard ', el('b', { text: period(d) || day(d.published_at) }), ', published ' + day(d.published_at)
          + (pf.any ? '. Its figures come with the next dashboard update.' : '')]
        : 'No dashboard published yet.')];
    } else {
      const lacks = k => (s.missing || []).indexOf(k) >= 0 || s[k] == null;
      const iss = mainIssue(r);
      mid = K.map(k => {
        const v = k.v(s), miss = lacks(k.need) || !fin(v);
        return el('td', { class: 'num', 'data-label': k.label },
          el('span', { class: 'pf-kv' }, miss ? '—' : k.txt(v), k.flag && !miss ? k.flag(s) : null),
          el('span', { class: 'pf-kr', text: miss ? 'not in this dashboard version' : k.ref(s) }));
      }).concat(el('td', { class: 'pf-iss' }, el('span', { class: 'pf-it', text: iss.t }), iss.v ? el('span', { class: 'pf-sub', text: iss.v }) : null,
        nOpen ? el('span', { class: 'pf-sub', text: nOpen + (nOpen === 1 ? ' finding' : ' findings') + ' open or in progress in the list below' }) : null));
    }
    const row = el('tr', { class: 'pf-row ' + kind + (go ? ' go' : ''), tabindex: go ? '0' : null, 'aria-label': go ? 'Open the dashboard of ' + pl.name : null },
      el('td', { class: 'pf-badge' }, letter), plant, mid, goCell);
    if (go) {
      row.addEventListener('click', e => { if (!e.target.closest('button')) go(); });
      row.addEventListener('keydown', e => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(); } });
    }
    return row;
  }

  // ---------------------------------------------------------------- findings
  function renderFindings() {
    const all = state.findings;
    const fp = $('f-plant');
    if (state.plants.length > 1 && fp.options.length === 1) {
      fp.append(...state.plants.map(p => el('option', { value: p.id, text: p.name })));
    }
    $('f-filters').hidden = all.length < 4;
    const plantSel = fp.value, statusSel = $('f-status').value;
    const rows = all
      .filter(f => (!plantSel || f.plant_id === plantSel) && (!statusSel || f.status === statusSel))
      .sort((a, b) => (Number(b.eur_per_year) || 0) - (Number(a.eur_per_year) || 0));

    // Losses are each plant's latest period (eur_per_year / kwh_per_year are historical column names): a € total is
    // shown only while the findings in view belong to one plant, since periods of different plants do not add up.
    const inView = all.filter(f => !plantSel || f.plant_id === plantSel);
    const onePlant = new Set(inView.map(f => f.plant_id)).size === 1;
    const openOnes = inView.filter(f => f.status === 'open' || f.status === 'in_progress');
    const openEur = openOnes.reduce((s, f) => s + (Number(f.eur_per_year) || 0), 0);
    $('f-totals').replaceChildren(...(all.length ? [
      el('div', null, el('b', { text: nf.format(openOnes.length) }), 'open or in progress'),
      onePlant && el('div', { id: 'f-open-eur' }, el('b', { text: '€ ' + nf.format(openEur) }), 'still open in the latest period'),
      el('div', null, el('b', { text: nf.format(inView.filter(f => f.status === 'fixed').length) }), 'fixed'),
    ].filter(Boolean) : []));

    const box = $('findings');
    $('sec-findings').hidden = !all.length;           // nothing published: the section stays out of the way
    if (!all.length) { box.replaceChildren(); return; }
    if (!rows.length) { box.replaceChildren(el('p', { class: 'empty', text: 'No findings match this filter.' })); return; }
    const head = el('tr', null, el('th', { text: 'Finding' }), el('th', { class: 'num', text: 'Loss in the period, €' }),
      el('th', { class: 'num', text: 'Loss in the period, kWh' }), el('th', { text: 'Recommended action' }), el('th', { text: 'Status' }));
    box.replaceChildren(el('table', { class: 'findings' }, el('thead', null, head), el('tbody', null, rows.map(findingRow))));
  }

  function findingRow(f) {
    const parts = [state.plants.length > 1 ? plantName(f.plant_id) : '', f.ref, f.category].filter(Boolean).join(', ');
    const sub = (parts || f.first_seen) && el('span', { class: 'sub' }, parts,
      f.first_seen && [parts ? ', ' : '', el('span', { class: 'nw', text: 'since ' + f.first_seen })]);
    const sel = el('select', { 'aria-label': 'Status of ' + f.ref }, STATUS.map(([v, t]) => el('option', { value: v, text: t })));
    sel.value = f.status;
    const note = el('input', { type: 'text', placeholder: 'Note, e.g. fuse replaced', maxlength: '1000', value: f.status_note || '', 'aria-label': 'Note for ' + f.ref });
    const saved = el('span', { class: 'saved', text: f.status_at ? 'Changed ' + stamp(f.status_at) : '' });
    const dot = el('span', { class: 'dot ' + f.status, 'aria-hidden': 'true' });
    async function save() {
      const status = sel.value, text = note.value.trim();
      if (status === f.status && text === (f.status_note || '')) return;
      saved.textContent = 'Saving...';
      try {
        await P.rpc('set_finding_status', { finding: f.id, new_status: status, note: text || null });
        f.status = status; f.status_note = text; f.status_at = new Date().toISOString();
        saved.textContent = 'Saved ' + stamp(f.status_at);
        dot.className = 'dot ' + status;
        renderTotalsOnly();
      } catch (e) {
        if (e.status === 401) { location.replace('index.html'); return; }
        sel.value = f.status; note.value = f.status_note || '';
        saved.textContent = 'Not saved, please try again';
      }
    }
    sel.addEventListener('change', save);
    note.addEventListener('change', save);
    return el('tr', null,
      el('td', null, dot, el('span', { class: 't', text: f.title }), sub),
      el('td', { class: 'num', text: f.eur_per_year != null ? nf.format(f.eur_per_year) : '' }),
      el('td', { class: 'num', text: f.kwh_per_year != null ? nf.format(f.kwh_per_year) : '' }),
      el('td', { text: f.action || '' }),
      el('td', null, el('div', { class: 'status' }, sel, note, saved)));
  }

  function renderTotalsOnly() {
    const keepPlant = $('f-plant').value, keepStatus = $('f-status').value;
    const inView = state.findings.filter(f => !keepPlant || f.plant_id === keepPlant);
    const openOnes = inView.filter(f => f.status === 'open' || f.status === 'in_progress');
    const vals = $('f-totals').querySelectorAll('b');
    if (vals.length) {
      vals[0].textContent = nf.format(openOnes.length);
      const eur = $('f-open-eur');
      if (eur) eur.querySelector('b').textContent = '€ ' + nf.format(openOnes.reduce((s, f) => s + (Number(f.eur_per_year) || 0), 0));
      vals[vals.length - 1].textContent = nf.format(inView.filter(f => f.status === 'fixed').length);
    }
    $('f-plant').value = keepPlant; $('f-status').value = keepStatus;
  }
  $('f-plant').addEventListener('change', renderFindings);
  $('f-status').addEventListener('change', renderFindings);

  // ---------------------------------------------------------------- reports archive
  function renderReports() {
    const box = $('reports');
    // the current dashboard of each plant opens from the portfolio; the archive keeps reports, documents and earlier dashboards
    const current = new Set(state.plants.map(pl => (state.pubs.filter(p => p.plant_id === pl.id && p.kind === 'dashboard').sort(latest)[0] || {}).id));
    const rows = state.pubs.filter(p => !(p.kind === 'dashboard' && current.has(p.id)))
      .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
    $('sec-reports').hidden = !rows.length;
    if (!rows.length) { box.replaceChildren(); return; }
    const head = el('tr', null, el('th', { text: 'Title' }), el('th', { text: 'Period' }), el('th', { text: 'Published' }),
      el('th', { class: 'num', text: 'Size' }), el('th', { text: '' }));
    box.replaceChildren(el('table', { class: 'reports' }, el('thead', null, head), el('tbody', null, rows.map(p => el('tr', null,
      el('td', null, el('span', { class: 't', text: p.title }),
        el('span', { class: 'sub', text: [PUB[p.kind], plantName(p.plant_id), p.note].filter(Boolean).join(', ') })),
      el('td', { class: 'nowrap', text: period(p) }),
      el('td', { class: 'nowrap', text: day(p.published_at) }),
      el('td', { class: 'num', text: p.kind === 'dashboard' ? '' : mb(p.size_bytes) }),
      el('td', { class: 'nowrap' }, p.kind === 'dashboard'
        ? el('button', { class: 'linkbtn', type: 'button', text: 'Open', onclick: () => openView(p) })
        : el('button', { class: 'linkbtn', type: 'button', text: 'Download', onclick: ev => download(p, ev.currentTarget) })))))));
  }

  const MIME = { pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  async function download(pub, btn) {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Downloading...';
    try {
      const bytes = await P.download(pub.storage_path);
      const ext = String(pub.file_name).split('.').pop().toLowerCase();
      const url = URL.createObjectURL(new Blob([bytes], { type: MIME[ext] || 'application/octet-stream' }));
      const a = el('a', { href: url, download: pub.file_name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      P.rpc('log_view', { publication: pub.id }).catch(() => {});
      btn.textContent = label;
    } catch (e) {
      if (e.status === 401) { location.replace('index.html'); return; }
      btn.textContent = 'Failed, try again';
    } finally {
      btn.disabled = false;
      setTimeout(() => { if (btn.textContent !== label && !btn.disabled) btn.textContent = label; }, 4000);
    }
  }

  // ---------------------------------------------------------------- viewer
  let frame = null, pendingHtml = null, viewing = null, pushed = false, bridge = null;

  function openView(pub) {
    if (location.hash !== '#view=' + pub.id) { pushed = true; location.hash = 'view=' + pub.id; }
    else showView(pub);
  }

  async function showView(pub) {
    if (viewing === pub.id) return;
    closeFrame();
    viewing = pub.id;
    $('viewer').hidden = false;
    document.body.style.overflow = 'hidden';
    $('v-title').replaceChildren(document.createTextNode(plantName(pub.plant_id) || pub.title),
      el('span', { class: 'meta', text: [pub.title !== plantName(pub.plant_id) ? pub.title : '', period(pub)].filter(Boolean).join(', ') }));
    askReset(pub);
    $('v-loading').hidden = false;
    $('v-bar').style.width = '0';
    $('v-status').textContent = 'Loading the dashboard...';
    try {
      const bytes = await P.download(pub.storage_path, (got, total) => {
        if (viewing !== pub.id) return;
        if (!total) return;                       // size unknown: the bar waits, the line stays "Loading the dashboard..."
        const pct = Math.min(100, got / total * 100);
        $('v-bar').style.width = pct.toFixed(1) + '%';
        // progress in per cent only: clients do not see how large the data behind a dashboard is
        $('v-status').textContent = 'Loading the dashboard, ' + nf.format(Math.floor(pct)) + ' %';
      });
      if (viewing !== pub.id) return;
      $('v-status').textContent = 'Opening...';
      const html = /\.gz$/i.test(pub.storage_path) ? await P.gunzipText(bytes) : new TextDecoder().decode(bytes);
      if (viewing !== pub.id) return;
      pendingHtml = html;
      frame = el('iframe', { title: 'Dashboard ' + (plantName(pub.plant_id) || pub.title), allow: 'fullscreen', referrerpolicy: 'no-referrer' });
      frame.setAttribute('sandbox', SANDBOX);
      frame.src = 'frame.html?v=' + encodeURIComponent((window.PORTAL_CONFIG || {}).version || '');   // this build's frame page, never an old cached one
      bridge = newBridge(frame, pub);
      $('v-body').prepend(frame);
      const mine = frame;
      setTimeout(() => {
        if (frame === mine && pendingHtml !== null) {
          $('v-status').textContent = 'The browser did not open the viewer. Please reload the page, or try another browser.';
        }
      }, 20000);
      P.rpc('log_view', { publication: pub.id }).catch(() => {});
    } catch (e) {
      if (e && e.status === 401) { location.replace('index.html'); return; }
      $('v-status').textContent = 'The dashboard could not be loaded. Please try again, or write to info@lumina-energy.eu.';
    }
  }

  // Messages from the viewer frame. Only its own window counts (not the page itself, not frames inside the
  // dashboard), and the outage-decision messages only once the dashboard has been handed over.
  window.addEventListener('message', e => {
    if (!frame || !e.source || e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
    const type = e.data.type;
    if (type === 'lumina:frame-ready') {
      if (pendingHtml === null) return;
      frame.contentWindow.postMessage({ type: 'lumina:dashboard', html: pendingHtml }, '*');
      pendingHtml = null;
      if (bridge && bridge.frame === frame) bridge.open = true;
      // the loading screen stays until the dashboard is drawn (lumina:dashboard-shown); a large dashboard
      // takes a few seconds to read. Never longer than 30 s, whatever happens in the frame.
      $('v-bar').style.width = '100%';
      $('v-status').textContent = 'Opening...';
      const mine = frame;
      setTimeout(() => { if (frame === mine) $('v-loading').hidden = true; }, 30000);
      return;
    }
    if (type === 'lumina:dashboard-shown') {
      $('v-loading').hidden = true;
      return;
    }
    if (!bridge || bridge.frame !== frame || !bridge.open) return;
    if (type === 'lumina:outage-decisions-request') outageRequest(bridge);
    else if (type === 'lumina:outage-decision') outageDecision(bridge, e.data);
  });

  function closeFrame() {
    if (frame) { frame.remove(); frame = null; }
    bridge = null;
    pendingHtml = null;
    viewing = null;
  }

  // ---------------------------------------------------------------- outage decisions (viewer frame bridge)
  // The dashboard asks for the open plant's outage decisions and sends the owner's choices; the portal
  // stores them through set_outage_decision (which checks membership and the same limits again) and answers
  // with the plant's full current set. The frame never chooses the plant: it is the plant of the open
  // publication. Replies go only to the frame they belong to, and only while it is still open.
  const OD_KEY = /^[A-Za-z0-9 :_.\/()-]{1,120}$/;
  const OD_SET = ['excludable', 'not_excludable'];
  const OD_ALL = ['excludable', 'not_excludable', 'undecided'];
  const OD_REASON_MAX = 300;
  const OD_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;   // control characters; tab and line breaks allowed
  const OD_PAGE = 1000, OD_MAX_PAGES = 50, OD_QUEUE_MAX = 20;
  const OD_MSG = {
    load: 'Your saved decisions could not be loaded. Please reload the page.',
    off: 'Decisions cannot be saved for this dashboard.',
    key: 'This outage could not be identified, so the decision was not saved.',
    decision: 'Unknown decision; choose excludable, not excludable or undecided.',
    reason: 'The reason is too long (300 characters at most) or contains characters that cannot be saved.',
    busy: 'Too many changes at once. Please wait a moment and try again.',
    signedOut: 'Your sign-in has ended, so the decision was not saved. Please sign in again.',
    network: 'No connection, so the decision was not saved. Please try again.',
    denied: 'You do not have access to change decisions for this plant.',
    refused: 'The decision was refused as invalid and not saved.',
    missing: 'Saving decisions is not available yet. Please write to info@lumina-energy.eu.',
    failed: 'The decision could not be saved. Please try again.',
  };

  // Whoever can open a publication is a member of its client (the row rules show nothing else), so every
  // viewer of a plant's dashboard may decide; set_outage_decision checks membership again on each write.
  function newBridge(frameEl, pub) {
    const plantId = typeof pub.plant_id === 'string' && pub.plant_id ? pub.plant_id : null;
    return { frame: frameEl, plantId, canEdit: Boolean(plantId), open: false,
      busy: Promise.resolve(), waiting: 0, requestQueued: false, set: new Map() };
  }

  function odPost(b, msg) {
    if (bridge !== b || frame !== b.frame || !frame.contentWindow) return;   // that dashboard is closed
    frame.contentWindow.postMessage(msg, '*');
  }
  const odError = (b, key, message) => odPost(b, { type: 'lumina:outage-decision-error', key, message });
  const odIso = ts => { const d = new Date(ts); return isNaN(d) ? '' : d.toISOString(); };

  function odSendSet(b) {
    const decisions = Array.from(b.set.values()).sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
    odPost(b, { type: 'lumina:outage-decisions', canEdit: b.canEdit, decisions });
  }

  // one job at a time per frame, so replies come in the order the changes were made
  function odQueue(b, job) {
    if (b.waiting >= OD_QUEUE_MAX) return false;
    b.waiting++;
    b.busy = b.busy.then(job).catch(() => {}).then(() => { b.waiting--; });
    return true;
  }

  async function odLoad(plantId) {
    const out = new Map();
    for (let page = 0, from = 0; page < OD_MAX_PAGES; page++) {
      const rows = await P.select('outage_decisions', 'select=plant_id,key,decision,reason,decided_by_email,decided_at&plant_id=eq.' +
        encodeURIComponent(plantId) + '&order=key.asc&limit=' + OD_PAGE + '&offset=' + from);
      if (!Array.isArray(rows)) throw new P.PortalError('unexpected reply', 500);
      if (!rows.length) break;
      from += rows.length;
      for (const r of rows) {
        if (!r || r.plant_id !== plantId || typeof r.key !== 'string' || !OD_KEY.test(r.key) || !OD_SET.includes(r.decision)) continue;
        out.set(r.key, { key: r.key, decision: r.decision, reason: typeof r.reason === 'string' ? r.reason : '',
          by: typeof r.decided_by_email === 'string' ? r.decided_by_email : '', at: odIso(r.decided_at) });
      }
    }
    return out;
  }

  function outageRequest(b) {
    if (!b.canEdit) { odSendSet(b); return; }   // no plant behind this dashboard: nothing stored, nothing to change
    if (b.requestQueued) return;               // one load already waiting answers this request too
    b.requestQueued = true;
    const queued = odQueue(b, async () => {
      b.requestQueued = false;
      try { b.set = await odLoad(b.plantId); }
      catch (e) { odError(b, '', OD_MSG.load); return; }
      odSendSet(b);
    });
    if (!queued) b.requestQueued = false;
  }

  function outageDecision(b, d) {
    const key = d.key, decision = d.decision, raw = d.reason === undefined || d.reason === null ? '' : d.reason;
    const echo = typeof key === 'string' ? key.slice(0, 120) : '';
    if (typeof key !== 'string' || !OD_KEY.test(key)) return odError(b, echo, OD_MSG.key);
    if (typeof decision !== 'string' || !OD_ALL.includes(decision)) return odError(b, key, OD_MSG.decision);
    const reason = typeof raw === 'string' ? raw.trim() : null;
    if (reason === null || reason.length > OD_REASON_MAX || OD_BAD.test(reason)) return odError(b, key, OD_MSG.reason);
    if (!b.canEdit) return odError(b, key, OD_MSG.off);
    if (!odQueue(b, () => odSave(b, key, decision, reason))) odError(b, key, OD_MSG.busy);
  }

  async function odSave(b, key, decision, reason) {
    try {
      await P.rpc('set_outage_decision', { p_plant: b.plantId, p_key: key, p_decision: decision, p_reason: reason || null });
    } catch (e) {
      const m = String((e && e.message) || '');
      odError(b, key, e.status === 401 ? OD_MSG.signedOut : e.status === 0 ? OD_MSG.network
        : e.status === 404 ? OD_MSG.missing : /not allowed/.test(m) ? OD_MSG.denied
        : /invalid|unknown/.test(m) ? OD_MSG.refused : OD_MSG.failed);
      return;
    }
    try {
      b.set = await odLoad(b.plantId);
    } catch (e) {
      // saved, but the fresh list did not load: apply the change to the last set so the dashboard stays right
      if (decision === 'undecided') b.set.delete(key);
      else b.set.set(key, { key, decision, reason, by: (P.session() || {}).email || '', at: new Date().toISOString() });
    }
    odSendSet(b);
  }

  // ---------------------------------------------------------------- question assistant (prototype, 2026-12-17)
  // A question about the open dashboard goes to the Edge Function "ask", which answers from that dashboard's text only.
  // The conversation lives on this page; the last exchanges go along so a follow-up question has its context.
  // ask.gen counts resets: an answer that comes back after the viewer moved on (or reopened the same dashboard)
  // belongs to an older conversation and is dropped
  const ask = { pub: null, history: [], busy: false, gen: 0 };
  // Ask LuMi (Denis, 2026-12-18, design C of three): a question bar under the dashboard with ready-made questions; a
  // question typed there or a tap on one opens the answer panel and is asked at once
  function askReset(pub) {
    ask.pub = pub; ask.history = []; ask.busy = false; ask.gen++;
    $('ask-send').disabled = false;
    $('ask-log').replaceChildren();
    $('ask-q').value = '';
    askCount();
    $('ask').hidden = true;
    const can = !!(pub && pub.kind === 'dashboard' && state.askable.has(pub.id));
    $('lumi-bar').hidden = !can;
    $('lumi-open').hidden = true;
    const name = pub ? (plantName(pub.plant_id) || '') : '';
    $('lumi-input').placeholder = name ? `Ask LuMi about ${name}` : 'Ask LuMi about this plant';
    $('lumi-input').value = '';
  }
  function askCount() {
    const n = $('ask-q').value.length;
    $('ask-count').textContent = n > 800 ? nf.format(1000 - n) + ' characters left' : '';
  }
  function askToggle(open) {
    $('ask').hidden = !open;
    const can = !!(ask.pub && state.askable.has(ask.pub.id));
    $('lumi-bar').hidden = open || !can;                             // the bar's question moves into the panel
    $('lumi-open').hidden = open || !$('ask-log').children.length;   // back to the answers so far, once there are some
    $('lumi-open').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) $('ask-q').focus();
  }
  function lumiAsk(text) {
    const q = String(text || '').trim();
    if (!q) return;
    askToggle(true);
    $('ask-q').value = q;
    askSend({ preventDefault() {} });
  }
  function askMailto(question) {
    const name = (ask.pub && (plantName(ask.pub.plant_id) || ask.pub.title)) || 'a plant';
    return 'mailto:info@lumina-energy.eu?subject=' + encodeURIComponent('Question about ' + name)
      + '&body=' + encodeURIComponent(question + '\n\n(' + (ask.pub ? ask.pub.title + ', ' + period(ask.pub) : '') + ')');
  }
  async function askSend(ev) {
    ev.preventDefault();
    const question = $('ask-q').value.trim();
    if (!question || ask.busy || !ask.pub) return;
    const pub = ask.pub, gen = ask.gen;
    ask.busy = true;
    $('ask-send').disabled = true;
    const log = $('ask-log');
    log.append(el('div', { class: 'ask-q', text: question }));
    const a = el('div', { class: 'ask-a wait', text: 'Reading the dashboard...' });
    log.append(a);
    log.scrollTop = log.scrollHeight;
    $('ask-q').value = '';
    askCount();
    const more = () => el('a', { class: 'ask-more', href: askMailto(question), text: 'Send this question to Lumina' });
    try {
      const r = await P.fn('ask', { publication: pub.id, question, history: ask.history }) || {};
      if (ask.gen !== gen) return;                                  // the viewer moved on: an older conversation
      a.className = 'ask-a';
      a.replaceChildren(document.createTextNode(String(r.answer || 'No answer came back.')), more());
      if (r.status === 'answered') ask.history.push({ q: question, a: String(r.answer) });
    } catch (e) {
      if (ask.gen !== gen) return;
      if (e && e.status === 401) { location.replace('index.html'); return; }
      a.className = 'ask-a err';
      const msg = e && e.status === 0 ? 'No connection. Please try again.'
        : (e && e.message && e.status && e.status < 500 ? e.message.charAt(0).toUpperCase() + e.message.slice(1) + '.'
          : 'The assistant did not answer. Please try again, or send the question to Lumina.');
      a.replaceChildren(document.createTextNode(msg), more());
    } finally {
      if (ask.gen === gen) { ask.busy = false; $('ask-send').disabled = false; log.scrollTop = log.scrollHeight; }
    }
  }
  $('lumi-bar').addEventListener('submit', ev => { ev.preventDefault(); const v = $('lumi-input').value; $('lumi-input').value = ''; lumiAsk(v); });
  $('lumi-chips').addEventListener('click', ev => { const b = ev.target.closest('.lumi-chip'); if (b) lumiAsk(b.textContent); });
  $('lumi-open').addEventListener('click', () => askToggle(true));
  $('ask-close').addEventListener('click', () => askToggle(false));
  $('ask-form').addEventListener('submit', askSend);
  $('ask-q').addEventListener('input', askCount);
  $('ask-q').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('ask-form').requestSubmit(); } });

  function hideView() {
    askReset(null);
    closeFrame();
    pushed = false;
    $('viewer').hidden = true;
    document.body.style.overflow = '';
  }

  function route() {
    if (location.hash === '#access') {
      hideView();
      if (state.admin) showAccess();
      else { history.replaceState(null, '', location.pathname + location.search); hideAccess(); }
      return;
    }
    hideAccess();
    const m = /^#view=([0-9a-f-]{36})$/i.exec(location.hash);
    const pub = m && state.pubs.find(p => p.id === m[1] && p.kind === 'dashboard');
    if (pub) showView(pub); else hideView();
  }
  window.addEventListener('hashchange', route);

  // ---------------------------------------------------------------- Access page (2026-12-11; assets/access.js)
  function showAccess() {
    if (!$('access').hidden) return;
    $('overview').hidden = true;
    $('org').hidden = true;
    $('to-access').setAttribute('aria-current', 'page');
    window.scrollTo(0, 0);
    window.PortalAccess.show();
  }
  function hideAccess() {
    if ($('access').hidden) return;
    window.PortalAccess.hide();
    $('overview').hidden = false;
    $('org').hidden = state.orgs.length < 2;
    $('to-access').removeAttribute('aria-current');
    document.title = state.org ? state.org.name + ' | Lumina Energy client portal' : 'Lumina Energy client portal';
    if (state.reload) { state.reload = false; loadOrgs(); }    // a saved change may have been this person's own access
  }
  $('ax-back').addEventListener('click', e => {
    e.preventDefault();
    history.pushState(null, '', location.pathname + location.search);
    route();
    window.scrollTo(0, 0);
  });

  $('v-back').addEventListener('click', () => {
    if (pushed) { pushed = false; history.back(); }
    else { history.replaceState(null, '', location.pathname + location.search); hideView(); }
  });
  $('v-full').addEventListener('click', () => { if (frame && frame.requestFullscreen) frame.requestFullscreen().catch(() => {}); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || $('viewer').hidden || document.fullscreenElement) return;
    if (!$('ask').hidden && $('ask').contains(document.activeElement)) { askToggle(false); if (!$('lumi-bar').hidden) $('lumi-input').focus(); return; }   // Escape in the panel closes the panel only   // Escape in the question panel closes the panel only
    $('v-back').click();
  });

  // ---------------------------------------------------------------- sign out
  $('signout').addEventListener('click', async () => { await P.signOut(false); location.replace('index.html'); });
  $('signout-all').addEventListener('click', async () => { await P.signOut(true); location.replace('index.html'); });

  start();
})();
