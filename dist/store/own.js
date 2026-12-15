/** An own property of `record`, for keys that came from an event: `toString` and `__proto__` are then ordinary keys. */
export function own(record, key) {
    return record && Object.hasOwn(record, key) ? record[key] : undefined;
}
