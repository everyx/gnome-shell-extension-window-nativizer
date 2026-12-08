import {buildRuleKeyFromProperties, buildRuleState, parseRuleKey, parseRuleState} from './rules.js';
import {isDecoratableKind} from './detector.js';

export const PickRefusal = Object.freeze({
    UNIDENTIFIABLE: 'unidentifiable',
    NEVER_DECORATED: 'never-decorated',
    /** No suggested state: an extension too old to judge, so the pick is refused, not guessed. */
    NO_SUGGESTION: 'no-suggestion',
    NO_EFFECT: 'no-effect',
});

export function pickVerdict(properties = {}) {
    const key = buildKeyFrom(properties);
    if (!key)
        return {refusal: PickRefusal.UNIDENTIFIABLE};

    const {properties: picked} = parseRuleKey(key);
    if (picked && !isDecoratableKind(picked))
        return {refusal: PickRefusal.NEVER_DECORATED};

    const suggested = typeof properties?.suggestedState === 'string'
        ? parseRuleState(properties.suggestedState)
        : null;
    if (!suggested)
        return {refusal: PickRefusal.NO_SUGGESTION};

    // Only an explicit 'false' refuses: no answer at all is an older extension, refused above.
    if (properties.suggestedStateWouldChange === 'false')
        return {refusal: PickRefusal.NO_EFFECT};

    return {key, state: buildRuleState(suggested)};
}

function buildKeyFrom(properties) {
    try {
        return buildRuleKeyFromProperties(properties);
    } catch {
        return '';
    }
}
