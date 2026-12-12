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

  const state = { orgs: [], org: null, plants: [], pubs: [], findings: [], plantById: {}, summaries: {}, admin: false, reload: false };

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
    const [plants, pubs, findings, sums] = await Promise.allSettled([
      P.select('plants', 'select=id,name,kind,capacity_mwp,energy_mwh,country&' + q + '&order=name.asc'),
      P.select('publications', 'select=id,plant_id,kind,title,period_start,period_end,storage_path,file_name,size_bytes,note,published_at&' + q + '&order=published_at.desc'),
      P.select('findings', 'select=id,plant_id,ref,title,category,eur_per_year,kwh_per_year,action,status,status_note,status_at,first_seen&' + q),
      // portfolio figures; a project without the summary column (migration 2026-12-08 not run) answers with an error
      P.select('publications', 'select=id,summary&kind=eq.dashboard&' + q),
    ]);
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

  // ---------------------------------------------------------------- portfolio (2026-12-08)
  // The rating letters carry the dashboards' energy-label colours (portal.css .rt-A to .rt-F; the page rules allow no inline styles).
  // One line per plant, Solar PV and battery storage apart, worst first, and above them the issues to act on across
  // the portfolio. It is also the plant list: every plant has its row, with or without figures, the dashboard opens
  // from the row and the latest report downloads from it. Every figure is the plant's dashboard's own (tools/plant_summary.mjs reads it from the dashboard
  // when it is published), so the overview and the dashboard never disagree. Text goes in as text.
  const LEVELS = [['plant', 'Plant', 'whole plant'], ['inv', 'Inverter', 'inverters'], ['str', 'String', 'strings'], ['data', 'Data', 'monitoring and data']];
  const SEV = { alarm: 0, watch: 1, info: 2 };
  const RANK = { act: 0, watch: 1, good: 2, none: 3 };
  const STATE_TXT = { act: 'Action', watch: 'Watch', good: 'Good', none: '–' };
  const STALE_DAYS = 35;
  const pf = { sort: { pv: null, bess: null }, all: false, any: false };
  const fin = v => typeof v === 'number' && isFinite(v);
  const minus = v => (v < 0 ? '−' : '');
  const p1 = (v, d) => fin(v) ? minus(v) + Math.abs(v).toFixed(d == null ? 1 : d) + ' %' : '—';
  const sp1 = v => fin(v) ? (v > 0 ? '+' : '') + p1(v) : '—';
  const kwhTxt = v => fin(v) ? minus(v) + nf.format(Math.abs(Math.round(v))) + ' kWh' : '—';
  const eurTxt = v => fin(v) ? minus(v) + '€ ' + nf.format(Math.abs(Math.round(v))) : '—';
  const cls = v => !fin(v) || Math.abs(v) < 0.05 ? '' : v < 0 ? 'neg' : 'pos';
  const daysOld = d => { const t = Date.parse(d + 'T00:00:00Z'); return isNaN(t) ? null : Math.floor((Date.now() - t) / 864e5); };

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
  // Action: PV rated D or worse (the plant itself lost more than 6 % of its P50), battery status bad. Watch: PV rated C
  // or an alarm still present, battery status warn.
  function pfState(r) {
    const s = r.s;
    if (!s) return 'none';
    if (r.kind === 'bess') return s.status === 'bad' ? 'act' : (s.status === 'warn' || s.status === 'watch') ? 'watch' : 'good';
    if (!s.rating) return 'none';
    if ('DEF'.indexOf(s.rating.letter) >= 0) return 'act';
    const alarm = ((s.findings || {}).items || []).some(i => i.sev === 'alarm');
    return s.rating.letter === 'C' || alarm ? 'watch' : 'good';
  }
  const presentN = s => { const p = (s.findings || {}).present; return p ? LEVELS.reduce((a, l) => a + (p[l[0]] || 0), 0) : null; };

  function pfClear() {
    ['pf-top', 'pf-focus', 'pf-pv', 'pf-bess'].forEach(id => $(id).replaceChildren());
    ['pf-top', 'pf-focus', 'pf-foot'].forEach(id => { $(id).hidden = true; });
  }
  function renderPortfolio() {
    const rows = pfRows();
    pf.any = rows.some(r => r.s);
    $('pf-msg').replaceChildren(...(rows.length ? [] : [el('p', { class: 'empty', text: 'No plants yet.' })]));
    // without any figures (none published yet, or a project before the portfolio column) it is the plain plant list
    ['pf-top', 'pf-focus', 'pf-foot'].forEach(id => { $(id).hidden = !pf.any; });
    const pv = rows.filter(r => r.kind === 'pv'), bess = rows.filter(r => r.kind === 'bess');
    if (pf.any) { pfTop(pv, bess); pfFocus(rows); }
    pfGroup('pf-pv', pv, 'pv');
    pfGroup('pf-bess', bess, 'bess');
    if (!pf.any) return;
    const gen = rows.map(r => r.s && r.s.generated_at).filter(Boolean).sort().pop();
    $('pf-foot').textContent = 'Each figure is the one on the plant’s dashboard, for the dashboard’s own period, '
      + 'with commercial switch-offs left out (prices of 0 €/MWh or less, or the BRP or marketer). Periods differ between plants, '
      + 'so the figures are not added up. What needs attention: the solar issues still present at the end of each period and the '
      + 'battery alarms and watch items; alarms first, then the plants that need action, then the value lost.'
      + (gen ? ' Figures read ' + day(gen) + '.' : '');
  }

  function pfTop(pv, bess) {
    const all = pv.concat(bess);
    const mwp = pv.reduce((a, r) => a + (Number(r.pl.capacity_mwp) || 0), 0);
    const kwh = bess.reduce((a, r) => a + (Number(r.pl.energy_mwh) || 0) * 1000, 0);
    const act = all.filter(r => r.state === 'act');
    const why = r => r.kind === 'pv' ? 'rating ' + r.s.rating.letter
      : ((((r.s.findings || {}).items || []).find(i => i.sev === 'alarm') || {}).title || 'needs action');
    const tally = rows => { const c = {}; rows.forEach(r => { if (r.s && r.s.rating) c[r.s.rating.letter] = (c[r.s.rating.letter] || 0) + 1; }); return c; };
    const cnt = tally(pv), bcnt = tally(bess), bRated = Object.keys(bcnt).length > 0;
    const scale = (c, what) => el('div', { class: 'pf-scale', role: 'img',
      'aria-label': ['A', 'B', 'C', 'D', 'E', 'F'].map(L => (c[L] || 0) + (what ? ' ' + what : '') + ' rated ' + L).join(', ') },
      ['A', 'B', 'C', 'D', 'E', 'F'].map(L => el('span', null,
        el('b', { class: 'rt-' + L + (c[L] ? ' on' : ''), text: L }),
        el('i', { text: c[L] ? String(c[L]) : '–' }))));
    const st = k => bess.filter(r => r.state === k).length;
    const blk = (k, ...kids) => el('div', null, el('div', { class: 'pf-k', text: k }), ...kids);
    $('pf-top').replaceChildren(
      blk('Plants', el('div', { class: 'pf-big', text: String(all.length) }),
        el('div', { class: 'pf-s' }, [pv.length ? nf1.format(mwp) + ' MWp solar PV' + (pv.length > 1 ? ', ' + pv.length + ' plants' : '') : '',
          bess.length ? nf.format(kwh) + ' kWh battery storage' + (bess.length > 1 ? ', ' + bess.length + ' sites' : '') : '']
          .filter(Boolean).map(t => el('span', { class: 'ln', text: t })))),
      blk('Need action', el('div', { class: 'pf-big' + (act.length ? ' act' : ''), text: String(act.length) }),
        el('div', { class: 'pf-s' }, act.length ? act.map(r => el('span', { class: 'ln' }, el('b', { text: r.pl.name }), ', ' + why(r)))
          : el('span', { class: 'ln', text: 'No plant rated D or worse, no battery alarm' }))),
      blk('Solar PV ratings', scale(cnt, ''),
        el('div', { class: 'pf-s mute', text: 'A best, F worst: the shortfall the plant caused, in % of its P50' })),
      bRated
        // battery client editions from 2026-12-12 carry a rating: the same strip as PV, the status counts in one line below
        ? blk('Battery ratings', scale(bcnt, 'sites'),
            el('div', { class: 'pf-s mute', text: 'A best, F worst: the output the battery could not deliver for technical reasons, in % of its potential' }),
            el('div', { class: 'pf-states inline' },
              [['act', 'need action'], ['watch', 'to watch'], ['good', 'good']].map(([k, t]) => el('span', { class: 'pf-st sm ' + k + (st(k) ? '' : ' z') },
                el('b', { text: String(st(k)) }), t))))
        : blk('Battery storage', el('div', { class: 'pf-states' },
            [['act', 'need action'], ['watch', 'to watch'], ['good', 'good']].map(([k, t]) => el('span', { class: 'pf-st ' + k + (st(k) ? '' : ' z') },
              el('b', { text: String(st(k)) }), t))),
            el('div', { class: 'pf-s mute', text: bess.length ? 'From each battery dashboard’s verdict' : 'No battery storage' })));
  }

  // The issues to act on across the portfolio: alarms first, then the plants that need action, then by value lost.
  function pfFocus(rows) {
    const items = [];
    rows.forEach(r => { if (r.s && r.s.findings) (r.s.findings.items || []).forEach(i => items.push({ r, i })); });
    const box = $('pf-focus');
    if (!items.length) { box.replaceChildren(); return; }
    const num = v => (fin(v) ? v : -1);
    items.sort((a, b) => (SEV[a.i.sev] ?? 3) - (SEV[b.i.sev] ?? 3) || RANK[a.r.state] - RANK[b.r.state]
      || num(b.i.eur) - num(a.i.eur) || num(b.i.kwh) - num(a.i.kwh));
    const SHOW = 6, shown = pf.all ? items : items.slice(0, SHOW);
    const head = el('div', { class: 'pf-gh' }, el('h3', { text: 'What needs attention' }),
      el('span', { class: 'pf-gm', text: items.length + (items.length === 1 ? ' issue' : ' issues, most urgent first') }));
    const list = el('div', { class: 'pf-focus', role: 'list' }, shown.map(({ r, i }) => {
      const lvl = r.kind === 'bess' ? 'Battery' : (LEVELS.find(l => l[0] === i.level) || [, 'Plant'])[1];
      // a short second line: where and since; the likely cause only when the title does not already say it
      const words = t => (String(t).toLowerCase().match(/[a-z]{5,}/g) || []);
      const said = i.cause && words(i.cause).some(w => words(i.title).indexOf(w) >= 0);
      const sub = r.kind === 'bess' ? ''
        : [[i.where && i.where !== 'Plant' ? i.where : '', i.since ? 'since ' + i.since : ''].filter(Boolean).join(', '),
          i.cause && !said ? 'likely cause: ' + i.cause.charAt(0).toLowerCase() + i.cause.slice(1) : ''].filter(Boolean).join(', ');
      const go = r.dash ? () => openView(r.dash) : null;
      return el('div', { class: 'pf-fi' + (go ? ' go' : ''), role: 'listitem' },
        el('span', { class: 'pf-dot ' + (i.sev || 'info'), title: i.sev === 'alarm' ? 'Alarm' : i.sev === 'watch' ? 'To watch' : 'Information' }),
        el('div', { class: 'pf-fw' }, el('span', { class: 'pf-pl', text: r.pl.name }), el('span', { class: 'pf-lv', text: lvl })),
        el('div', { class: 'pf-ft' }, el('span', { class: 't', text: i.title }), sub && el('span', { class: 'sub', text: sub })),
        el('div', { class: 'pf-fv' },
          fin(i.eur) ? el('span', { class: 'v', text: eurTxt(i.eur) }) : null,
          fin(i.kwh) ? el('span', { class: fin(i.eur) ? 'sub' : 'v', text: (r.kind === 'bess' ? 'about ' : '') + kwhTxt(i.kwh) }) : null,
          r.kind === 'bess' && fin(i.kwh) && i.kwh_what ? el('span', { class: 'sub', text: 'storage ' + i.kwh_what }) : null,
          !fin(i.eur) && !fin(i.kwh) ? el('span', { class: 'sub', text: r.kind === 'bess' ? (i.kwh_note || 'not quantified') : 'no energy lost' }) : null),
        el('div', { class: 'pf-who', text: i.who || '' }),
        go ? el('button', { class: 'linkbtn pf-open', type: 'button', text: 'Open', 'aria-label': 'Open the dashboard of ' + r.pl.name, onclick: go }) : el('span'));
    }));
    const more = items.length > SHOW ? el('button', { class: 'linkbtn pf-more', type: 'button',
      text: pf.all ? 'Show the first ' + SHOW : 'Show all ' + items.length, onclick: () => { pf.all = !pf.all; pfFocus(rows); } }) : null;
    box.replaceChildren(head, list, more || '');
  }

  // ---------- one group (Solar PV or battery storage): a header row that sorts, one row per plant
  const COLS = {
    pv: [
      ['state', 'Rating', r => r.s && r.s.rating ? r.s.rating.pct : null],
      ['name', 'Plant', r => r.pl.name],
      ['energy', 'Energy vs plan', r => r.s && r.s.energy ? r.s.energy.vs_plan_pct : null],
      ['pr', 'Performance ratio', r => r.s && r.s.pr && fin(r.s.pr.pct) && fin(r.s.pr.plan_pct) ? r.s.pr.pct - r.s.pr.plan_pct : null],
      ['avail', 'Availability', r => r.s && r.s.availability ? r.s.availability.technical_pct : null],
      ['issues', 'Present issues', r => r.s ? presentN(r.s) : null],
      ['lost', 'Lost in the period', r => r.s && r.s.findings ? r.s.findings.eur : null],
    ],
    bess: [
      ['state', 'Status', r => -RANK[r.state]],
      ['name', 'Site', r => r.pl.name],
      ['soh', 'State of health', r => r.s && r.s.soh ? r.s.soh.pct : null],
      ['rte', 'Efficiency', r => r.s ? r.s.rte_pct : null],
      ['avail', 'Availability', r => r.s && r.s.availability ? r.s.availability.pct : null],
      ['usable', 'Usable now', r => r.s && r.s.usable && r.s.usable.now_kwh && r.s.usable.start_kwh ? r.s.usable.now_kwh / r.s.usable.start_kwh : null],
      ['issues', 'Findings', r => r.s && r.s.findings ? r.s.findings.alarm * 100 + r.s.findings.watch : null],
    ],
  };
  // worst first: the state, then the rating's share (PV: of P50, battery: of its potential output), then (battery) the alarms
  function pfPriority(kind) {
    const share = r => r.s && r.s.rating ? r.s.rating.pct : -1;
    return (a, b) => RANK[a.state] - RANK[b.state]
      || share(b) - share(a)
      || (kind === 'pv' ? 0 : (((b.s || {}).findings || {}).alarm || 0) - (((a.s || {}).findings || {}).alarm || 0))
      || a.pl.name.localeCompare(b.pl.name);
  }

  function pfGroup(id, rows, kind) {
    const box = $(id);
    if (!rows.length) { box.replaceChildren(); return; }
    const rated = kind === 'bess' && rows.some(r => r.s && r.s.rating);
    const cols = rated ? [['state', 'Rating', r => r.s && r.s.rating ? r.s.rating.pct : null]].concat(COLS.bess.slice(1)) : COLS[kind],
      srt = pf.sort[kind];
    let list = rows.slice().sort(pfPriority(kind));
    if (srt) {
      const f = cols.find(c => c[0] === srt.key)[2];
      list.sort((a, b) => {
        const x = f(a), y = f(b);
        if (x == null || y == null) return (x == null) - (y == null);
        return (typeof x === 'string' ? x.localeCompare(y) : x - y) * srt.dir;
      });
    }
    const mwp = rows.reduce((a, r) => a + (Number(r.pl.capacity_mwp) || 0), 0);
    const kw = rows.reduce((a, r) => a + ((r.s && r.s.power_kw) || 0), 0);
    const kwh = rows.reduce((a, r) => a + (Number(r.pl.energy_mwh) || 0) * 1000, 0);
    const meta = kind === 'pv' ? rows.length + (rows.length === 1 ? ' plant, ' : ' plants, ') + nf1.format(mwp) + ' MWp'
      : rows.length + (rows.length === 1 ? ' site, ' : ' sites, ') + (kw ? nf1.format(kw / 1000) + ' MW, ' : '') + nf.format(kwh) + ' kWh';
    const legend = kind === 'pv' ? el('span', { class: 'pf-legend' }, 'Present issues by level:', LEVELS.map(l => el('span', { class: 'lg lv-' + l[0], text: l[2] })))
      : el('span', { class: 'pf-legend' }, 'Findings:', el('span', { class: 'lg lv-alarm', text: 'alarm' }), el('span', { class: 'lg lv-watch', text: 'to watch' }));
    const head = el('div', { class: 'pf-gh' }, el('h3', { text: kind === 'pv' ? 'Solar PV' : 'Battery storage' }), el('span', { class: 'pf-gm', text: meta }), legend);
    const hdr = el('div', { class: 'pf-row pf-hdr ' + kind, role: 'row' }, cols.map(([key, label]) => {
      const on = srt && srt.key === key;
      return el('button', { type: 'button', class: 'pf-sort' + (on ? ' on' : ''), role: 'columnheader',
        'aria-sort': on ? (srt.dir > 0 ? 'ascending' : 'descending') : 'none', title: 'Sort by ' + label.toLowerCase(),
        onclick: () => {
          const cur = pf.sort[kind];
          // the first click puts the worst first (status, issues and losses: highest first; the rest: lowest first);
          // again reverses; a third click returns to the priority order
          const first = key === 'state' || key === 'issues' || key === 'lost' ? -1 : 1;
          pf.sort[kind] = !cur || cur.key !== key ? { key, dir: first } : cur.dir === first ? { key, dir: -first } : null;
          pfGroup(id, rows, kind);
        } }, label, el('i', { class: 'ar', 'aria-hidden': 'true', text: on ? (srt.dir > 0 ? '↑' : '↓') : '' }));
    }), el('span'));
    const figs = rows.some(r => r.s);
    box.replaceChildren(figs ? head : el('div', { class: 'pf-gh' }, el('h3', { text: kind === 'pv' ? 'Solar PV' : 'Battery storage' }), el('span', { class: 'pf-gm', text: meta })),
      el('div', { class: 'pf-table', role: 'table', 'aria-label': kind === 'pv' ? 'Solar PV plants' : 'Battery storage sites' },
        figs ? hdr : null, list.map(r => kind === 'pv' ? pvRow(r) : bessRow(r))));
  }

  function rowShell(r, kind, cells, note) {
    const go = r.dash ? () => openView(r.dash) : null;
    // each figure carries its column name, shown above it where the header row is hidden (narrow screens)
    if (cells.length === COLS[kind].length) cells.forEach((c, i) => { if (i >= 2) c.setAttribute('data-label', COLS[kind][i][1]); });
    // what the plant list had: the findings still open in the list below and the latest report
    const rep = state.pubs.filter(p => p.plant_id === r.pl.id && p.kind === 'report').sort(latest)[0];
    const nOpen = state.findings.filter(f => f.plant_id === r.pl.id && (f.status === 'open' || f.status === 'in_progress')).length;
    const extra = nOpen ? el('span', { class: 'pf-fl', text: nOpen + (nOpen === 1 ? ' finding' : ' findings') + ' open or in progress in the list below' }) : null;
    const acts = rep ? el('span', { class: 'pf-acts' }, el('button', { class: 'btn ghost small', type: 'button', text: 'Latest report',
      title: [rep.title, period(rep)].filter(Boolean).join(', '), onclick: ev => { ev.stopPropagation(); download(rep, ev.currentTarget); } })) : null;
    const kids = [].concat(note || [], extra || [], acts || []);
    const row = el('div', { class: 'pf-row ' + kind + (go ? ' go' : '') + (r.state === 'act' ? ' act' : ''), role: 'row',
      tabindex: go ? '0' : null, 'aria-label': go ? 'Open the dashboard of ' + r.pl.name : null },
      cells, el('span', { class: 'pf-chev', 'aria-hidden': 'true', text: go ? '›' : '' }),
      kids.length ? el('div', { class: 'pf-note' }, kids) : null);
    if (go) {
      row.addEventListener('click', e => { if (!e.target.closest('button')) go(); });
      row.addEventListener('keydown', e => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(); } });
    }
    return row;
  }
  const cell = (main, cl, ...subs) => el('div', { class: 'pf-c', role: 'cell' }, el('span', { class: 'pf-v ' + (cl || '') }, main), ...subs.filter(Boolean).map(x => typeof x === 'string' ? el('span', { class: 'pf-sub', text: x }) : x));
  function plantCell(r, facts) {
    const s = r.s, per = s && s.period;
    const old = per && per.data_to ? daysOld(per.data_to) : null;
    return el('div', { class: 'pf-c pf-name', role: 'cell' }, el('span', { class: 'n', text: r.pl.name }),
      el('span', { class: 'pf-sub', text: facts }),
      per && per.from ? el('span', { class: 'pf-sub' }, per.from + ' to ' + (per.data_to || per.to),
        old != null && old > STALE_DAYS ? el('span', { class: 'stale', text: ', data ' + old + ' days old' }) : '') : null);
  }

  // a plant without portfolio figures: its dashboard and when it was published, as the plant list had it
  function noFigures(r) {
    const d = r.dash;
    return el('div', { class: 'pf-c pf-span', role: 'cell' }, d
      ? ['Dashboard ', el('b', { text: period(d) || day(d.published_at) }), ', published ' + day(d.published_at)
        + (pf.any ? '. Its portfolio figures come with the next dashboard update.' : '')]
      : 'No dashboard published yet.');
  }

  function pvRow(r) {
    const s = r.s, pl = r.pl;
    const facts = [pl.capacity_mwp ? nf1.format(pl.capacity_mwp) + ' MWp' : '', pl.energy_mwh ? nf.format(pl.energy_mwh * 1000) + ' kWh storage' : '',
      pl.country].filter(Boolean).join(', ');
    if (!s) return rowShell(r, 'pv', [el('div', { class: 'pf-c pf-badge', role: 'cell' }, el('span', { class: 'pf-letter none', title: 'No figures', text: '–' })),
      plantCell(r, facts), noFigures(r)]);
    const rt = s.rating, L = rt && rt.letter;
    const badge = el('div', { class: 'pf-c pf-badge', role: 'cell' },
      el('span', { class: 'pf-letter' + (L ? ' rt-' + L : ' none') + (rt && rt.indicative ? ' ind' : ''),
        title: rt ? 'Rating ' + L + (rt.indicative ? ', indicative (period shorter than three months)' : '') + ': the plant produced ' + nf1.format(rt.pct)
          + ' % of its P50 less than the measured weather allowed (commercial switch-offs left out). A up to 2 %, B up to 4 %, C up to 6 %, D up to 8 %, E up to 12 %, F above.' : 'No rating',
        text: L || '–' }),
      el('span', { class: 'pf-sub', text: rt ? nf1.format(rt.pct) + ' % of P50' : '' }));
    const en = s.energy || {}, pr = s.pr || {}, av = s.availability || {}, f = s.findings || {}, wf = s.waterfall || {};
    const lacks = k => (s.missing || []).indexOf(k) >= 0 || !s[k];      // a dashboard built before that figure existed
    const OLD = 'not in this dashboard version';
    const conf = s.confidence && s.confidence.level !== 'high'
      ? el('span', { class: 'pf-flag', title: 'Uncertain: ' + (s.confidence.reasons || []).join('; ') + '. This figure depends on the irradiance sensors.', text: '!' }) : null;
    const prD = fin(pr.pct) && fin(pr.plan_pct) ? pr.pct - pr.plan_pct : null;
    const chips = el('div', { class: 'pf-chips', role: 'img', 'aria-label': LEVELS.map(l => ((f.present || {})[l[0]] || 0) + ' ' + l[2]).join(', ') },
      LEVELS.map(l => { const n = (f.present || {})[l[0]] || 0;
        return el('span', { class: 'ch lv-' + l[0] + (n ? '' : ' z'), title: n + ' present issue' + (n === 1 ? '' : 's') + ', ' + l[2], text: String(n) }); }));
    const notLoc = fin(wf.not_located_kwh) && wf.not_located_kwh < 0 ? wf.not_located_kwh : null;
    const top = (f.items || []).filter(i => i.level !== 'data').sort((a, b) => (b.eur || 0) - (a.eur || 0))[0]
      || (f.items || [])[0];
    const note = lacks('findings') ? [el('span', { class: 'k', text: 'Present issues' }), el('span', { text: 'The Findings figures come with the next dashboard update.' })]
      : top ? [el('span', { class: 'k', text: 'Largest present issue' }), el('span', { text: top.title + (top.where && top.where !== 'Plant' ? ', ' + top.where : '')
      + (fin(top.kwh) ? ', ' + kwhTxt(top.kwh) : '') + (top.who ? ' (' + top.who + ')' : '') })]
      : [el('span', { class: 'k', text: 'Present issues' }), el('span', { text: 'Nothing present at the end of the period.' })];
    return rowShell(r, 'pv', [badge, plantCell(r, facts),
      cell(sp1(en.vs_plan_pct), cls(en.vs_plan_pct), fin(en.vs_weather_pct) ? sp1(en.vs_weather_pct) + ' against the measured weather' : '',
        el('span', { class: 'pf-sub' }, kwhTxt(en.without_switch_offs_kwh))),
      cell([p1(pr.pct), conf], cls(prD), fin(pr.plan_pct) ? 'plan ' + p1(pr.plan_pct) : 'no plan value'),
      lacks('availability') ? cell('\u2014', '', OLD) : cell(p1(av.technical_pct), '', 'technical', fin(av.all_pct) ? p1(av.all_pct) + ' including all curtailments' : ''),
      lacks('findings') ? cell('\u2014', '', OLD) : el('div', { class: 'pf-c', role: 'cell' }, chips),
      lacks('findings') ? cell('\u2014', '', OLD, notLoc != null ? kwhTxt(-notLoc) + ' not yet located' : '')
        : cell(eurTxt(f.eur), '', fin(f.kwh) ? kwhTxt(f.kwh) + ' counted' : '', notLoc != null ? kwhTxt(-notLoc) + ' not yet located' : '')], note);
  }

  function bessRow(r) {
    const s = r.s, pl = r.pl;
    const facts = [s && s.power_kw ? nf1.format(s.power_kw / 1000) + ' MW' : '', pl.energy_mwh ? nf.format(pl.energy_mwh * 1000) + ' kWh' : '', pl.country].filter(Boolean).join(', ');
    const rt = s && s.rating, L = rt && rt.letter;
    const badge = L
      ? el('div', { class: 'pf-c pf-badge', role: 'cell' },
          el('span', { class: 'pf-letter rt-' + L,
            title: 'Rating ' + L + ': the battery could not deliver ' + nf1.format(rt.pct) + ' % of its potential output for technical reasons.'
              + ' A up to 2 %, B up to 4 %, C up to 6 %, D up to 8 %, E up to 12 %, F above.', text: L }),
          el('span', { class: 'pf-sub', text: nf1.format(rt.pct) + ' % of potential' }))
      : el('div', { class: 'pf-c pf-badge', role: 'cell' }, el('span', { class: 'pf-state ' + r.state, text: STATE_TXT[r.state] }));
    if (!s) return rowShell(r, 'bess', [badge, plantCell(r, facts), noFigures(r)]);
    const soh = s.soh || {}, av = s.availability || {}, us = s.usable || {}, f = s.findings || {};
    const chips = el('div', { class: 'pf-chips', role: 'img', 'aria-label': (f.alarm || 0) + ' alarms, ' + (f.watch || 0) + ' to watch' },
      el('span', { class: 'ch lv-alarm' + (f.alarm ? '' : ' z'), title: (f.alarm || 0) + ' alarm' + (f.alarm === 1 ? '' : 's'), text: String(f.alarm || 0) }),
      el('span', { class: 'ch lv-watch' + (f.watch ? '' : ' z'), title: (f.watch || 0) + ' to watch', text: String(f.watch || 0) }));
    const note = s.headline ? [el('span', { class: 'k', text: 'Verdict' }), el('span', { text: s.headline })] : null;
    return rowShell(r, 'bess', [badge, plantCell(r, facts),
      cell(p1(soh.pct), '', fin(soh.rate_pct_yr) ? sp1(soh.rate_pct_yr).replace(' %', ' %/yr') + (soh.provisional ? ', provisional' : '') : '', soh.basis === 'measured' ? 'measured capacity' : 'reported by the battery'),
      cell(p1(s.rte_pct), '', 'round trip, including auxiliaries'),
      cell(p1(av.pct, 2), '', 'of the storage capacity', av.excluded ? 'technical ' + p1(av.technical_pct, 2) : ''),
      cell(kwhTxt(us.now_kwh), us.racks_off ? 'neg' : '', us.racks_off ? us.racks_off + ' of ' + us.racks + ' racks out of service' : fin(us.start_kwh) ? 'of ' + kwhTxt(us.start_kwh) + ' at the start' : ''),
      el('div', { class: 'pf-c', role: 'cell' }, chips, el('span', { class: 'pf-sub', text: fin(f.info) && f.info ? f.info + ' for information' : '' }))], note);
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

    const openOnes = all.filter(f => f.status === 'open' || f.status === 'in_progress');
    const openEur = openOnes.reduce((s, f) => s + (Number(f.eur_per_year) || 0), 0);
    $('f-totals').replaceChildren(...(all.length ? [
      el('div', null, el('b', { text: nf.format(openOnes.length) }), 'open or in progress'),
      el('div', null, el('b', { text: nf.format(openEur) }), 'EUR/yr still open'),
      el('div', null, el('b', { text: nf.format(all.filter(f => f.status === 'fixed').length) }), 'fixed'),
    ] : []));

    const box = $('findings');
    $('sec-findings').hidden = !all.length;           // nothing published: the section stays out of the way
    if (!all.length) { box.replaceChildren(); return; }
    if (!rows.length) { box.replaceChildren(el('p', { class: 'empty', text: 'No findings match this filter.' })); return; }
    const head = el('tr', null, el('th', { text: 'Finding' }), el('th', { class: 'num', text: 'Loss, EUR/yr' }),
      el('th', { class: 'num', text: 'Loss, kWh/yr' }), el('th', { text: 'Recommended action' }), el('th', { text: 'Status' }));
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
    const all = state.findings;
    const openOnes = all.filter(f => f.status === 'open' || f.status === 'in_progress');
    const vals = $('f-totals').querySelectorAll('b');
    if (vals.length === 3) {
      vals[0].textContent = nf.format(openOnes.length);
      vals[1].textContent = nf.format(openOnes.reduce((s, f) => s + (Number(f.eur_per_year) || 0), 0));
      vals[2].textContent = nf.format(all.filter(f => f.status === 'fixed').length);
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

  function hideView() {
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
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('viewer').hidden && !document.fullscreenElement) $('v-back').click(); });

  // ---------------------------------------------------------------- sign out
  $('signout').addEventListener('click', async () => { await P.signOut(false); location.replace('index.html'); });
  $('signout-all').addEventListener('click', async () => { await P.signOut(true); location.replace('index.html'); });

  start();
})();
