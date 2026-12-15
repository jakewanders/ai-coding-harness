/** An own property of `record`, for keys that came from an event: `toString` and `__proto__` are then ordinary keys. */
export declare function own<T>(record: Record<string, T> | null | undefined, key: string): T | undefined;
