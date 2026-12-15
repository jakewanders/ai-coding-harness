import { createHash } from 'node:crypto';
import path from 'node:path';
import { gitRoot, mainCheckoutRoot, remoteUrl } from '../git/exec.js';
import type { ToolContext } from '../registry/tools.js';
import { resolveActor } from '../team/identity.js';
import { safeText } from '../text/safe.js';
import { enclosingNamespace } from './log.js';
import { NAMESPACE_RULE, canonicalNamespace, localDirSegment, repoNamespace } from './paths.js';

/**
 * Repo namespace for the checkout containing `cwd` (or `local/<dir>` outside
 * git; `<dir>` is the folder name slugged, see localDirSegment). With
 * `personalEmail` (team mode), a repo without a usable remote gets
 * `local/<sha256(lowercased email)[0..8]>/<dir>` so teammates' unrelated checkouts don't merge (§7.2).
 */
export function namespaceFor(cwd: string, opts: { personalEmail?: string } = {}): string {
  const root = gitRoot(cwd);
  // A linked worktree names its own folder; the namespace must come from the main checkout so both agree.
  const dir = localDirSegment(path.basename((root && mainCheckoutRoot(cwd)) ?? path.resolve(cwd)));
  const ns = repoNamespace(root ? remoteUrl(root) : null, dir);
  if (!opts.personalEmail || ns !== `local/${dir}`) return ns;
  // One person, one hash, whatever case their email is typed in (R58).
  const hash = createHash('sha256').update(opts.personalEmail.toLowerCase()).digest('hex').slice(0, 8);
  return `local/${hash}/${dir}`;
}

/** What toolNamespace needs: the checkout, and (for team mode) the config and acting person. */
export type NamespaceContext = Pick<ToolContext, 'cwd' | 'env'> & Partial<Pick<ToolContext, 'config' | 'actor'>>;

/**
 * The namespace tools use for `ctx.cwd`: namespaceFor, made per-person
 * (R15) when `team.remote` is configured.
 */
export function toolNamespace(ctx: NamespaceContext): string {
  if (!ctx.config?.config.team?.remote) return namespaceFor(ctx.cwd);
  return namespaceFor(ctx.cwd, { personalEmail: (ctx.actor ?? resolveActor(ctx.cwd, ctx.env)).email });
}

/**
 * canonicalNamespace for a typed `repo` input: throws, naming the rule, when it cannot be a namespace. With the
 * store root, it also throws when the namespace lies inside another namespace's `units/` or `ledger/` folder that
 * holds streams (R72, R74).
 */
export function typedNamespace(typed: string, root?: string): string {
  const ns = canonicalNamespace(typed);
  if (ns === null) throw new Error(`"${safeText(typed, 200)}" is not a repo namespace: ${NAMESPACE_RULE}`);
  const outer = root === undefined ? null : enclosingNamespace(root, ns);
  if (outer) throw new Error(`repo namespace "${ns}" lies inside the ${outer.folder} folder of ${outer.ns}; name another repo`);
  return ns;
}
