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
