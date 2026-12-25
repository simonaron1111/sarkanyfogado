// The live game as a pure fold over its events.
import type { Roll } from './dice.ts';

export interface Combatant {
  id: string;
  name: string;
  kind: 'hero' | 'monster';
  userId?: string;
  hp: number;
  maxHp: number;
  armorClass: number;
  initiativeBonus: number;
  initiative?: number;
}

export type TableEvent =
  | { type: 'opened'; title: string; dmId: string; combatants: Combatant[] }
  | { type: 'said'; by: string; text: string }
  | { type: 'rolled'; by: string; label: string; roll: Roll }
  | { type: 'monsterAdded'; monster: Combatant }
  | { type: 'initiativeRolled'; results: { id: string; initiative: number }[] }
  | { type: 'turnPassed' }
  | { type: 'hpChanged'; id: string; delta: number }
  | { type: 'closed'; xp: number };

export interface Table {
  title: string;
  dmId: string;
  closed: boolean;
  combatants: Combatant[];
  /** 0 means that there is no fight. */
  round: number;
  turn: number;
}

export function apply(table: Table | null, event: TableEvent): Table {
  if (event.type === 'opened') {
    return { title: event.title, dmId: event.dmId, combatants: event.combatants, closed: false, round: 0, turn: 0 };
  }
  if (!table) throw new Error('The first event must be "opened"');
  switch (event.type) {
    case 'said':
    case 'rolled':
      return table; // part of the story, but it does not change the board
    case 'monsterAdded':
      return { ...table, combatants: [...table.combatants, event.monster] };
    case 'initiativeRolled': {
      const by = new Map(event.results.map((r) => [r.id, r.initiative]));
      const combatants = table.combatants
        .map((c) => ({ ...c, initiative: by.get(c.id) ?? 0 }))
        .sort((a, b) => b.initiative - a.initiative || b.initiativeBonus - a.initiativeBonus);
      return { ...table, combatants, round: 1, turn: 0 };
    }
    case 'turnPassed': {
      // Skip those who are down; the round grows when the order starts again.
      let { turn, round } = table;
      for (let i = 0; i < table.combatants.length; i++) {
        turn++;
        if (turn >= table.combatants.length) { turn = 0; round++; }
        if (table.combatants[turn]!.hp > 0) break;
      }
      return { ...table, turn, round };
    }
    case 'hpChanged':
      return {
        ...table,
        combatants: table.combatants.map((c) =>
          c.id === event.id ? { ...c, hp: Math.min(c.maxHp, Math.max(0, c.hp + event.delta)) } : c),
      };
    case 'closed':
      return { ...table, closed: true };
  }
}

export const replay = (events: TableEvent[]): Table | null => events.reduce<Table | null>(apply, null);
