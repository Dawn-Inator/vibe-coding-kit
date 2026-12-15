import { createHash } from 'node:crypto';

export function canonical(value) {
  const active = new Set();
  function encode(v) {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'number' && Number.isFinite(v)) return JSON.stringify(v);
    if (typeof v !== 'object' || active.has(v)) throw new TypeError('Expected acyclic JSON');
    if (
      !Array.isArray(v) &&
      Object.getPrototypeOf(v) !== Object.prototype &&
      Object.getPrototypeOf(v) !== null
    )
      throw new TypeError('Expected plain JSON object');
    if (Object.getOwnPropertySymbols(v).length) throw new TypeError('Unexpected symbol');
    active.add(v);
    let result;
    if (Array.isArray(v)) {
      if (
        Object.keys(v).length !== v.length ||
        Object.getOwnPropertyNames(v).length !== v.length + 1 ||
        Array.from({ length: v.length }, (_, i) => i).some(
          (i) => !Object.hasOwn(v, i) || !Object.hasOwn(Object.getOwnPropertyDescriptor(v, i), 'value'),
        )
      )
        throw new TypeError('Expected dense JSON array');
      result = `[${v.map(encode).join(',')}]`;
    } else {
      const keys = Object.keys(v).sort();
      if (
        Object.getOwnPropertyNames(v).length !== keys.length ||
        keys.some((k) => !Object.hasOwn(Object.getOwnPropertyDescriptor(v, k), 'value'))
      )
        throw new TypeError('Expected JSON properties');
      result = `{${keys.map((k) => `${JSON.stringify(k)}:${encode(v[k])}`).join(',')}}`;
    }
    active.delete(v);
    return result;
  }
  return encode(value);
}
export const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
