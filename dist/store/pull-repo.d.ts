/**
 * The namespace of the repo a pull ref names, when it names one and that is not `ns`'s repo (closing review m8):
 * the shorthand's `owner/repo` on `ns`'s host, or the url's repo. A repo is `ns`'s when its path after the host is
 * the same (R74), so an ssh host alias (`git@work-alias:o/r`) or another ssh host of one web host keeps its own
 * pulls. Null for a ref that names no repo (`#7`, `!7`), names `ns`'s repo, or can't be compared: `ns` is a
 * `local/...` namespace, or the repo has no namespace.
 */
export declare function foreignPullRepo(ref: string, ns: string): string | null;
