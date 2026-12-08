/** The numeric rules this tree shares; these look like `Math.round` and are not. */
export const SNAP_EPSILON = 0.001;

export function isPositiveFinite(value) {
    return Number.isFinite(value) && value > 0;
}

/** How far a scale may drift from a whole number and still read as one; a scale is float32. */
export const INTEGRAL_EPSILON = 0.001;

export const SnapDirection = Object.freeze({
    FLOOR: 1,
    CEIL: 2,
    ROUND: 3,
});

export function roundHalfAwayFromZero(value) {
    return value < 0 ? -Math.floor(-value + 0.5) : Math.floor(value + 0.5);
}

export function snapDirection(value, direction = SnapDirection.ROUND) {
    switch (direction) {
    case SnapDirection.FLOOR:
        return Math.floor(value + SNAP_EPSILON);
    case SnapDirection.CEIL:
        return Math.ceil(value - SNAP_EPSILON);
    case SnapDirection.ROUND:
        return value >= 0
            ? Math.round(value + SNAP_EPSILON)
            : -Math.round(-value + SNAP_EPSILON);
    default:
        return value;
    }
}
