import fs from 'node:fs';
import path from 'node:path';
import { TurnRecord } from '../shared/board.ts';
import { config } from './config.ts';

/** The finished turns of each session, newest last, saved in ~/.smith/turns. */

const MAX_TURNS = 100;
const dir = path.join(config.storageDir, 'turns');

export class TurnHistory {
  private sessions: Map<string, TurnRecord[]> = new Map();

  private file = (sessionId: string) => path.join(dir, `${sessionId}.json`);

  list(sessionId: string): TurnRecord[] {
    let turns = this.sessions.get(sessionId);
    if (!turns) {
      turns = [];
      try {
        const saved = JSON.parse(fs.readFileSync(this.file(sessionId), 'utf-8'));
        if (Array.isArray(saved)) turns = saved;
      } catch (err: any) {
        if (err.code !== 'ENOENT') console.warn(`Turns of ${sessionId} are unreadable; starting a new list.`, err);
      }
      this.sessions.set(sessionId, turns);
    }
    return turns;
  }

  add(turn: TurnRecord) {
    const turns = this.list(turn.sessionId);
    turns.push(turn);
    if (turns.length > MAX_TURNS) turns.splice(0, turns.length - MAX_TURNS);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = this.file(turn.sessionId);
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(turns), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    } catch (err) {
      console.error(`Failed to save the turns of ${turn.sessionId}:`, err);
    }
  }

  delete(sessionId: string) {
    this.sessions.delete(sessionId);
    fs.rmSync(this.file(sessionId), { force: true });
  }
}
