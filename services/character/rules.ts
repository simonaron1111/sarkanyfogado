// Character rules, following the freely licensed D&D 5e System Reference Document.
export const RACES = ['Ember', 'Elf', 'Törpe', 'Félszerzet', 'Gnóm', 'Félelf', 'Félork', 'Sárkányszülött', 'Tiefling'];

export const HIT_DICE: Record<string, number> = {
  Barbár: 12, Bárd: 8, Druida: 8, Harcos: 10, Kósza: 10, Paplovag: 10,
  Pap: 8, Szerzetes: 8, Varázsló: 6, Boszorkánymester: 8, Mágus: 6, Zsivány: 8,
};

export const ABILITIES = ['ERŐ', 'ÜGY', 'ÁLL', 'INT', 'BÖL', 'KAR'] as const;

/** Experience needed for level 1, 2, 3 ... 20. */
const LEVELS = [
  0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000,
  85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000,
];

export const levelFor = (xp: number): number => LEVELS.filter((needed) => xp >= needed).length;

export const modifier = (score: number): number => Math.floor((score - 10) / 2);

/** Full hit die at level 1, the rounded-up average afterwards; at least 1 per level. */
export function maxHp(cls: string, level: number, constitution: number): number {
  const die = HIT_DICE[cls]!;
  const con = modifier(constitution);
  return Math.max(1, die + con) + (level - 1) * Math.max(1, die / 2 + 1 + con);
}

/** The classic ability roll: four six-sided dice, drop the lowest. */
export function rollAbility(d6: () => number): number {
  const dice = [d6(), d6(), d6(), d6()].sort((a, b) => b - a);
  return dice[0]! + dice[1]! + dice[2]!;
}
