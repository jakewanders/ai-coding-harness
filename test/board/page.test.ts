import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { startBoard } from '../../src/board/server.js';
import { STATUS_ORDER } from '../../src/team/claims.js';
import { makeTmpDir } from '../helpers/tmp.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const boardDir = path.join(repoRoot, 'board');
const read = (file: string): string => fs.readFileSync(path.join(boardDir, file), 'utf8');

/** The page's three files (§7.6), read fresh per test so a missing file fails the test, not the module. */
const page = () => ({ html: read('index.html'), css: read('board.css'), js: read('board.js') });

/** The six status colors, in STATUS_ORDER, verbatim from §7.6. */
const STATUS_COLORS: Record<string, string> = {
  ready: '#7B8A97',
  in_progress: '#2F7466',
  waiting_on_human: '#C59B21',
  blocked: '#8C4E7E',
  stale: '#A29D92',
  done: '#6B8C4C',
};

describe('board page (static)', () => {
  it('page references no external origins', () => {
    const { html, css, js } = page();
    for (const [name, text] of [['index.html', html], ['board.css', css], ['board.js', js]] as const) {
      expect(text, name).not.toMatch(/\b(?:src|href|action)\s*=\s*["']?\s*(?:https?:)?\/\//i);
      expect(text, name).not.toMatch(/@import/i);
      expect(text, name).not.toMatch(/url\(\s*["']?\s*(?:https?:)?\/\//i);
      expect(text, name).not.toMatch(/https?:\/\//i);
    }
  });

  it('board.js never assigns innerHTML', () => {
    const { js } = page();
    expect(js).not.toMatch(/\.(?:innerHTML|outerHTML)\s*\+?=/);
    expect(js).not.toMatch(/insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|\beval\s*\(|new Function/);
  });

  it('css defines the six status colors from the spec', () => {
    const { css } = page();
    for (const status of STATUS_ORDER) {
      const hex = STATUS_COLORS[status]!;
      expect(css.toUpperCase(), status).toContain(hex);
    }
    for (const hex of ['#DDE5DE', '#FFFDF7', '#26302C']) expect(css.toUpperCase()).toContain(hex);
    expect(css).toMatch(/ui-rounded/);
    expect(css).toMatch(/system-ui/);
    expect(css).toMatch(/prefers-color-scheme:\s*dark/);
    expect(css).toMatch(/prefers-reduced-motion/);
    expect(css).toMatch(/tabular-nums/);
    expect(css).not.toMatch(/text-transform:\s*uppercase/i);
    expect(css).not.toMatch(/gradient\(/i);
  });

  it('works under the server CSP: no inline script, style or handlers', () => {
    const { html } = page();
    expect(html).toMatch(/<script[^>]+src="\/board\.js"[^>]*type="module"|<script[^>]+type="module"[^>]+src="\/board\.js"/);
    expect(html).toMatch(/<link[^>]+href="\/board\.css"/);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      expect(m[1]).toMatch(/\bsrc=/);
      expect(m[2]!.trim()).toBe('');
    }
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it('board.js sends the board header on refresh and polls every 10 seconds', () => {
    const { js } = page();
    expect(js).toMatch(/['"]X-Harness-Board['"]\s*:\s*['"]1['"]/);
    expect(js).toMatch(/\/api\/refresh/);
    expect(js).toMatch(/\/api\/snapshot/);
    expect(js).toMatch(/\/api\/unit\//);
    expect(js).toMatch(/POLL_MS\s*=\s*10_?000/);
    expect(js).toMatch(/visibilitychange/);
  });

  it('carries the spec copy and the statuses in board order', () => {
    const { html, js } = page();
    const all = html + js;
    expect(all).toContain("Couldn't reach the team repo. Showing data from");
    expect(all).toContain('Retrying every');
    expect(all).toContain('No work here yet. Start a unit from Claude Code with /harness:conductor.');
    expect(all).toContain('Refresh now');
    expect(all).toContain('Updated ');
    const labels = ['Ready', 'In progress', 'Waiting on owner', 'Blocked', 'Stale', 'Done'];
    const at = labels.map((l) => js.indexOf(`'${l}'`));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const s of STATUS_ORDER) expect(js).toContain(`${s}:`);
  });

  it('the side panel is a dialog that closes on Escape and gives focus back', () => {
    const { html, js } = page();
    expect(html).toMatch(/<dialog\b/);
    expect(js).toMatch(/showModal\(\)/);
    expect(js).toMatch(/'Escape'/);
    expect(js).toMatch(/\.focus\(\)/);
  });
});

describe('board page logic (fix round 1)', () => {
  // board.js starts itself only when a document exists, so its pure helpers load in node.
  // A computed specifier: the page is plain JavaScript with no type declarations to resolve.
  const load = async (): Promise<Record<string, any>> => import(new URL('../../board/board.js', import.meta.url).href);

  /** A stand-in for DOM nodes: just what the focus helpers touch. */
  function fakeView(keys: string[]) {
    let focused: string | null = null;
    const nodes = keys.map((k) => ({
      getAttribute: (name: string) => (name === 'data-focus' ? k : null),
      focus: () => { focused = k; },
      closest(sel: string) { return sel === '[data-focus]' ? this : null; },
    }));
    return { root: { querySelectorAll: (sel: string) => (sel === '[data-focus]' ? nodes : []) }, nodes, focused: () => focused };
  }

  it('a re-render puts focus back on the element with the same key, and moves nothing when nothing was focused (I1)', async () => {
    const { focusKeyOf, refocus } = await load();
    const before = fakeView(['heading', 'project:example.test/acme/web', 'card:x']);
    const key = focusKeyOf(before.nodes[1]);
    expect(key).toBe('project:example.test/acme/web');
    const after = fakeView(['heading', 'project:example.test/acme/api', 'project:example.test/acme/web']);
    expect(refocus(after.root, key)).toBe(true);
    expect(after.focused()).toBe('project:example.test/acme/web');
    // Focus on <body> (or anything without a key) is no key: nothing moves.
    expect(focusKeyOf({ closest: () => null })).toBeNull();
    expect(focusKeyOf(null)).toBeNull();
    const idle = fakeView(['heading']);
    expect(refocus(idle.root, null)).toBe(false);
    expect(idle.focused()).toBeNull();
  });

  it('every link and button the views build carries a focus key (I1)', () => {
    const { js } = page();
    // An element's props run from its tag to its first child, the next el( call.
    const built = [...js.matchAll(/el\(\s*'(?:a|button)',\s*\{/g)].map((m) => js.slice(m.index!, js.indexOf('el(', m.index! + 3)));
    expect(built.length).toBeGreaterThan(2);
    for (const props of built) expect(props, props).toMatch(/'data-focus'/);
    expect(js).toMatch(/el\('h1', \{[^}]*'data-focus'/);
  });

  it('parses the routes, the older-done list of a project included (R88)', async () => {
    const { parseRoute, doneHref, projectHref } = await load();
    expect(parseRoute('')).toEqual({ view: 'projects' });
    expect(parseRoute('#/')).toEqual({ view: 'projects' });
    expect(parseRoute('#/project/example.test/acme/web')).toEqual({ view: 'project', ns: 'example.test/acme/web' });
    expect(parseRoute('#/project/example.test/acme/web/done')).toEqual({ view: 'done', ns: 'example.test/acme/web' });
    // A project whose own name ends in "done" is that project, not a list.
    expect(parseRoute('#/project/example.test/acme/done', new Set(['example.test/acme/done']))).toEqual({ view: 'project', ns: 'example.test/acme/done' });
    expect(parseRoute('#/people')).toEqual({ view: 'people', ns: null });
    expect(parseRoute('#/people/example.test/acme/web')).toEqual({ view: 'people', ns: 'example.test/acme/web' });
    expect(parseRoute('#/project/%E0%A4%A')).toEqual({ view: 'projects' });
    expect(doneHref('example.test/a b/web')).toBe(`${projectHref('example.test/a b/web')}/done`);
    expect(doneHref('example.test/a b/web')).toBe('#/project/example.test/a%20b/web/done');
  });

  it('word tables ignore inherited keys (m2)', async () => {
    const { labelOf, stageWord, warningWord } = await load();
    expect(labelOf('waiting_on_human')).toBe('Waiting on owner');
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(labelOf(key)).toBe(key);
      expect(stageWord(key)).toBe(key);
      expect(warningWord(key)).toBe(key);
    }
    expect(stageWord('wrap_up')).toBe('wrap up');
    expect(warningWord('stale_claim')).toBe('Took over a stale claim');
  });

  it('an older answer never overwrites a newer one (m3)', async () => {
    const { sequencer } = await load();
    const seq = sequencer();
    const first = seq.next();
    const second = seq.next();
    expect(seq.accept(second)).toBe(true);
    expect(seq.accept(first)).toBe(false);
    expect(seq.accept(seq.next())).toBe(true);
  });

  it('the strip places the current stage by the card stageIndex (m4)', async () => {
    const { stageAt } = await load();
    expect(stageAt({ stage: 'review', stageIndex: 2 })).toBe(2);
    expect(stageAt({ stage: 'unknown', stageIndex: 4 })).toBe(4);
    expect(stageAt({ stage: 'build', stageIndex: -1 })).toBe(1);
    expect(stageAt({ stage: 'nope', stageIndex: 9 })).toBe(0);
  });

  it('board.js never sets a style attribute or inline style (m7)', () => {
    const { js } = page();
    expect(js).not.toMatch(/\.style\b/);
    expect(js).not.toMatch(/['"]style['"]\s*[:,]/);
    expect(js).not.toMatch(/setAttribute\(\s*['"]style/);
  });

  it('a hash change with the panel open forgets the panel before closing it, so focus goes to the new heading (m1)', () => {
    const { js } = page();
    expect(js).toMatch(/hashchange', \(\) => \{\s*state\.panel = null;\s*closePanel\(\);/);
  });

  it('uses the snapshot doneDays and links to the older done units (R87, R88)', () => {
    const { js } = page();
    expect(js).not.toMatch(/DONE_DAYS/);
    expect(js).toMatch(/doneDays/);
    expect(js).toMatch(/\/api\/snapshot\?all=1/);
    expect(js).toContain('Show ${plural(hidden, \'older done unit\')}');
    expect(js).toContain('Finished by ');
  });
});

describe('board page (served)', () => {
  const get = (url: string, p: string): Promise<{ status: number; type: string; body: string }> =>
    new Promise((resolve, reject) => {
      http.get(new URL(p, url), (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), body }));
      }).on('error', reject);
    });

  it('the server serves the three real page files', async () => {
    const storeRoot = makeTmpDir('harness-board-page');
    const b = await startBoard({
      storeRoot, boardDir, port: 0, intervalSeconds: 3600, staleMinutes: 120,
      fetch: async () => ({ fetched: false, ok: true, detail: '' }),
    });
    try {
      const html = await get(b.url, '/');
      expect(html.status).toBe(200);
      expect(html.body).toContain('/board.js');
      expect((await get(b.url, '/board.css')).type).toMatch(/text\/css/);
      const js = await get(b.url, '/board.js');
      expect(js.status).toBe(200);
      expect(js.type).toMatch(/text\/javascript/);
    } finally {
      await b.close();
    }
  });
});
