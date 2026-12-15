import { asksUser } from '../team/check.js';
/**
 * Whether the hook stops and asks the person before the call runs (§7.5, as amended by R63 and R65).
 *
 * - Only warnings that ask count: multiple_claims informs and never asks (R63).
 * - Edit, Write and `git commit`: the warnings are editTimeWarnings (someone else, or your other active session,
 *   holds the unit now), so any of them asks. Dependencies and overlap were accepted at claim time.
 * - start, claim, advance and depend ask only when the call carries a token (R65). Without one the tool refuses
 *   with needs_confirmation and does nothing, so the permission prompt is the one moment the person consents, and
 *   an agent can never approve its own token.
 * - The engine never checks start, claim or advance for someone who may already write (holds the claim, or resumes
 *   their own idle session's), so they are never asked. depend checks what the holder adds (R62), so it asks only
 *   someone who may write; anyone else is refused by the tool first.
 */
export function shouldAsk({ on, warnings, relation, carriesToken }) {
    if (!warnings.some(asksUser))
        return false;
    if (on === 'edit' || on === 'commit')
        return true;
    if (!carriesToken)
        return false;
    const mayWrite = relation === 'mine' || relation === 'mine_resume';
    return on === 'depend' ? mayWrite : !mayWrite;
}
