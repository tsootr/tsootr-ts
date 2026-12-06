/** JSON that keeps bigint and Date (as the memory drivers keep them through structuredClone). */
export const encode = (value: unknown): string =>
  JSON.stringify(value, function (this: Record<string, unknown>, key, v) {
    const raw = this[key]
    if (typeof raw === 'bigint') return { $bigint: raw.toString() }
    if (raw instanceof Date) return { $date: raw.toISOString() }
    return v
  })

/** The reverse of `encode()`. Counters are stored as bare integers (`increment`), and come back as numbers. */
export const decode = <T>(text: string | null | undefined): T | undefined => {
  if (text === null || text === undefined) return undefined
  if (/^-?\d+$/.test(text)) return Number(text) as T
  return JSON.parse(text, (_k, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const keys = Object.keys(v)
      if (keys.length === 1 && keys[0] === '$bigint') return BigInt(v.$bigint)
      if (keys.length === 1 && keys[0] === '$date') return new Date(v.$date)
    }
    return v
  }) as T
}
