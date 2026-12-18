// A plain object. Arrays are not records. A Date still counts, which admin JSON and eval traces rely on.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A plain object that is not a Date. Music drafts use this so a Date is not read as a field map.
export function isDataRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && !(value instanceof Date);
}

// Any non-null object, including an array. Catalog pages check their own fields after this guard.
export function isCatalogRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
