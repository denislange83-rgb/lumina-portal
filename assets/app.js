/* Lumina Energy client portal: overview (plants, findings, reports) and the dashboard viewer.
   All text from the database goes into the page as text, never as markup. */
'use strict';
(function () {
  if (window.top !== window.self) { document.body.textContent = ''; return; }   // never inside another site's frame
  const P = window.Portal;
  const $ = id => document.getElementById(id);
  const ORG_KEY = 'lumina.portal.org';
  const SANDBOX = 'allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox allow-modals';

  const KIND = { pv: 'Solar PV', bess: 'Battery storage', 'pv+bess': 'Solar PV and battery storage' };
  const PUB = { dashboard: 'Dashboard', report: 'Report', document: 'Document' };
  const STATUS = [['open', 'Open'], ['in_progress', 'In progress'], ['fixed', 'Fixed'], ['not_a_fault', 'Not a fault']];
  const STATUS_LBL = Object.fromEntries(STATUS);
  const nf = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });

  const state = { orgs: [], org: null, plants: [], pubs: [], findings: [], plantById: {} };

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
  const capacity = pl => [pl.capacity_mwp && nf1.format(pl.capacity_mwp) + ' MWp', pl.energy_mwh && nf1.format(pl.energy_mwh) + ' MWh'].filter(Boolean).join(', ');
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
    try {
      state.orgs = await P.select('orgs', 'select=id,slug,name&order=name.asc');
    } catch (e) { fail(e, 'plants'); return; }
    if (!state.orgs.length) {
      $('org-name').textContent = 'No access yet';
      $('org-sub').textContent = 'Your account is not linked to a client yet. Please write to info@lumina-energy.eu.';
      ['plants', 'findings', 'reports'].forEach(id => $(id).replaceChildren(el('p', { class: 'empty', text: 'Nothing to show.' })));
      return;
    }
    let saved = '';
    try { saved = localStorage.getItem(ORG_KEY) || ''; } catch (e) { /* storage blocked */ }
    state.org = state.orgs.find(o => o.id === saved) || state.orgs[0];
    if (state.orgs.length > 1) {
      const sel = $('org');
      sel.replaceChildren(...state.orgs.map(o => el('option', { value: o.id, text: o.name })));
      sel.value = state.org.id;
      sel.hidden = false;
      sel.addEventListener('change', () => {
        state.org = state.orgs.find(o => o.id === sel.value);
        try { localStorage.setItem(ORG_KEY, state.org.id); } catch (e) { /* storage blocked */ }
        loadOrg();
      });
    }
    await loadOrg();
    route();
  }

  async function loadOrg() {
    const o = state.org;
    $('org-name').textContent = o.name;
    document.title = o.name + ' | Lumina Energy client portal';
    const q = 'org_id=eq.' + encodeURIComponent(o.id);
    const [plants, pubs, findings] = await Promise.allSettled([
      P.select('plants', 'select=id,name,kind,capacity_mwp,energy_mwh,country&' + q + '&order=name.asc'),
      P.select('publications', 'select=id,plant_id,kind,title,period_start,period_end,storage_path,file_name,size_bytes,note,published_at&' + q + '&order=published_at.desc'),
      P.select('findings', 'select=id,plant_id,ref,title,category,eur_per_year,kwh_per_year,action,status,status_note,status_at,first_seen&' + q),
    ]);
    state.plants = plants.status === 'fulfilled' ? plants.value : [];
    state.pubs = pubs.status === 'fulfilled' ? pubs.value : [];
    state.findings = findings.status === 'fulfilled' ? findings.value : [];
    state.plantById = Object.fromEntries(state.plants.map(p => [p.id, p]));
    const n = state.plants.length;
    $('org-sub').textContent = n ? n + (n === 1 ? ' plant' : ' plants') + ', results prepared by Lumina Energy' : 'Results prepared by Lumina Energy';
    if (plants.status === 'rejected') fail(plants.reason, 'plants'); else renderPlants();
    if (findings.status === 'rejected') fail(findings.reason, 'findings'); else renderFindings();
    if (pubs.status === 'rejected') fail(pubs.reason, 'reports'); else renderReports();
  }

  // ---------------------------------------------------------------- plants
  function renderPlants() {
    const box = $('plants');
    if (!state.plants.length) { box.replaceChildren(el('p', { class: 'empty', text: 'No plants yet.' })); return; }
    box.replaceChildren(...state.plants.map(pl => {
      const mine = state.pubs.filter(p => p.plant_id === pl.id);
      const dash = mine.filter(p => p.kind === 'dashboard').sort(latest)[0];
      const rep = mine.filter(p => p.kind === 'report').sort(latest)[0];
      const open = state.findings.filter(f => f.plant_id === pl.id && (f.status === 'open' || f.status === 'in_progress'));
      const facts = [KIND[pl.kind] || pl.kind, capacity(pl), pl.country].filter(Boolean).join(', ');
      return el('div', { class: 'plant' },
        el('div', null,
          el('h3', { text: pl.name }),
          el('div', { class: 'meta' }, facts),
          el('div', { class: 'meta' },
            dash ? ['Dashboard ', el('b', { text: period(dash) || day(dash.published_at) }), ', published ' + day(dash.published_at)] : 'No dashboard published yet',
            open.length ? '. ' + open.length + (open.length === 1 ? ' finding open or in progress' : ' findings open or in progress') : '')),
        el('div', { class: 'acts' },
          dash && el('button', { class: 'btn small', type: 'button', text: 'Open dashboard', onclick: () => openView(dash) }),
          rep && el('button', { class: 'btn ghost small', type: 'button', text: 'Latest report', onclick: ev => download(rep, ev.currentTarget) })));
    }));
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
    if (!all.length) { box.replaceChildren(el('p', { class: 'empty', text: 'No findings published yet.' })); return; }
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
    const rows = state.pubs.slice().sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
    if (!rows.length) { box.replaceChildren(el('p', { class: 'empty', text: 'Nothing published yet.' })); return; }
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
  let frame = null, pendingHtml = null, viewing = null, pushed = false;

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
        if (total) $('v-bar').style.width = Math.min(100, got / total * 100).toFixed(1) + '%';
        $('v-status').textContent = 'Loading the dashboard, ' + nf1.format(got / 1e6) + (total ? ' of ' + nf1.format(total / 1e6) : '') + ' MB';
      });
      if (viewing !== pub.id) return;
      $('v-status').textContent = 'Opening...';
      const html = /\.gz$/i.test(pub.storage_path) ? await P.gunzipText(bytes) : new TextDecoder().decode(bytes);
      if (viewing !== pub.id) return;
      pendingHtml = html;
      frame = el('iframe', { title: 'Dashboard ' + (plantName(pub.plant_id) || pub.title), allow: 'fullscreen', referrerpolicy: 'no-referrer' });
      frame.setAttribute('sandbox', SANDBOX);
      frame.src = 'frame.html';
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

  window.addEventListener('message', e => {
    if (!frame || e.source !== frame.contentWindow || !e.data || e.data.type !== 'lumina:frame-ready' || pendingHtml === null) return;
    frame.contentWindow.postMessage({ type: 'lumina:dashboard', html: pendingHtml }, '*');
    pendingHtml = null;
    $('v-loading').hidden = true;
  });

  function closeFrame() {
    if (frame) { frame.remove(); frame = null; }
    pendingHtml = null;
    viewing = null;
  }

  function hideView() {
    closeFrame();
    pushed = false;
    $('viewer').hidden = true;
    document.body.style.overflow = '';
  }

  function route() {
    const m = /^#view=([0-9a-f-]{36})$/i.exec(location.hash);
    const pub = m && state.pubs.find(p => p.id === m[1] && p.kind === 'dashboard');
    if (pub) showView(pub); else hideView();
  }
  window.addEventListener('hashchange', route);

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
