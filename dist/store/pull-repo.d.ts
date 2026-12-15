/**
 * The namespace of the repo a pull ref names, when it names one and that differs from `ns` (closing review m8):
 * the shorthand's `owner/repo` on `ns`'s host, or the url's repo. Null for a ref that names no repo (`#7`, `!7`),
 * names `ns` itself, or can't be compared: `ns` is a `local/...` namespace, or the repo has no namespace.
 */
export declare function foreignPullRepo(ref: string, ns: string): string | null;
