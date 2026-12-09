import { MOVEMENT_ALIASES } from "./catalog";
import type { MovementRow } from "./db";
import { MOVEMENT_LIBRARY } from "./movement-library";

export type ImplementCategory = "dumbbell" | "kettlebell" | "barbell" | "odd" | "vest";

const LIB_CATEGORY = new Map(MOVEMENT_LIBRARY.map((movement) => [movement.id, movement.category]));

const CATALOG_CATEGORY: Record<string, ImplementCategory> = {
  back_squat: "barbell",
  front_squat: "barbell",
  overhead_squat: "barbell",
  deadlift: "barbell",
  bench_press: "barbell",
  press: "barbell",
  push_press: "barbell",
  push_jerk: "barbell",
  split_jerk: "barbell",
  jerk: "barbell",
  squat_clean: "barbell",
  power_clean: "barbell",
  hang_power_clean: "barbell",
  squat_snatch: "barbell",
  power_snatch: "barbell",
  hang_power_snatch: "barbell",
  clean_and_jerk: "barbell",
  clean: "barbell",
  snatch: "barbell",
  thruster: "barbell",
  sdhp: "barbell",
  swing: "kettlebell",
  "kb-swing": "kettlebell",
  "kb-goblet-squat": "kettlebell",
  "kb-clean": "kettlebell",
  "kb-snatch": "kettlebell",
  "kb-front-rack-carry": "kettlebell",
  "wall-ball": "odd",
  "med-ball-clean": "odd",
  "sandbag-carry": "odd",
  "sled-push": "odd",
  "farmer-carry": "odd",
  goblet_squat: "dumbbell",
  wall_ball: "odd",
};

export function implementCategory(slug: string): ImplementCategory | null {
  const library = LIB_CATEGORY.get(slug);
  if (library === "dumbbell") return "dumbbell";
  if (library === "weighted_vest") return "vest";
  if (library) return null;
  return CATALOG_CATEGORY[slug] ?? null;
}

const PR_CATEGORIES = new Set<ImplementCategory>(["barbell", "dumbbell", "kettlebell"]);
const ALIAS = new Map(MOVEMENT_ALIASES);

export type LoadPrLink = { href: string; name: string };
export type LoadPrLinks = { hasLoaded: boolean; links: LoadPrLink[] };

export function loadPrLinks(
  detected: { slug: string; name: string }[],
  movements: MovementRow[],
): LoadPrLinks {
  const prMovements = new Map(
    movements.filter((movement) => movement.scoreKind === "load").map((movement) => [movement.slug, movement]),
  );
  const seen = new Set<string>();
  const links: LoadPrLink[] = [];
  let hasLoaded = false;

  for (const movement of detected) {
    const normalized = ALIAS.get(movement.slug) ?? movement.slug;
    const category = implementCategory(movement.slug) ?? implementCategory(normalized);
    if (!category || !PR_CATEGORIES.has(category)) continue;
    hasLoaded = true;
    if (seen.has(normalized)) continue;
    const prMovement = prMovements.get(normalized);
    if (!prMovement) continue;
    seen.add(normalized);
    links.push({ href: `/prs#${prMovement.slug}`, name: prMovement.name });
  }

  return { hasLoaded, links };
}
