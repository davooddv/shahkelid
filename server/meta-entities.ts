/** The Meta connector can JSON-encode the entity list inside its structured response.
 * Decode just that field, leaving malformed data unavailable for verification. */
export function metaEntities(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    // Meta sometimes returns IDs as bare 64-bit integers inside the encoded draft array.
    const parsed = JSON.parse(value, (_:string,v:unknown,ctx?:{source?:string}) =>
      typeof v==='number' && Number.isInteger(v) && !Number.isSafeInteger(v) && ctx?.source ? ctx.source : v);
    return Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}
