// The team board page (§7.6). Plain ES module, no dependencies. Reads /api/snapshot every 10 seconds and when the
// tab comes back, opens a unit's timeline from /api/unit/<ns>/<id>, and asks for a pull with POST /api/refresh.
// Every string in a snapshot was written by a teammate, so the DOM is built with createElement and textContent only.

const POLL_MS = 10_000;
const TICK_MS = 1_000;
/** Done cards older than this many days are left out of the snapshot (they still count). */
const DONE_DAYS = 14;

/** Status labels, in board order (STATUS_ORDER). */
const LABELS = {
  ready: 'Ready',
  in_progress: 'In progress',
  waiting_on_human: 'Waiting on owner',
  blocked: 'Blocked',
  stale: 'Stale',
  done: 'Done',
};
const ORDER = Object.keys(LABELS);
const STAGES = ['define', 'build', 'review', 'walkthrough', 'pr', 'wrap_up'];
const STAGE_WORDS = { pr: 'PR', wrap_up: 'wrap up' };
/** The pre-start warnings someone accepted, in plain words (check.ts codes). */
const WARNING_WORDS = {
  claimed_by_other: 'Someone else held it',
  stale_claim: 'Took over a stale claim',
  same_person_parallel: 'Another of their sessions was on it',
  depends_unfinished: 'It waits on unfinished units',
  file_overlap: 'Its files overlap other work in flight',
  multiple_claims: 'They already held other units',
  waiting_on_you: 'Questions were waiting on them',
};
const warningWord = (code) => WARNING_WORDS[code] ?? String(code);

const $ = (id) => document.getElementById(id);

const state = {
  snapshot: null,
  /** When the page last got a snapshot from the local server. */
  loadedAt: null,
  /** The local server itself didn't answer. */
  serverDown: false,
  /** Card key → what it looked like, to spot changes between refreshes. */
  seen: new Map(),
  changed: new Set(),
  panel: null,
};

// ---------- DOM helpers ----------

/** An element with text and attributes set as properties or attributes, never as markup. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const stageWord = (stage) => STAGE_WORDS[stage] ?? String(stage ?? '');
const pad = (n) => String(n).padStart(2, '0');
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const keyOf = (card) => `${card.project}\u0000${card.id}`;

/** "12 seconds ago", "3 minutes ago", "2 hours ago", "4 days ago". */
function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${plural(s, 'second')} ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${plural(m, 'minute')} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${plural(h, 'hour')} ago`;
  return `${plural(Math.floor(h / 24), 'day')} ago`;
}

/** "just now", "3m ago", "2h ago", "4d ago", for cards. */
function shortAgo(iso) {
  const t = Date.parse(iso ?? '');
  if (Number.isNaN(t)) return null;
  const m = Math.floor(Math.max(0, Date.now() - t) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

/** "14:02" today, else "Dec 14, 14:02". */
function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return clock(d);
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${clock(d)}`;
}

// ---------- routes ----------

