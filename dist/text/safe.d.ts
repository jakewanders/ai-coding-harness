/** Text that came from a teammate's event: control characters removed, whitespace collapsed, length capped. */
export declare function safeText(raw: string, max?: number): string;
/** The longest teammate-set mode and branch a status line shows. */
export declare const MAX_MODE_SHOWN = 100;
export declare const MAX_BRANCH_SHOWN = 200;
/**
 * A unit's mode and branch as status lines and their data show them: both come from events a teammate may have
 * written, so they are cleaned and capped like names.
 */
export declare function shownFields(s: {
    mode: string;
    branch: string | null;
}): {
    mode: string;
    branch: string | null;
};
/** An id for an instruction or a response: unsafe characters replaced, never shortened or respaced (ids are bounded). */
export declare function idText(id: string): string;
/**
 * A question as it is shown. An answer is matched on this form, so answering under the shown text counts even
 * when cleaning or the cap changed it.
 */
export declare function questionText(question: string): string;
