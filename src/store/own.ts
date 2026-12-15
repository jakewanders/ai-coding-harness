/** An own property of `record`, for keys that came from an event: `toString` and `__proto__` are then ordinary keys. */
export function own<T>(record: Record<string, T> | null | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}
