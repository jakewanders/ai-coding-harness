import { defineGate, registerGate } from '../registry/gates.js';
export const reviewVerdictShip = registerGate(defineGate({
    id: 'review_verdict_ship',
    stage: 'review',
    description: "The current cycle's synthesized review verdict is ship.",
    severity: 'block',
    check: (ctx) => {
        let verdict = ctx.state.reviews?.[ctx.state.cycle];
        if (!verdict) {
            const text = ctx.readDoc?.(`reviews/cycle-${ctx.state.cycle}.json`) ?? null;
            if (text !== null) {
                try {
                    verdict = JSON.parse(text).verdict;
                }
                catch { /* unreadable review file counts as missing */ }
            }
        }
        if (verdict === 'ship')
            return { pass: true };
        return { pass: false, remedy: verdict ? `review verdict for cycle ${ctx.state.cycle} is ${verdict}; fix the findings in build and re-review, then evidence synthesize` : `no synthesized review for cycle ${ctx.state.cycle}; record the review columns and run evidence synthesize` };
    },
}));
