import type { MaterialId } from "../types";

export const MATERIAL_LABELS: Record<MaterialId, string> = {
  al6061: "6061-T6 Aluminum",
  steel4140: "4140 Steel",
  ss304: "304 Stainless",
  brass360: "C360 Brass",
  delrin: "Acetal (Delrin)",
};

/**
 * Returns the human-readable material name for engine diagnostics.
 */
export function getMaterialLabel(material: MaterialId): string {
  return MATERIAL_LABELS[material] ?? material;
}
