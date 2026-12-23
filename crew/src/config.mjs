// One place for every setting the crew uses. Nothing secret lives here: the copy's database is a
// throwaway container that only this machine can reach and that asks for no sign-in, and the key
// the copy signs sessions with is made fresh on this machine and never committed.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
const at = (...parts) => path.join(ROOT, ...parts);

export const cfg = {
  // the copy of the app and its throwaway database
  appDir: at('app'),
  pgHost: process.env.RUSH_PG_HOST ?? '127.0.0.1',
  pgPort: Number(process.env.RUSH_PG_PORT ?? 54329),
  pgUser: 'postgres',
  dbName: 'rushhour',
  candidateDb: 'rushhour_candidate',
  // the copy's own session key, made once and kept beside the other state (see copyKey below)
  get jwtSecret() {
    return copyKey();
  },
  basePort: 3901,
  candidatePort: 3902,

  // where the night is written down
  hourFile: (seed) => at('replay', `hour-${seed}.json`),
  logFile: at('runs', 'night-shift.log'),
  eventsFile: at('runs', 'night-shift.jsonl'),
  stateDir: at('runs', 'state'),
  dataFile: at('docs', 'data.json'),

  // the merge rule: answers must match, and reads or records must drop by half without the other rising
  minDrop: 0.5,
  noise: 0.02,
  triesPerPage: 2,
  minutesBetweenHours: 20,
  // a page is worth a fix when one visit costs at least this many database reads
  worthFixingReads: 1000,

  // the outside world
  repo: process.env.RUSH_REPO ?? 'AK-deploy/rush-hour',
  ghUser: process.env.RUSH_GH_USER ?? 'officialasishkumar',
  sonarHost: process.env.RUSH_SONAR_HOST ?? 'https://sonarcloud.io',
  sonarProject: process.env.RUSH_SONAR_PROJECT ?? 'AK-deploy_rush-hour',
  gateWaitMinutes: Number(process.env.RUSH_GATE_WAIT_MINUTES ?? 12),

  // who thinks: Tirion writes every change, a small local model does the Omega agents' reading
  tirionBin: process.env.RUSH_TIRION_BIN ?? 'tirion',
  tirionProvider: process.env.RUSH_TIRION_PROVIDER ?? 'claude_code',
  tirionTimeoutSec: 900,
  agentModelUrl: process.env.RUSH_AGENT_MODEL_URL ?? 'http://127.0.0.1:11434/v1',
  agentModel: process.env.RUSH_AGENT_MODEL ?? 'gemma4:e4b',
};

export const pgUrl = (db = cfg.dbName) => `postgresql://${cfg.pgUser}@${cfg.pgHost}:${cfg.pgPort}/${db}`;

// The copy needs a key to sign made-up readers in. It is random, lives only in runs/state (which
// git ignores), and is reused after a restart so a resumed replay signs readers in the same way.
function copyKey() {
  const file = path.join(cfg.stateDir, 'copy-key');
  if (!existsSync(file)) {
    mkdirSync(cfg.stateDir, { recursive: true });
    writeFileSync(file, randomBytes(24).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(file, 'utf8').trim();
}
