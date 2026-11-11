export type Sex = "m" | "f";
export type Unit = "lb" | "kg";

export const DAY_TRACK = "day" as const;
export type TrackId = typeof DAY_TRACK;

export const FOCUSES = [
  { id: "mixed", label: "Mixed" },
  { id: "strength", label: "Strength" },
  { id: "heavy", label: "Heavy" },
  { id: "cardio", label: "Cardio" },
  { id: "engine", label: "Engine" },
  { id: "gymnastics", label: "Gymnastics" },
  { id: "olympic", label: "Olympic lifting" },
  { id: "rest", label: "Rest" },
] as const;

export type FocusId = (typeof FOCUSES)[number]["id"];

export function focusLabel(id: string): string {
  return FOCUSES.find((item) => item.id === id)?.label ?? id;
}

export const MEMBER_COLORS = [
  "#5b9cf8",
  "#ef7fb4",
  "#8fbf78",
  "#e3a14b",
  "#b18cf2",
  "#4fc1c1",
  "#e07a5f",
  "#e6c84f",
] as const;

export function normalizeMemberColor(value: string | null | undefined): string {
  const color = (value ?? "").trim();
  const short = color.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (short) {
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  }
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : "";
}

export function defaultMemberColor(index: number): string {
  const safe = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
  return MEMBER_COLORS[safe % MEMBER_COLORS.length];
}

export function inkForColor(color: string): string {
  const hex = normalizeMemberColor(color) || MEMBER_COLORS[0];
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const [red, green, blue] = channels.map((value) =>
    value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance > 0.18 ? "#1a1208" : "#f4efe6";
}
