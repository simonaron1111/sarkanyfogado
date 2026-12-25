// The join saga as a pure function: (state, trigger) -> what to do next.
// It touches neither the database nor the broker, so it is easy to test.
//
//   join ──► PENDING ──character.locked──► CONFIRMED ──leave──► LEFT
//               │
//               ├──character.refused──► REJECTED   (compensation: free the seat)
//               └──leave──► LEFT ──character.locked──► unlock the character again

export type State = 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'LEFT';
export type SessionStatus = 'OPEN' | 'RUNNING' | 'FINISHED' | 'CANCELLED';
export type Trigger = 'character.locked' | 'character.refused' | 'leave';

export interface Decision {
  /** New state; undefined means that the enrollment does not change. */
  state?: State;
  freeSeat?: boolean;
  unlockCharacter?: boolean;
  reason?: string;
}

export function decide(state: State, session: SessionStatus, trigger: Trigger): Decision {
  switch (trigger) {
    case 'character.locked':
      if (state === 'PENDING' && session === 'OPEN') return { state: 'CONFIRMED' };
      // The answer came too late: undo the lock, because nobody will use it.
      if (state === 'PENDING') {
        return { state: 'REJECTED', freeSeat: true, unlockCharacter: true, reason: 'A játékalkalom közben lezárult' };
      }
      if (state === 'LEFT' || state === 'REJECTED') return { unlockCharacter: true };
      return {};
    case 'character.refused':
      return state === 'PENDING' ? { state: 'REJECTED', freeSeat: true } : {};
    case 'leave':
      if (state === 'PENDING') return { state: 'LEFT', freeSeat: true }; // the lock is undone when its answer arrives
      if (state === 'CONFIRMED') return { state: 'LEFT', freeSeat: true, unlockCharacter: true };
      return {};
  }
}
