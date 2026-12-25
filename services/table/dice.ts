export interface Roll {
  notation: string;
  dice: number[];
  modifier: number;
  total: number;
}

/** Rolls standard dice notation such as "d20", "2d6+3" or "4d8-1". Returns null if it is invalid. */
export function roll(notation: string, random: (sides: number) => number): Roll | null {
  const match = /^(\d{0,2})d(\d{1,3})([+-]\d{1,3})?$/.exec(notation.toLowerCase().replaceAll(' ', ''));
  if (!match) return null;
  const count = Number(match[1] || 1);
  const sides = Number(match[2]);
  const modifier = Number(match[3] ?? 0);
  if (count < 1 || count > 20 || sides < 2) return null;
  const dice = Array.from({ length: count }, () => random(sides));
  return { notation: match[0], dice, modifier, total: dice.reduce((a, b) => a + b, modifier) };
}
