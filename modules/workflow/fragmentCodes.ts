/**
 * An item's code: its list's prefix and its number, padded to at least two
 * digits and to as many as the list's largest number has, so every code of
 * one list has the same width (REQ-01 … REQ-99, then REQ-001 … REQ-100).
 */
export function formatCode(prefix: string, number: number, listLength: number): string {
  const width = Math.max(2, String(listLength).length);
  return `${prefix}-${String(number).padStart(width, "0")}`;
}
