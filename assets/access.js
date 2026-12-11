/* Lumina Energy client portal: the Access page (2026-12-11), for portal admins. One row per person, one column group
   per client: "All plants" (every plant of the client, also plants added later) and one box per plant. Changes are
   collected and marked, reviewed in plain words, then saved one person and client at a time through
   admin_set_access. Every read and write goes through admin_access_overview and admin_set_access, which refuse anyone
   who is not a portal admin; showing or hiding the page is only cosmetics.
   "Add person" adds a login to a client (see the section below); a new login is made by the Edge Function add-person.
   All text from the database goes into the page as text, never as markup. */
'use strict';
(function () {
  if (window.top !== window.self) return;                 // never inside another site's frame (app.js clears the page)
  const P = window.Portal;
  const $ = id => document.getElementById(id);
  const NONE = Object.freeze({ scope: 'none', plants: new Set() });
  const KIND = { pv: 'PV', bess: 'Battery', 'pv+bess': 'PV and battery' };
  const NB = ' ';                                    // number and unit stay on one line
  const nf = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });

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
    for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) n.append(k.nodeType ? k : String(k));
    return n;
  }
  const pad = n => String(n).padStart(2, '0');
  const stamp = ts => {
    const d = new Date(ts);
    return isNaN(d) ? '' : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  };
  const arr = v => (Array.isArray(v) ? v : []);
  const str = v => (typeof v === 'string' ? v : '');
  const andList = xs => (xs.length > 1 ? xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1] : xs.join(''));
  const count = n => (n === 1 ? '1 change' : nf.format(n) + ' changes');
  const people = n => (n === 1 ? '1 person' : nf.format(n) + ' people');
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  // an e-mail address that breaks only before the @, never inside the name or the domain
  const emailParts = e => {
    const i = e.lastIndexOf('@');
    return i > 0 ? [el('span', { class: 'lp', text: e.slice(0, i) }), el('span', { class: 'dom', text: e.slice(i) })] : [e];
  };

  const A = {
    users: [], orgs: [], plantsByOrg: new Map(), plantById: new Map(), orgById: new Map(), userById: new Map(),
    orig: new Map(),          // person|client -> {scope: 'all' | 'selected', plants: Set} as saved
    pend: new Map(),          // person|client -> {scope: 'none' | 'all' | 'selected', plants: Set} not saved yet
    log: [], cells: new Map(), sums: new Map(), loading: null, saving: false, onSaved: null, dup: new Set(),
  };
  const key = (u, o) => u + '|' + o;
  const origOf = (u, o) => A.orig.get(key(u, o)) || NONE;
  const cur = (u, o) => A.pend.get(key(u, o)) || origOf(u, o);
  const sees = (s, pid) => s.scope === 'all' || (s.scope === 'selected' && s.plants.has(pid));
  const shown = s => (s.scope === 'all' ? 'on' : s.scope === 'selected' ? 'mixed' : 'off');      // the "All plants" box
  const RANK = { on: 2, mixed: 1, off: 0 };
  const same = (a, b) => a.scope === b.scope && (a.scope !== 'selected' || (a.plants.size === b.plants.size && [...a.plants].every(p => b.plants.has(p))));
  const plantsOf = o => A.plantsByOrg.get(o) || [];
  const emailOf = u => str((A.userById.get(u) || {}).email) || 'a removed login';
  const orgName = o => str((A.orgById.get(o) || {}).name) || 'a removed client';
  const names = (o, ids) => plantsOf(o).filter(p => ids.has(p.id)).map(p => str(p.name));

  function msg(text, kind, action) {
    const m = $('ax-msg');
    m.replaceChildren(text || '');
    if (action) m.append(' ', el('button', { class: 'linkbtn', type: 'button', text: action.text, onclick: action.run }));
    m.className = 'msg' + (kind ? ' ' + kind : '');
  }

  // ---------------------------------------------------------------- loading
  // 'ok', 'denied' (not a portal admin, or no longer one) or 'error'
  async function load() {
    let d;
    try {
      d = await P.rpc('admin_access_overview', {});
    } catch (e) {
      if (e.status === 401) { location.replace('index.html'); return 'error'; }
      const denied = /not allowed/.test(String((e && e.message) || ''));
      A.cells = new Map();
      A.sums = new Map();
      if (denied) A.pend.clear();                         // nothing can be saved any more: no marks, no bar
      $('ax-jump').hidden = true;
      $('ax-add-open').hidden = true;
      $('ax-frame').classList.remove('more-right');
      $('ax-wrap').replaceChildren(el('p', { class: 'empty', text: denied ? 'This page is for portal administrators.'
        : e.status === 404 ? 'The access functions are not in the database yet: run supabase/migration_2026-12-11_plant_access.sql once.'
          : 'The access list could not be loaded. Please reload the page.' }));
      $('ax-log').replaceChildren();
      bar();
      return denied ? 'denied' : 'error';
    }
    if (!d || typeof d !== 'object') d = {};
    A.users = arr(d.users).filter(u => u && typeof u.id === 'string');
    A.orgs = arr(d.orgs).filter(o => o && typeof o.id === 'string');
    const plants = arr(d.plants).filter(p => p && typeof p.id === 'string' && typeof p.org_id === 'string');
    A.userById = new Map(A.users.map(u => [u.id, u]));
    A.orgById = new Map(A.orgs.map(o => [o.id, o]));
    A.plantById = new Map(plants.map(p => [p.id, p]));
    A.plantsByOrg = new Map(A.orgs.map(o => [o.id, plants.filter(p => p.org_id === o.id)]));
    const seen = new Set();
    A.dup = new Set();
    plants.forEach(p => { if (seen.has(p.name)) A.dup.add(p.name); seen.add(p.name); });
    A.orig = new Map();
    arr(d.members).forEach(m => { if (m) A.orig.set(key(m.user_id, m.org_id), { scope: m.plant_scope === 'selected' ? 'selected' : 'all', plants: new Set() }); });
    arr(d.member_plants).forEach(r => { const s = r && A.orig.get(key(r.user_id, r.org_id)); if (s && s.scope === 'selected') s.plants.add(r.plant_id); });
    prune();
    A.log = arr(d.log).filter(r => r && typeof r === 'object');
    $('ax-add-open').hidden = false;
    const sel = $('ax-org'), keep = sel.value;
    sel.replaceChildren(el('option', { value: '', text: 'All clients' }), ...A.orgs.map(o => el('option', { value: o.id, text: str(o.name) })));
    sel.value = A.orgById.has(keep) ? keep : '';
    render();
    renderLog();
    bar();
    return 'ok';
  }

  // changes not saved yet stay, unless their person, client or plants are gone or they now match what is saved
  function prune() {
    for (const [k, v] of [...A.pend]) {
      const [u, o] = k.split('|');
      if (!A.userById.has(u) || !A.orgById.has(o)) { A.pend.delete(k); continue; }
      if (v.scope === 'selected') {
        const keep = new Set([...v.plants].filter(p => (A.plantById.get(p) || {}).org_id === o));
        A.pend.set(k, keep.size ? { scope: 'selected', plants: keep } : NONE);
      }
      if (same(A.pend.get(k), origOf(u, o))) A.pend.delete(k);
    }
  }

  // ---------------------------------------------------------------- the table
  function plantFacts(p) {
    const size = [p.capacity_mwp ? nf1.format(p.capacity_mwp) + NB + 'MWp' : '', p.energy_mwh ? nf.format(p.energy_mwh * 1000) + NB + 'kWh' : ''];
    return el('span', { class: 'ax-sub ax-facts' }, el('span', { text: KIND[p.kind] || '' }), el('span', { text: size.filter(Boolean).join(', ') }));
  }

  // who sees what, in one line under the e-mail address: every client of the person, also those off-screen
  function summary(u) {
    const box = A.sums.get(u);
    if (!box) return;
    const parts = A.orgs.filter(o => cur(u, o.id).scope !== 'none').map(o => {
      const c = cur(u, o.id);
      return str(o.name) + ': ' + (c.scope === 'all' ? 'all' + NB + 'plants' : c.plants.size + NB + 'of' + NB + plantsOf(o.id).length);
    });
    box.textContent = parts.length ? parts.join('; ') : 'No access yet';
    box.title = box.textContent;
  }

  function render() {
    const wrap = $('ax-wrap');
    const q = $('ax-q').value.trim().toLowerCase(), only = $('ax-org').value;
    const orgs = only ? A.orgs.filter(o => o.id === only) : A.orgs;
    const users = q ? A.users.filter(u => str(u.email).toLowerCase().includes(q)) : A.users;
    A.cells = new Map();
    A.sums = new Map();
    renderJump(users.length && orgs.length > 1 ? orgs : []);
    if (!A.users.length) { wrap.replaceChildren(el('p', { class: 'empty', text: 'Nobody has a login yet.' })); return edges(); }
    if (!A.orgs.length) { wrap.replaceChildren(el('p', { class: 'empty', text: 'No clients yet.' })); return edges(); }
    if (!users.length) { wrap.replaceChildren(el('p', { class: 'empty', text: 'Nobody matches this search.' })); return edges(); }
    const me = (P.session() || {}).user_id;
    const cols = [el('colgroup', null, el('col', { class: 'ax-c-who' }))].concat(orgs.map(o => el('colgroup', { span: String(1 + plantsOf(o.id).length) })));
    const head = el('thead', null,
      el('tr', { class: 'ax-r1' },
        el('th', { class: 'ax-who ax-corner', rowspan: '2', scope: 'col' }, 'Person',
          el('span', { class: 'ax-sub', text: users.length === A.users.length ? people(users.length) : users.length + ' of ' + people(A.users.length) })),
        orgs.map(o => el('th', { class: 'ax-org g0', colspan: String(1 + plantsOf(o.id).length), scope: 'colgroup', 'data-o': o.id, title: str(o.name) },
          el('span', { class: 'lbl' }, el('span', { class: 'n', text: str(o.name) }),
            el('span', { class: 'ax-sub', text: plantsOf(o.id).length === 1 ? '1 plant' : plantsOf(o.id).length + ' plants' }))))),
      el('tr', { class: 'ax-r2' }, orgs.map(o => [
        el('th', { class: 'ax-all g0', scope: 'col' }, el('span', { class: 'n', text: 'All plants' }), el('span', { class: 'ax-sub', text: 'incl. new plants' })),
        plantsOf(o.id).map(p => el('th', { class: 'ax-pl', scope: 'col', title: str(p.name) }, el('span', { class: 'n', text: str(p.name) }), plantFacts(p)))])));
    const body = el('tbody', null, users.map(u => {
      const email = str(u.email) || '(no e-mail address)';
      const sum = el('span', { class: 'ax-sum' });
      A.sums.set(u.id, sum);
      const who = el('th', { class: 'ax-who', scope: 'row' },
        el('span', { class: 'e' }, el('span', { class: 't', title: email }, emailParts(email)),
          u.is_admin ? el('span', { class: 'ax-tag', text: 'admin', title: 'Portal admin: can open this page. Sees the plants ticked in this table.' }) : null,
          u.id === me ? el('span', { class: 'ax-tag you', text: 'you' }) : null),
        sum,
        el('span', { class: 'ax-sub', text: u.last_sign_in_at ? 'Last sign-in ' + stamp(u.last_sign_in_at) : 'Never signed in' }));
      const cells = [];
      for (const o of orgs) {
        const ref = { all: null, allTd: null, plants: new Map(), tds: new Map() };
        ref.all = el('input', { type: 'checkbox', 'data-u': u.id, 'data-o': o.id, 'data-p': '',
          'aria-label': email + ' sees all plants of ' + str(o.name) });
        ref.allTd = el('td', { class: 'ax-cb ax-all g0' }, ref.all);
        cells.push(ref.allTd);
        for (const p of plantsOf(o.id)) {
          const box = el('input', { type: 'checkbox', 'data-u': u.id, 'data-o': o.id, 'data-p': p.id,
            'aria-label': email + ' sees ' + str(p.name) + (A.dup.has(p.name) ? ' of ' + str(o.name) : '') });
          const td = el('td', { class: 'ax-cb' }, box);
          ref.plants.set(p.id, box);
          ref.tds.set(p.id, td);
          cells.push(td);
        }
        A.cells.set(key(u.id, o.id), ref);
      }
      return el('tr', null, who, cells);
    }));
    wrap.replaceChildren(el('table', { class: 'ax-table' }, cols, head, body));
    for (const k of A.cells.keys()) { const [u, o] = k.split('|'); paint(u, o); }
    for (const u of users) summary(u.id);
    edges();
  }

  // one link per client above the table: scrolls the table sideways to that client
  function renderJump(orgs) {
    const nav = $('ax-jump');
    nav.hidden = !orgs.length;
    nav.replaceChildren(...(orgs.length ? [el('span', { class: 'ax-jl', text: 'Go to' }), ...orgs.map(o => el('span', { class: 'ax-ji' },
      el('button', { class: 'linkbtn', type: 'button', 'data-o': o.id, title: str(o.name), text: str(o.name) }),
      el('span', { class: 'ax-sub', text: plantsOf(o.id).length === 1 ? '1 plant' : plantsOf(o.id).length + ' plants' })))] : []));
  }
  function jump(o) {
    const w = $('ax-wrap');
    const th = [...w.querySelectorAll('thead th.ax-org')].find(t => t.getAttribute('data-o') === o), who = w.querySelector('thead th.ax-who');
    if (!th || !who) return;
    const left = w.scrollLeft + th.getBoundingClientRect().left - w.getBoundingClientRect().left - who.getBoundingClientRect().width;
    w.scrollTo({ left: Math.max(0, Math.round(left)), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  // the fade at the right edge says that more clients are to the right (overlay scrollbars hide until used)
  function edges() {
    const w = $('ax-wrap');
    $('ax-frame').classList.toggle('more-right', w.scrollWidth - w.clientWidth - w.scrollLeft > 4);
  }

  // tick state and the changed mark of one person's boxes for one client
  function paint(u, o) {
    const ref = A.cells.get(key(u, o));
    if (!ref) return;
    const c = cur(u, o), was = origOf(u, o);
    ref.all.checked = c.scope === 'all';
    ref.all.indeterminate = c.scope === 'selected';
    mark(ref.allTd, ref.all, shown(c) !== shown(was), RANK[shown(c)] < RANK[shown(was)], c.scope === 'selected' ? 'chosen plants only' : '');
    for (const [pid, box] of ref.plants) {
      const on = sees(c, pid), td = ref.tds.get(pid);
      box.checked = on;
      td.classList.toggle('imp', c.scope === 'all');            // ticked through "All plants", not one by one
      mark(td, box, on !== sees(was, pid), !on, c.scope === 'all' ? 'through All plants' : '');
    }
    summary(u);
  }
  function mark(td, box, changed, loss, note) {
    td.classList.toggle('chg', changed);
    td.classList.toggle('loss', changed && loss);                 // access taken away: ember edge
    if (changed) td.title = loss ? 'Access taken away, not saved yet' : 'Changed, not saved yet'; else td.removeAttribute('title');
    const d = [note, changed ? 'changed, not saved yet' : ''].filter(Boolean).join('; ');
    if (d) box.setAttribute('aria-description', d); else box.removeAttribute('aria-description');
  }

  // The rules: "All plants" ticks every plant (and plants added later); unticking it removes the person from the
  // client. Unticking one plant while "All plants" is on switches to the other plants; ticking a plant of a client the
  // person is not a member of makes them a member with that plant only; unticking the last plant removes them.
  // Ticking the plant again (every plant chosen) goes back to "All plants" when that is what is saved.
  function toggle(box) {
    const u = box.getAttribute('data-u'), o = box.getAttribute('data-o'), p = box.getAttribute('data-p');
    const c = cur(u, o), was = origOf(u, o);
    let next;
    if (!p) next = box.checked ? { scope: 'all', plants: new Set() } : NONE;
    else if (box.checked) next = c.scope === 'all' ? c : { scope: 'selected', plants: new Set([...(c.scope === 'selected' ? c.plants : []), p]) };
    else {
      const left = c.scope === 'all' ? new Set(plantsOf(o).map(x => x.id)) : new Set(c.plants);
      left.delete(p);
      next = left.size ? { scope: 'selected', plants: left } : NONE;
    }
    if (next.scope === 'selected' && was.scope === 'all' && plantsOf(o).every(x => next.plants.has(x.id))) next = was;
    if (same(next, was)) A.pend.delete(key(u, o)); else A.pend.set(key(u, o), next);
    paint(u, o);
    msg('');
    bar();
  }

  function bar() {
    const n = A.pend.size, on = n > 0 && !$('access').hidden;
    $('ax-bar').hidden = !on;
    document.body.classList.toggle('ax-pending', on);
    $('ax-n').textContent = count(n) + ' not saved yet';
    const link = $('to-access');
    if (link) link.textContent = n && $('access').hidden ? 'Manage access (' + n + ' not saved)' : 'Manage access';
  }

  // ---------------------------------------------------------------- review and save
  function changes() {
    return [...A.pend.entries()].map(([k, next]) => {
      const [u, o] = k.split('|');
      return { k, u, o, next, was: origOf(u, o) };
    }).sort((a, b) => emailOf(a.u).localeCompare(emailOf(b.u)) || orgName(a.o).localeCompare(orgName(b.o)));
  }

  // one change in plain words, the change first and then what stays (nothing is saved yet, so: will)
  function line(c) {
    const all = plantsOf(c.o), was = c.was, next = c.next;
    const list = ids => andList(names(c.o, ids));
    if (next.scope === 'none') return 'will be removed from this client (saw ' + (was.scope === 'all' ? 'all plants' : list(was.plants) + ' only') + ').';
    if (was.scope === 'none') return next.scope === 'all' ? 'will get access to all plants, including plants added later.'
      : 'will get access to ' + list(next.plants) + ' only.';
    if (next.scope === 'all') return 'will see all plants, including plants added later (until now ' + list(was.plants) + ' only).';
    const before = was.scope === 'all' ? new Set(all.map(p => p.id)) : was.plants;
    const gain = new Set([...next.plants].filter(p => !before.has(p)));
    const lose = new Set([...before].filter(p => !next.plants.has(p)));
    const parts = [];
    if (lose.size) parts.push('will no longer see ' + list(lose));
    if (gain.size) parts.push('will also see ' + list(gain));
    const k = next.plants.size;
    if (was.scope === 'all') {
      if (!lose.size) return 'will see all ' + all.length + ' current plants, chosen one by one, but not plants added later.';
      if (lose.size > k) return 'will see ' + (k <= 3 ? list(next.plants) : k + ' of ' + all.length + ' plants')
        + ' only (until now all plants), and not plants added later.';
      return parts.join(' and ') + '. ' + (k <= 3 ? 'Will still see ' + list(next.plants) : 'Will still see the other ' + k + ' plants')
        + ', but not plants added later.';
    }
    return parts.join(' and ') + '. Will then see ' + (k <= 3 ? list(next.plants) + ' only' : k + ' of ' + all.length + ' plants') + '.';
  }

  function review() {
    const list = changes();
    if (!list.length) return;
    const groups = [];
    for (const c of list) {
      if (!groups.length || groups[groups.length - 1].u !== c.u) groups.push({ u: c.u, items: [] });
      groups[groups.length - 1].items.push(c);
    }
    $('ax-dlg-sub').textContent = count(list.length) + ' for ' + people(groups.length) + '. Each person sees the result the next time they open the portal.';
    $('ax-list').replaceChildren(...groups.map(g => el('li', { class: 'ax-grp' },
      el('span', { class: 'ax-gwho', text: emailOf(g.u) }),
      el('ul', null, g.items.map(c => el('li', { class: 'ax-chg' + (c.next.scope === 'none' ? ' rm' : c.was.scope === 'none' ? ' add' : '') },
        el('span', { class: 'o', text: orgName(c.o) }), ': ' + line(c)))))));
    $('ax-dlg-msg').textContent = '';
    $('ax-dlg-msg').className = 'msg';
    $('ax-save').textContent = 'Save ' + count(list.length);
    $('ax-save').disabled = false;
    $('ax-cancel').disabled = false;
    $('ax-dlg').showModal();
    $('ax-dlg-h').focus();                                   // not on Save: a stray Enter must not save
  }

  function why(e) {
    const m = String((e && e.message) || '');
    if (e && e.status === 0) return 'no connection';
    if (/not allowed/.test(m)) return 'not allowed';
    return m.slice(0, 120) || 'refused';
  }

  async function save() {
    if (A.saving) return;
    const list = changes();
    A.saving = true;
    $('ax-save').disabled = true;
    $('ax-cancel').disabled = true;
    const failed = [];
    let done = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      $('ax-dlg-msg').textContent = 'Saving ' + (i + 1) + ' of ' + list.length + '...';
      try {
        await P.rpc('admin_set_access', { p_user: c.u, p_org: c.o, p_scope: c.next.scope,
          p_plants: c.next.scope === 'selected' ? [...c.next.plants] : [] });
        A.pend.delete(c.k);
        done++;
      } catch (e) {
        if (e && e.status === 401) { A.saving = false; location.replace('index.html'); return; }   // signed out: no leave prompt
        failed.push({ k: c.k, u: c.u, o: c.o, label: emailOf(c.u) + ', ' + orgName(c.o), why: why(e) });
      }
    }
    A.saving = false;
    $('ax-dlg').close();
    if (done && A.onSaved) A.onSaved();
    const res = await load();
    const saved = done ? 'Saved ' + count(done) + '. ' : '';
    if (res === 'denied') {
      msg(saved + (done ? 'The rest was not saved' : 'Nothing was saved') + ': you are no longer a portal administrator.', 'err');
      return;
    }
    // after the reload: failed changes that are still pending stay marked; the others are gone (person or client
    // deleted meanwhile, or the change is already in place)
    const stay = failed.filter(f => A.pend.has(f.k)), gone = failed.filter(f => !A.pend.has(f.k));
    const parts = [];
    if (done) parts.push('Saved ' + count(done) + '.');
    if (stay.length) parts.push('Not saved: ' + stay.map(f => f.label + ' (' + f.why + ')').join('; ') + '. '
      + (stay.length === 1 ? 'It stays marked; please try again.' : 'These stay marked; please try again.'));
    if (gone.length) parts.push('Not saved and no longer marked: ' + gone.map(f => f.label + ' ('
      + (!A.userById.has(f.u) ? 'the login no longer exists' : !A.orgById.has(f.o) ? 'the client no longer exists' : 'already in place') + ')').join('; ') + '.');
    if (!done && !failed.length) parts.push('Nothing to save.');
    if (res !== 'ok') parts.push('The list could not be loaded again; please reload the page.');
    msg(parts.join(' '), failed.length || res !== 'ok' ? 'err' : 'ok');
  }

  // ---------------------------------------------------------------- recent changes
  function logText(s) {
    if (!s || typeof s !== 'object') return '';
    if (s.scope === 'all') return 'all plants';
    if (s.scope !== 'selected') return 'no access';
    const ns = arr(s.plants).map(p => str((A.plantById.get(p) || {}).name) || 'a removed plant').sort((a, b) => a.localeCompare(b));
    return ns.length ? andList(ns) + ' only' : 'no plants';
  }
  // the "after" side as the difference where that is shorter: "no longer Tiste", "also Lindesberg"
  function logNow(r) {
    const b = r.before || {}, a = r.after || {};
    if (a.scope !== 'selected' || !['all', 'selected'].includes(b.scope)) return logText(a);
    const now = new Set(arr(a.plants)), nm = id => str((A.plantById.get(id) || {}).name) || 'a removed plant';
    const sorted = xs => xs.map(nm).sort((x, y) => x.localeCompare(y));
    if (b.scope === 'all') {
      const lose = plantsOf(r.org_id).filter(p => !now.has(p.id)).map(p => str(p.name));
      return lose.length && lose.length < now.size ? 'no longer ' + andList(lose) : logText(a);
    }
    const was = new Set(arr(b.plants));
    const gain = sorted([...now].filter(p => !was.has(p))), lose = sorted([...was].filter(p => !now.has(p)));
    const parts = [gain.length ? 'also ' + andList(gain) : '', lose.length ? 'no longer ' + andList(lose) : ''].filter(Boolean);
    return parts.length ? parts.join(', ') : logText(a);
  }

  function renderLog() {
    const box = $('ax-log');
    if (!A.log.length) { box.replaceChildren(el('p', { class: 'empty', text: 'No changes yet.' })); return; }
    const head = el('tr', null, ['When', 'By', 'Person', 'Client', 'Change'].map(t => el('th', { scope: 'col', text: t })));
    box.replaceChildren(el('table', { class: 'ax-logt' }, el('thead', null, head), el('tbody', null, A.log.map(r => el('tr', null,
      el('td', { class: 'nowrap mono', text: stamp(r.changed_at) }),
      el('td', { class: 'nowrap', text: str(r.changed_by_email) || 'unknown' }),
      el('td', { class: 'nowrap', text: str(r.user_email) || emailOf(r.user_id) }),
      el('td', { class: 'nowrap' }, el('span', { class: 'ell', title: orgName(r.org_id), text: orgName(r.org_id) })),
      el('td', { class: 'delta' }, el('span', { class: 'was', text: logText(r.before) }), el('span', { class: 'to', 'aria-hidden': 'true', text: ' → ' }),
        el('span', { class: 'sr', text: ', changed to ' }), el('span', { class: 'now', text: logNow(r) })))))));
  }

  // ---------------------------------------------------------------- add a person (2026-12-11)
  // A new e-mail address gets its login through the Edge Function add-person: creating a login needs the secret key,
  // which never reaches the browser; with the box ticked, Supabase sends its invite e-mail (the welcome e-mail). An address that already has a login gets access through admin_add_access. Either
  // way the database refuses a person who already has access to that client (checked when writing, not on this page's
  // copy of the list) and writes the access log.
  // Supabase Auth's e-mail rule (ASCII name, domain labels of letters, digits and hyphens) plus a top-level domain;
  // the same rule as supabase/functions/add-person/index.ts
  const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]$/;
  const cleanEmail = v => { const t = String(v || '').trim(); return (/^<[^<>]*>$/.test(t) ? t.slice(1, -1).trim() : t).toLowerCase(); };
  const AD = { busy: false };

  function addMsg(text, kind) {
    const m = $('ax-add-msg');
    m.textContent = text || '';
    m.className = 'msg' + (kind ? ' ' + kind : '');
  }
  function addBusy(on) {
    AD.busy = on;
    for (const id of ['ax-add-go', 'ax-add-cancel', 'ax-add-email', 'ax-add-org', 'ax-add-all', 'ax-add-some', 'ax-add-invite']) $(id).disabled = on;
    $('ax-add-plants').querySelectorAll('input').forEach(b => { b.disabled = on; });
  }
  // the client's plants as boxes; built again only when the client changes, so ticks survive switching the option
  function addPlants() {
    const o = $('ax-add-org').value, list = o ? plantsOf(o) : [];
    $('ax-add-plants').replaceChildren(...(list.length ? list.map(p => el('label', { class: 'ax-opt' },
      el('input', { type: 'checkbox', value: p.id, 'data-add-plant': '' }),
      el('span', null, str(p.name), el('span', { class: 'ax-sub', text: KIND[p.kind] || '' }))))
      : [el('p', { class: 'empty', text: o ? 'This client has no plants yet.' : 'Choose a client first.' })]));
    $('ax-add-plants').hidden = !$('ax-add-some').checked;
  }

  function openAdd() {
    if (!A.orgs.length) { msg('There is no client yet: add one with the admin tool first (publish.py org add).', 'err'); return; }
    $('ax-add-1').hidden = false;
    $('ax-add-2').hidden = true;
    $('ax-add').setAttribute('aria-labelledby', 'ax-add-h');
    $('ax-add-email').value = '';
    const sel = $('ax-add-org'), only = $('ax-org').value;
    sel.replaceChildren(el('option', { value: '', text: 'Choose a client' }), ...A.orgs.map(o => el('option', { value: o.id, text: str(o.name) })));
    sel.value = A.orgById.has(only) ? only : A.orgs.length === 1 ? A.orgs[0].id : '';
    $('ax-add-all').checked = true;
    $('ax-add-invite').checked = true;
    addPlants();
    addMsg('');
    addBusy(false);
    $('ax-add').showModal();
    $('ax-add-email').focus();
  }

  // a refusal in plain words; viaFn: the call went to the Edge Function (new login), not to the database
  function addWhy(e, email, o, viaFn) {
    const m = String((e && e.message) || '');
    if (e && e.status === 0) return viaFn
      ? 'No answer from the add-person function on Supabase. Either it is not deployed yet, or this page is not one of the '
        + 'pages allowed to call it (LUMINA_PORTAL_ORIGINS), or the connection dropped. Until it works, use the admin tool: '
        + 'publish.py user add.'
      : 'No answer from Supabase. Please check the connection and try again.';
    if (e && e.status === 404) return 'Adding people from this page is not set up on Supabase yet. Until then, use the admin tool: publish.py user add.';
    if ((e && e.status === 409) || /already has access/.test(m)) return email + ' already has access to ' + orgName(o) + '. Change it in the table.';
    if (/not allowed/.test(m)) return 'Not added: only portal administrators can add people.';
    if (/e-mail/.test(m)) return 'Supabase does not accept this e-mail address. Please check it.';
    if (e && e.status === 429) return 'Supabase has sent too many e-mails in the last hour. Try again later, or untick the welcome e-mail and send the text yourself.';
    if (/welcome e-mail was sent/.test(m)) return 'Not finished: ' + m.slice(0, 260) + '.';
    if (/left for/.test(m)) return 'Not added (' + m.slice(0, 200) + ').';
    if (e && e.status === 502) return 'Supabase could not create the login (' + m.slice(0, 120) + '). Please try again in a minute; if it fails again, use the admin tool.';
    return 'Not added: ' + (m.slice(0, 160) || 'refused') + '.';
  }

  const welcome = () => 'Your access to the Lumina Energy client portal is ready: ' + location.origin + '\n'
    + 'Sign in with this e-mail address; the portal sends you a one-time code. There is no password.';

  async function addGo(ev) {
    ev.preventDefault();                                   // the page never submits a form anywhere
    if (AD.busy || $('ax-add-1').hidden) return;
    const email = cleanEmail($('ax-add-email').value);
    const o = $('ax-add-org').value;
    const scope = $('ax-add-some').checked ? 'selected' : 'all';
    const picked = [...$('ax-add-plants').querySelectorAll('input[data-add-plant]:checked')].map(b => b.value);
    if (email.length > 254 || !EMAIL.test(email)) {
      addMsg('Please enter one e-mail address, for example name@company.com (letters a to z, no spaces or accents).', 'err');
      $('ax-add-email').focus();
      return;
    }
    if (!A.orgById.has(o)) { addMsg('Please choose a client.', 'err'); $('ax-add-org').focus(); return; }
    if (scope === 'selected' && !picked.length) { addMsg('Please tick at least one plant, or choose All plants.', 'err'); return; }
    const u = A.users.find(x => str(x.email).toLowerCase() === email);
    if (u && origOf(u.id, o).scope !== 'none') { addMsg(email + ' already has access to ' + orgName(o) + '. Change it in the table.', 'err'); return; }
    if (u && A.pend.has(key(u.id, o))) { addMsg('The table has an unsaved change for ' + email + ' and ' + orgName(o) + '. Save or discard it first.', 'err'); return; }
    addBusy(true);
    msg('');
    addMsg('Adding ' + email + '...');
    let res;
    try {
      const plants = scope === 'selected' ? picked : [];
      if (u) {
        await P.rpc('admin_add_access', { p_user: u.id, p_org: o, p_scope: scope, p_plants: plants });
        res = { created: false };
      } else {
        res = await P.fn('add-person', { email, org: o, scope, plants, invite: $('ax-add-invite').checked }) || {};
      }
    } catch (e) {
      if (e && e.status === 401) { AD.busy = false; location.replace('index.html'); return; }
      const text = addWhy(e, email, o, !u);
      await load();                                        // the list as the database has it now
      addBusy(false);
      if ($('ax-add').open) { addMsg(text, 'err'); $('ax-add-email').focus(); } else msg(text, 'err');
      return;
    }
    if (A.onSaved) A.onSaved();
    await load();
    addBusy(false);
    const what = scope === 'all' ? 'all plants of ' + orgName(o) + ', including plants added later'
      : andList(names(o, new Set(picked))) + ' of ' + orgName(o) + ' only';
    $('ax-add-res').textContent = email + ' now sees ' + what + '. ' + (res.invited
      ? 'A new login was created and the welcome e-mail was sent.'
      : res.created ? 'A new login was created; no e-mail was sent, so send the text below yourself.'
        : 'They already had a login, so no welcome e-mail was sent; send the text below if they need it.');
    $('ax-add-textwrap').hidden = !!res.invited;
    $('ax-add-copy').hidden = !!res.invited;
    $('ax-add-text').value = welcome();
    $('ax-add-copied').textContent = '';
    $('ax-add-1').hidden = true;
    $('ax-add-2').hidden = false;
    $('ax-add').setAttribute('aria-labelledby', 'ax-add-done-h');
    if (!$('ax-add').open) $('ax-add').showModal();         // closed meanwhile somehow: the welcome text is still wanted
    $('ax-add-done-h').focus();
    msg('Added ' + email + ' to ' + orgName(o) + '.' + (res.invited ? ' Welcome e-mail sent.' : ''), 'ok');
  }

  async function addCopy() {
    const t = $('ax-add-text');
    try {
      await navigator.clipboard.writeText(t.value);
      $('ax-add-copied').textContent = 'Copied.';
    } catch (e) {
      t.focus();
      t.select();
      $('ax-add-copied').textContent = 'Selected: press Cmd+C (Ctrl+C) to copy.';
    }
  }
  function addClose() {
    $('ax-add').close();
    $('ax-add-open').focus();
  }

  // ---------------------------------------------------------------- wiring
  $('ax-add-open').addEventListener('click', openAdd);
  $('ax-add-form').addEventListener('submit', addGo);
  $('ax-add-org').addEventListener('change', addPlants);
  ['input', 'change'].forEach(t => $('ax-add-form').addEventListener(t, () => {          // a correction clears the error
    if (!AD.busy && /\berr\b/.test($('ax-add-msg').className)) addMsg('');
  }));
  $('ax-add-all').addEventListener('change', () => { $('ax-add-plants').hidden = true; });
  $('ax-add-some').addEventListener('change', () => { $('ax-add-plants').hidden = false; });
  $('ax-add-cancel').addEventListener('click', addClose);
  $('ax-add-close').addEventListener('click', addClose);
  $('ax-add-copy').addEventListener('click', addCopy);
  // Escape does not stop an add or a save: the cancel is prevented, and as Chrome lets a second Escape through, a dialog
  // closed while busy opens again at once
  $('ax-add').addEventListener('cancel', e => { if (AD.busy) e.preventDefault(); });
  $('ax-add').addEventListener('close', () => { if (AD.busy) $('ax-add').showModal(); });
  function repaint() { for (const k of A.cells.keys()) { const [u, o] = k.split('|'); paint(u, o); } }
  $('ax-wrap').addEventListener('change', e => { if (e.target && e.target.matches('input[type=checkbox][data-u]')) toggle(e.target); });
  $('ax-wrap').addEventListener('scroll', edges, { passive: true });
  window.addEventListener('resize', () => { if (!$('access').hidden) edges(); });
  $('ax-jump').addEventListener('click', e => { const b = e.target.closest('button[data-o]'); if (b) jump(b.getAttribute('data-o')); });
  $('ax-q').addEventListener('input', render);
  $('ax-org').addEventListener('change', render);
  $('ax-discard').addEventListener('click', () => {
    const n = A.pend.size, copy = new Map(A.pend);
    A.pend.clear();
    repaint();
    bar();
    msg(count(n) + ' discarded.', '', { text: 'Undo', run: () => {         // offered until the next change or save
      for (const [k, v] of copy) A.pend.set(k, v);
      prune();
      repaint();
      bar();
      msg(count(A.pend.size) + ' restored.');
      $('ax-review').focus();
    } });
  });
  $('ax-review').addEventListener('click', review);
  $('ax-save').addEventListener('click', save);
  $('ax-cancel').addEventListener('click', () => $('ax-dlg').close());
  $('ax-dlg').addEventListener('cancel', e => { if (A.saving) e.preventDefault(); });    // Escape does not stop a save
  $('ax-dlg').addEventListener('close', () => { if (A.saving) $('ax-dlg').showModal(); });
  window.addEventListener('beforeunload', e => { if (A.pend.size || AD.busy || A.saving) { e.preventDefault(); e.returnValue = ''; } });

  window.PortalAccess = {
    // the page is shown: load (again) what the database says, keeping changes not saved yet
    show() {
      $('access').hidden = false;
      document.title = 'Access | Lumina Energy client portal';
      bar();
      if (!A.loading) A.loading = load().finally(() => { A.loading = null; });
      return A.loading;
    },
    hide() {
      if ($('ax-dlg').open && !A.saving) $('ax-dlg').close();
      if ($('ax-add').open && !AD.busy) $('ax-add').close();
      $('access').hidden = true;
      bar();
    },
    onSaved(fn) { A.onSaved = fn; },
  };
})();
