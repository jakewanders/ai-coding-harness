/** Text that came from a teammate's event: control characters removed, whitespace collapsed, length capped. */
export declare function safeText(raw: string, max?: number): string;
/** An id for an instruction or a response: unsafe characters replaced, never shortened or respaced (ids are bounded). */
export declare function idText(id: string): string;
/**
 * A question as it is shown. An answer is matched on this form, so answering under the shown text counts even
 * when cleaning or the cap changed it.
 */
export declare function questionText(question: string): string;
