/** Run one step of a hook; a failure counts as "nothing to say", so a hook never fails on it. */
export function soft(fallback, step) {
    try {
        return step();
    }
    catch {
        return fallback;
    }
}
