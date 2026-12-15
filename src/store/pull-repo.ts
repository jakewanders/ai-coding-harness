import { canonicalNamespace, repoNamespace } from './paths.js';

/** `owner/repo#7`, `group/sub/project!7`: the repo part of a pull shorthand. */
const SHORT_REPO = /^((?:[\w.-]+\/)+[\w.-]+)[#!]\d{1,20}$/;
/**
 * A pull url whose path before the pull's segment is the repo's clone path, on the usual code hosts: `pull/7`,
 * `pulls/7`, `-/merge_requests/7`, `pull-requests/7` and `_git/<repo>/pullrequest/7`. A review host's `+/7` and a
 * mailing-list host's `patches/7` name no clone path, so they are not read.
 */
const URL_REPO = /^(https?:\/\/[^?#\s]+?)(?:\/-)?\/(?:pull|pulls|pull-requests|pullrequest|merge_requests)\/\d{1,20}(?:[/?#]|$)/i;
/** A self-hosted `projects/<key>/repos/<repo>/pull-requests/7`: its web path is not its clone path. */
const SERVER_LAYOUT = /\/projects\/[^/]+\/repos\//i;

/** A namespace's repo path: everything after its host. */
const pathOf = (ns: string): string => ns.slice(ns.indexOf('/') + 1);

/**
 * The namespace of the repo a pull ref names, when it names one and that is not `ns`'s repo (closing review m8):
 * the shorthand's `owner/repo` on `ns`'s host, or the url's repo. A repo is `ns`'s when its path after the host is
 * the same (R74), so an ssh host alias (`git@work-alias:o/r`) or another ssh host of one web host keeps its own
 * pulls. Null for a ref that names no repo (`#7`, `!7`), names `ns`'s repo, or can't be compared: `ns` is a
 * `local/...` namespace, or the repo has no namespace.
 */
export function foreignPullRepo(ref: string, ns: string): string | null {
  if (ns.startsWith('local/')) return null;
  const named = ref.trim();
  const short = SHORT_REPO.exec(named);
  let other: string | null = null;
  if (short) {
    other = canonicalNamespace(`${ns.split('/')[0]}/${short[1]}`);
  } else {
    const url = URL_REPO.exec(named);
    if (!url || SERVER_LAYOUT.test(url[1]!)) return null;
    const derived = repoNamespace(url[1]!, 'repo');
    other = derived.startsWith('local/') ? null : derived;
  }
  return other && pathOf(other) !== pathOf(ns) ? other : null;
}
