/** Run one step of a hook; a failure counts as "nothing to say", so a hook never fails on it. */
export declare function soft<T>(fallback: T, step: () => T): T;
