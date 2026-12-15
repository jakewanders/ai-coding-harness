import type { z } from 'zod';
import type { ConfigError } from '../contracts/header.js';
import { canonicalNamespace } from '../store/paths.js';
import { REMOVED_KEYS, upgradeLegacyConfig } from './legacy.js';
import { HarnessConfigSchema, type HarnessConfig } from './schema.js';
import { lineOfPath, type LocatedDocument } from './yaml.js';

export const MIGRATION_NOTE = 'run `system config` to migrate';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ---- zod shape walking, for valid_keys ---------------------------------------

type Def = { type: string; shape?: Record<string, z.ZodTypeAny>; innerType?: z.ZodTypeAny; valueType?: z.ZodTypeAny; element?: z.ZodTypeAny };

function defOf(schema: z.ZodTypeAny): Def {
  return (schema as unknown as { _zod: { def: Def } })._zod.def;
}

function unwrap(schema: z.ZodTypeAny): z.ZodTypeAny {
  let s = schema;
  for (;;) {
    const d = defOf(s);
    if ((d.type === 'optional' || d.type === 'nullable' || d.type === 'default') && d.innerType) s = d.innerType;
    else return s;
  }
}

/** Schema node reached by following `segments` through objects, records and arrays. */
function schemaAt(root: z.ZodTypeAny, segments: Array<string | number>): z.ZodTypeAny | null {
  let s: z.ZodTypeAny | null = unwrap(root);
  for (const seg of segments) {
    if (!s) return null;
    const d = defOf(s);
    if (d.type === 'object' && d.shape) s = d.shape[String(seg)] ?? null;
    else if (d.type === 'record' && d.valueType) s = d.valueType;
    else if (d.type === 'array' && d.element) s = d.element;
    else return null;
    if (s) s = unwrap(s);
  }
  return s;
}

/** Keys allowed at the object found at `segments`, or undefined if not an object. */
export function validKeysAt(root: z.ZodTypeAny, segments: Array<string | number>): string[] | undefined {
  const s = schemaAt(root, segments);
  if (!s) return undefined;
  const d = defOf(s);
  return d.type === 'object' && d.shape ? Object.keys(d.shape) : undefined;
}

// ---- namespaces (R51) ---------------------------------------------------------

/**
 * One layer with every namespace it names canonicalized, so layers merge on one key.
 * An error when two of its `repos:` keys differ only in letter case.
 */
function canonicalizeLayer(config: HarnessConfig, file: string, located: LocatedDocument | null): { config: HarnessConfig } | { error: ConfigError } {
  const out = { ...config };
  if (config.repos) {
    const typed = new Map<string, string>();
    for (const key of Object.keys(config.repos)) {
      const ns = canonicalNamespace(key);
      const first = typed.get(ns);
      if (first !== undefined) {
        const message = `repos keys "${first}" and "${key}" differ only in letter case, which namespaces ignore; keep one`;
        return { error: { file, path: `repos.${key}`, line: located ? lineOfPath(located, ['repos', key]) : null, message } };
      }
      typed.set(ns, key);
    }
    out.repos = Object.fromEntries(Object.entries(config.repos).map(([key, profile]) => [canonicalNamespace(key), profile]));
  }
  if (config.tickets) {
    out.tickets = config.tickets.map((rule) => (rule.repo ? { ...rule, repo: canonicalNamespace(rule.repo) } : rule));
  }
  return { config: out };
}

// ---- layer validation ---------------------------------------------------------

function issueToError(issue: z.core.$ZodIssue, file: string, located: LocatedDocument | null): ConfigError {
  const base = issue.path.map((p) => String(typeof p === 'symbol' ? p.description : p));
  let segments: Array<string | number> = [...issue.path.filter((p): p is string | number => typeof p !== 'symbol')];
  let message = issue.message;
  let parentSegments = segments.slice(0, -1);
  if (issue.code === 'unrecognized_keys') {
    const key = issue.keys[0] ?? '';
    parentSegments = segments;
    segments = [...segments, key];
    message = `unknown key "${key}"`;
  }
  const dotted = [...base, ...(issue.code === 'unrecognized_keys' ? [issue.keys[0] ?? ''] : [])].join('.');
  return {
    file,
    path: dotted,
    line: located ? lineOfPath(located, segments) : null,
    message,
    valid_keys: validKeysAt(HarnessConfigSchema, parentSegments),
  };
}

/** Validate one layer's raw value. Returns the typed config, its namespaces canonical, or a single ConfigError. */
export function validateLayer(raw: unknown, file: string, located: LocatedDocument | null): { config: HarnessConfig; deprecations?: string[] } | { error: ConfigError } {
  if (!isPlainObject(raw)) {
    return { error: { file, path: '', line: located ? lineOfPath(located, []) : null, message: 'config must be a mapping' } };
  }
  if ('schema' in raw && raw.schema !== 1) {
    return {
      error: {
        file,
        path: 'schema',
        line: located ? lineOfPath(located, ['schema']) : null,
        message: `unsupported config schema ${JSON.stringify(raw.schema)}; expected 1 (${MIGRATION_NOTE})`,
      },
    };
  }
  const removed = Object.keys(REMOVED_KEYS).find((key) => key in raw);
  if (removed) {
    return {
      error: {
        file,
        path: removed,
        line: located ? lineOfPath(located, [removed]) : null,
        message: REMOVED_KEYS[removed]!,
        valid_keys: validKeysAt(HarnessConfigSchema, []),
      },
    };
  }
  const upgraded = upgradeLegacyConfig(raw);
  const result = HarnessConfigSchema.safeParse(upgraded.raw);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    return { error: issueToError(issue, file, located) };
  }
  const canonical = canonicalizeLayer(result.data, file, located);
  if ('error' in canonical) return canonical;
  return upgraded.notes.length ? { ...canonical, deprecations: upgraded.notes.map((n) => `${file}: ${n}`) } : canonical;
}

