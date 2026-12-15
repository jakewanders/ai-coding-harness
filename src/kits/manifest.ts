import fs from 'node:fs';
import path from 'node:path';
import type { HarnessConfig } from '../config/schema.js';
import { validateLayer } from '../config/validate.js';
import { parseYamlDocument, documentError, type LocatedDocument } from '../config/yaml.js';
import type { ConfigError } from '../contracts/header.js';
import type { Rule } from '../diffaudit/rules.js';

export interface KitDoc {
  path: string;
  tags: string[];
  capabilities: string[];
}

export interface Kit {
  name: string;
  dir: string;
  fragment: Partial<HarnessConfig>;
  docs: KitDoc[];
  rules: Rule[];
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function parseRules(raw: unknown, file: string): Rule[] | { error: ConfigError } {
  const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.rules) ? raw.rules : [];
  const rules: Rule[] = [];
  for (const [i, r] of list.entries()) {
    if (!isRecord(r) || typeof r.id !== 'string' || typeof r.pattern !== 'string' || typeof r.files !== 'string' || typeof r.message !== 'string') {
      return { error: { file, path: `rules.${i}`, line: null, message: 'rule needs id, pattern, files and message', valid_keys: ['id', 'pattern', 'files', 'severity', 'message'] } };
    }
    const severity = r.severity;
    if (severity !== undefined && !['blocker', 'major', 'minor', 'note'].includes(String(severity))) {
      return { error: { file, path: `rules.${i}.severity`, line: null, message: `severity must be blocker, major, minor or note; got ${JSON.stringify(severity)}` } };
    }
    rules.push({ id: r.id, pattern: r.pattern, files: r.files, severity: (severity as Rule['severity']) ?? 'minor', message: r.message });
  }
  return rules;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Parse one kit file, returning its plain value or the read or syntax error. */
function readYaml(file: string): { located: LocatedDocument; raw: unknown } | { error: ConfigError } {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { error: { file, path: '', line: null, message: `cannot read file: ${(e as Error).message}` } };
  }
  const located = parseYamlDocument(text);
  const syntax = documentError(located, file);
  if (syntax) return { error: syntax };
  try {
    return { located, raw: located.doc.toJS() ?? {} };
  } catch (e) {
    return { error: { file, path: '', line: null, message: `cannot read YAML: ${(e as Error).message}` } };
  }
}

/**
 * Read `<dir>/kit.yaml` (config fragment plus docs and rules) and `<dir>/rules.yaml`.
 * Never throws: a missing, unreadable, malformed or invalid file comes back as an error.
 */
export function loadKit(dir: string): Kit | { error: ConfigError } {
  const file = path.join(dir, 'kit.yaml');
  if (!fs.existsSync(file)) return { error: { file, path: '', line: null, message: 'kit.yaml missing' } };
  const read = readYaml(file);
  if ('error' in read) return read;
  const { located, raw } = read;
  if (!isRecord(raw)) return { error: { file, path: '', line: null, message: 'kit.yaml must be a mapping' } };
  const { docs: rawDocs, rules: rawRules, ...fragmentRaw } = raw;

  const docs: KitDoc[] = [];
  for (const d of Array.isArray(rawDocs) ? rawDocs : []) {
    if (!isRecord(d) || typeof d.path !== 'string') return { error: { file, path: 'docs', line: null, message: 'each doc needs a path', valid_keys: ['path', 'tags', 'capabilities'] } };
    docs.push({ path: path.resolve(dir, d.path), tags: strings(d.tags), capabilities: strings(d.capabilities) });
  }

  let rules = parseRules(rawRules ?? [], file);
  if ('error' in rules) return rules;
  const rulesFile = path.join(dir, 'rules.yaml');
  if (fs.existsSync(rulesFile)) {
    const rulesRead = readYaml(rulesFile);
    if ('error' in rulesRead) return rulesRead;
    const extra = parseRules(rulesRead.raw, rulesFile);
    if ('error' in extra) return extra;
    rules = [...rules, ...extra];
  }

  const validated = validateLayer(fragmentRaw, file, located);
  if ('error' in validated) return validated;
  const fragment: Partial<HarnessConfig> = { ...validated.config };
  if (rules.length) fragment.diffaudit = { rules: [...(fragment.diffaudit?.rules ?? []), ...rules] };
  return { name: path.basename(dir), dir, fragment, docs, rules };
}