/** `#/`, `#/project/<ns>`, `#/people`, `#/people/<ns>`; each ns segment is url-encoded. */
function parseRoute(hash) {
  const parts = hash.replace(/^#\/?/, '').split('/').filter((p) => p !== '');
  let rest;
  try {
    rest = parts.slice(1).map((p) => decodeURIComponent(p)).join('/');
  } catch {
    return { view: 'projects' };
  }
  if (parts[0] === 'project' && rest) return { view: 'project', ns: rest };
  if (parts[0] === 'people') return { view: 'people', ns: rest || null };
  return { view: 'projects' };
}

const encodeNs = (ns) => ns.split('/').map(encodeURIComponent).join('/');
const projectHref = (ns) => `#/project/${encodeNs(ns)}`;
const peopleHref = (ns) => (ns ? `#/people/${encodeNs(ns)}` : '#/people');

// ---------- data ----------

async function load() {
  try {
    const res = await fetch('/api/snapshot', { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    apply(await res.json());
  } catch {
    state.serverDown = true;
    renderFreshness();
  }
}

async function refreshNow() {
  const button = $('refresh');
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  button.textContent = 'Refreshing';
  try {
    const res = await fetch('/api/refresh', { method: 'POST', cache: 'no-store', headers: { 'X-Harness-Board': '1' } });
    if (!res.ok) throw new Error(String(res.status));
    apply(await res.json());
  } catch {
    state.serverDown = true;
    renderFreshness();
  } finally {
    button.removeAttribute('aria-busy');
    button.textContent = 'Refresh now';
  }
}

/** What a card shows, for spotting a change between refreshes. Activity time alone doesn't count. */
const looks = (c) => JSON.stringify([c.title, c.status, c.stage, c.cycle, c.signal, c.owner?.email ?? null, c.unsynced, c.acknowledged]);

function apply(snapshot) {
  const first = state.snapshot === null;
  state.changed = new Set();
  const seen = new Map();
  for (const card of snapshot.cards ?? []) {
    const key = keyOf(card);
    const look = looks(card);
    if (!first && state.seen.get(key) !== look) state.changed.add(key);
    seen.set(key, look);
  }
  state.seen = seen;
  state.snapshot = snapshot;
  state.loadedAt = Date.now();
  state.serverDown = false;
  render(false);
  state.changed = new Set();
}

// ---------- header ----------

function renderFreshness() {
  const s = state.snapshot;
  const updated = $('updated');
  const problem = $('problem');
  let message = null;
  let detail = null;

  if (state.serverDown) {
    const from = state.loadedAt ? `Showing data from ${clock(new Date(state.loadedAt))}.` : 'There is no data to show yet.';
    message = `Couldn't reach the board server. ${from} Start it again with harness board.`;
  } else if (s?.syncError) {
    const synced = s.syncedAt ? new Date(s.syncedAt) : null;
    const every = plural(s.intervalSeconds || 30, 'second');
    message = synced && !Number.isNaN(synced.getTime())
      ? `Couldn't reach the team repo. Showing data from ${clock(synced)}. Retrying every ${every}.`
      : `Couldn't reach the team repo. Showing the copy on this machine. Retrying every ${every}.`;
    detail = s.syncError;
  }

  // While a pull fails, the freshness line turns into the message below it.
  updated.hidden = Boolean(message);
  if (s?.syncedAt) {
    const t = Date.parse(s.syncedAt);
    updated.textContent = Number.isNaN(t) ? 'Updated' : Date.now() - t < 2000 ? 'Updated just now' : `Updated ${ago(Date.now() - t)}`;
  } else if (s) {
    updated.textContent = s.syncError ? 'Not updated yet' : 'Checking the team repo';
  }

  const text = message ? message + (detail ? `\n${detail}` : '') : '';
  if (problem.dataset.text !== text) {
    problem.dataset.text = text;
    problem.replaceChildren();
    if (message) problem.append(message, detail ? el('span', { class: 'detail', text: detail }) : '');
    problem.hidden = !message;
  }
}

function renderNav(route) {
  const ns = route.ns ?? null;
  const projects = $('nav-projects');
  const board = $('nav-board');
  const people = $('nav-people');
  for (const a of [projects, board, people]) a.removeAttribute('aria-current');
  board.hidden = !ns;
  if (ns) board.href = projectHref(ns);
  people.href = peopleHref(route.view === 'projects' ? null : ns);
  const current = route.view === 'projects' ? projects : route.view === 'project' ? board : people;
  current.setAttribute('aria-current', 'page');
  const team = state.snapshot?.team ?? '';
  $('team').textContent = team;
}

// ---------- pieces ----------

/** The six-dot stage strip: stages passed are filled, the current one is ringed in its status color. */
function strip(card) {
  const done = card.status === 'done';
  const at = Math.max(0, STAGES.indexOf(card.stage));
  const dots = el('span', { class: 'dots', 'aria-hidden': 'true' });
  STAGES.forEach((stage, i) => {
    const kind = done || i < at ? 'past' : i === at ? 'now' : 'next';
    dots.append(el('span', { class: `dot ${kind}`, title: stageWord(stage) }));
  });
  const name = done ? 'finished' : stageWord(card.stage);
  const label = done ? 'All six stages finished' : `Stage ${at + 1} of 6, ${name}`;
  return el('span', { class: 'strip', role: 'img', 'aria-label': label }, dots, el('span', { class: 'stage-name', 'aria-hidden': 'true', text: name }));
}

function card(c, opts = {}) {
  const key = keyOf(c);
  const since = shortAgo(c.lastActivityAt);
  // In a person's row the name is the row's heading, so the card says only when they were last active.
  let owner = c.owner ? (since ? `${c.owner.name}, ${since}` : c.owner.name) : null;
  if (opts.person && c.owner) owner = since ? `Active ${since}` : null;
  const acks = c.acknowledged ?? [];
  const button = el(
    'button',
    {
      type: 'button',
      class: `card st-${c.status}${state.changed.has(key) ? ' changed' : ''}`,
      'data-key': key,
      on: { click: (e) => openPanel(c, e.currentTarget) },
    },
    el('span', { class: 'card-id' }, c.id, opts.where ? el('span', { class: 'where', text: c.project }) : null),
    el('span', { class: 'card-title', text: c.title }),
    strip(c),
    owner ? el('span', { class: 'owner', text: owner }) : null,
    c.signal ? el('span', { class: 'signal', text: c.signal }) : null,
    acks.length > 0 ? el('span', { class: 'ack', title: `Accepted: ${acks.map(warningWord).join('; ')}`, text: 'Started despite a warning' }) : null,
  );
  return el('li', {}, button);
}

function countTag(status, n) {
  return el('span', { class: `count st-${status}${n === 0 ? ' zero' : ''}`, text: String(n) });
}

function head(title, sub) {
  return el('div', { class: 'view-head' }, el('h1', { tabindex: '-1', text: title }), sub ? el('span', { class: 'sub', text: sub }) : null);
}

const emptyState = () => el('p', { class: 'empty', text: 'No work here yet. Start a unit from Claude Code with /harness:conductor.' });

// ---------- views ----------

function projectsView(s) {
  const out = [head('Projects', s.projects.length ? plural(s.projects.length, 'project') : null)];
  if (s.projects.length === 0) return [...out, emptyState()];
  const thead = el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Project' }), ORDER.map((st) => el('th', { scope: 'col', class: `st st-${st}`, text: LABELS[st] }))));
  const rows = s.projects.map((p) => {
    const href = projectHref(p.ns);
    return el(
      'tr',
      { on: { click: (e) => { if (!e.target.closest('a')) location.hash = href; } } },
      el('th', { scope: 'row' }, el('a', { href, text: p.ns })),
      ORDER.map((st) => el('td', { 'data-label': LABELS[st] }, countTag(st, p.counts?.[st] ?? 0))),
    );
  });
  return [...out, el('table', { class: 'projects' }, el('caption', { class: 'sr-only', text: 'Units per project, by status' }), thead, el('tbody', {}, rows))];
}

function projectView(s, ns) {
  const project = s.projects.find((p) => p.ns === ns);
  const cards = s.cards.filter((c) => c.project === ns);
  const total = project ? ORDER.reduce((n, st) => n + (project.counts?.[st] ?? 0), 0) : 0;
  const out = [head(ns, total ? plural(total, 'unit') : null)];
  if (!project || total === 0) return [...out, emptyState()];
  const columns = el('div', { class: 'columns' });
  for (const st of ORDER) {
    const mine = cards.filter((c) => c.status === st);
    const n = project.counts?.[st] ?? mine.length;
    const id = `col-${st}`;
    const hidden = st === 'done' ? n - mine.length : 0;
    columns.append(
      el(
        'section',
        { class: `col st-${st}`, 'aria-labelledby': id },
        el('h2', { class: 'col-head', id }, el('span', { text: LABELS[st] }), countTag(st, n)),
        mine.length ? el('ul', { class: 'cards' }, mine.map((c) => card(c))) : el('p', { class: 'none', text: hidden > 0 ? 'None in the last 14 days' : 'None' }),
        hidden > 0 ? el('p', { class: 'more', text: `${hidden} more done over ${DONE_DAYS} days ago` }) : null,
      ),
    );
  }
  return [...out, columns];
}

function peopleView(s, ns) {
  const cards = ns ? s.cards.filter((c) => c.project === ns) : s.cards;
  const out = [head('People', ns ?? 'All projects')];
  if (cards.length === 0) return [...out, emptyState()];
  const rows = [];
  const byOwner = new Map();
  for (const c of cards) {
    // Unclaimed holds work nobody has picked up; a finished unit has released its claim and belongs to no row.
    if (!c.owner && c.status === 'done') continue;
    const k = c.owner ? c.owner.email : '';
    if (!byOwner.has(k)) byOwner.set(k, []);
    byOwner.get(k).push(c);
  }
  const people = s.people.filter((p) => byOwner.has(p.email)).map((p) => ({ name: p.name, cards: byOwner.get(p.email) }));
  if (byOwner.has('')) people.push({ name: 'Unclaimed', cards: byOwner.get('') });
  if (people.length === 0) return [...out, el('p', { class: 'empty', text: 'Nobody is working here right now. Finished units show on the project boards.' })];
  people.forEach((p, i) => {
    const id = `person-${i}`;
    const active = p.cards.filter((c) => c.status !== 'done').length;
    const columns = el('div', { class: 'columns' });
    for (const st of ORDER) {
      const mine = p.cards.filter((c) => c.status === st);
      columns.append(
        el(
          'div',
          { class: `cell st-${st}${mine.length ? '' : ' vacant'}` },
          el('h3', { class: 'cell-label', text: LABELS[st] }),
          mine.length ? el('ul', { class: 'cards', 'aria-label': `${p.name}, ${LABELS[st].toLowerCase()}` }, mine.map((c) => card(c, { where: !ns, person: true }))) : null,
        ),
      );
    }
    rows.push(
      el(
        'section',
        { class: 'person', 'aria-labelledby': id },
        el('div', { class: 'person-head' }, el('h2', { id, text: p.name }), el('span', { class: 'sub', text: plural(active, 'open unit') })),
        columns,
      ),
    );
  });
  const legend = el('div', { class: 'people-head', 'aria-hidden': 'true' }, ORDER.map((st) => el('span', { class: `st-${st}`, text: LABELS[st] })));
  return [...out, legend, ...rows];
}

function render(routeChanged) {
  const s = state.snapshot;
  const route = parseRoute(location.hash);
  renderNav(route);
  renderFreshness();
  if (!s) return;

  // Keep keyboard focus on the same card across a re-render.
  const focused = document.activeElement?.closest?.('[data-key]')?.getAttribute('data-key') ?? null;
  const view = $('view');
  const parts = route.view === 'project' ? projectView(s, route.ns) : route.view === 'people' ? peopleView(s, route.ns) : projectsView(s);
  view.replaceChildren(...parts);

  const title = route.view === 'project' ? route.ns : route.view === 'people' ? `People${route.ns ? ` in ${route.ns}` : ''}` : 'Projects';
  document.title = `${title}, team board`;

  const foot = $('foot');
  foot.hidden = !(s.skipped > 0);
  foot.textContent = s.skipped > 0 ? `${plural(s.skipped, 'event')} couldn't be read and ${s.skipped === 1 ? 'was' : 'were'} left out.` : '';

  if (routeChanged) view.querySelector('h1')?.focus();
  else if (focused) {
    for (const b of view.querySelectorAll('[data-key]')) {
      if (b.getAttribute('data-key') === focused) {
        b.focus();
        break;
      }
    }
  }
}

// ---------- side panel ----------

function facts(c) {
  const rows = [
    ['Status', el('span', { class: `status-word st-${c.status}`, text: LABELS[c.status] ?? c.status })],
    ['Stage', strip(c)],
    ['Project', c.project],
    ['Owner', c.owner ? c.owner.name : 'Nobody has claimed it'],
  ];
  const since = shortAgo(c.lastActivityAt);
  if (since) rows.push(['Last active', since]);
  if (c.cycle > 1) rows.push(['Review round', String(c.cycle)]);
  if (c.signal) rows.push(['Needs', c.signal]);
  if (c.unsynced) rows.push(['Sync', 'Not synced yet']);
  return el('dl', { class: 'facts' }, rows.map(([k, v]) => [el('dt', { text: k }), el('dd', {}, v)]));
}

async function openPanel(c, trigger) {
  const dialog = $('panel');
  const token = {};
  state.panel = { token, key: keyOf(c), trigger };
  dialog.className = `panel st-${c.status}`;
  $('panel-id').textContent = `${c.id} in ${c.project}`;
  $('panel-title').textContent = c.title;
  const body = $('panel-body');
  const timeline = el('div', {}, el('p', { class: 'note', text: 'Loading the timeline' }));
  const acks = c.acknowledged ?? [];
  const parts = [facts(c)];
  if (acks.length) parts.push(el('div', { class: 'acks' }, el('p', { text: 'Started despite a warning' }), el('ul', {}, acks.map((a) => el('li', { text: warningWord(a) })))));
  parts.push(el('h3', { text: 'Timeline' }), timeline);
  body.replaceChildren(...parts);
  body.scrollTop = 0;
  if (!dialog.open) dialog.showModal();
  $('panel-close').focus();

  let detail = null;
  try {
    const res = await fetch(`/api/unit/${encodeNs(c.project)}/${encodeURIComponent(c.id)}`, { cache: 'no-store' });
    if (res.ok) detail = await res.json();
  } catch {
    detail = null;
  }
  if (state.panel?.token !== token) return;
  const lines = detail?.timeline ?? null;
  if (!lines) timeline.replaceChildren(el('p', { class: 'note', text: "Couldn't load the timeline. Close this and open the card again." }));
  else if (lines.length === 0) timeline.replaceChildren(el('p', { class: 'note', text: 'Nothing recorded yet.' }));
  else timeline.replaceChildren(el('ol', { class: 'timeline' }, lines.map((l) => el('li', {}, el('time', { datetime: l.at, text: when(l.at) }), el('span', { text: l.text })))));
}

function closePanel() {
  const dialog = $('panel');
  if (dialog.open) dialog.close();
}

function onPanelClosed() {
  const was = state.panel;
  state.panel = null;
  if (!was) return;
  // Give focus back to the card that opened the panel, even if a refresh rebuilt it.
  let target = was.trigger?.isConnected ? was.trigger : null;
  if (!target) for (const b of document.querySelectorAll('[data-key]')) if (b.getAttribute('data-key') === was.key) target = b;
  (target ?? $('main')).focus();
}

/** Keep Tab inside the open panel, and let Escape close it. */
function onPanelKey(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    closePanel();
    return;
  }
  if (e.key !== 'Tab') return;
  const dialog = $('panel');
  const items = [...dialog.querySelectorAll('button, [href], [tabindex]:not([tabindex="-1"])')].filter((n) => !n.hidden && n.offsetParent !== null);
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

// ---------- start ----------

function start() {
  const dialog = $('panel');
  dialog.addEventListener('keydown', onPanelKey);
  dialog.addEventListener('close', onPanelClosed);
  // A click on the backdrop (outside the panel's box) closes it.
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closePanel();
  });
  $('panel-close').addEventListener('click', closePanel);
  $('refresh').addEventListener('click', refreshNow);
  window.addEventListener('hashchange', () => {
    closePanel();
    render(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void load();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') void load();
  }, POLL_MS);
  setInterval(renderFreshness, TICK_MS);
  render(false);
  void load();
}

start();
