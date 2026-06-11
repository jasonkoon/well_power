// Central config for the wells. Rename display names freely.
// well_id is the stable key stored in D1 and sent from Home Assistant.

export interface Well {
  id: string;
  name: string;
  color: string; // chart line color
}

export const WELLS: Well[] = [
  { id: "upper_well", name: "Upper Well", color: "#2563eb" },
  { id: "lower_well", name: "Lower Well", color: "#16a34a" },
];

export const WELL_IDS = new Set(WELLS.map((w) => w.id));

export function isValidWell(id: string): boolean {
  return WELL_IDS.has(id);
}
