/** Shared categorical bucket identity for analytics and its drill-through filters. */
export const OPERATIONAL_UNSPECIFIED = "__UNSPECIFIED__";

export function categoricalKey(value: string | null | undefined): string {
  return value?.trim() || OPERATIONAL_UNSPECIFIED;
}
