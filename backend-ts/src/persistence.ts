function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]";
}

export function sanitizeForPersistence<T>(value: T): T {
  if (value === undefined) {
    return undefined as T;
  }

  if (value === null) {
    return value;
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeForPersistence(item))
      .filter((item) => item !== undefined) as T;
  }

  if (isPlainObject(value)) {
    const sanitizedEntries = Object.entries(value).flatMap(([key, nextValue]) => {
      if (nextValue === undefined) {
        return [];
      }

      const sanitizedValue = sanitizeForPersistence(nextValue);
      if (sanitizedValue === undefined) {
        return [];
      }

      return [[key, sanitizedValue] as const];
    });

    return Object.fromEntries(sanitizedEntries) as T;
  }

  return value;
}
