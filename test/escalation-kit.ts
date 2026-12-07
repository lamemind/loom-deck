import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// I transcript e il registro dei vivi stanno sotto la home: chi importa questo
// file la sposta prima di ogni lettura.
const HOME = mkdtempSync(join(tmpdir(), 'loom-esc-home-'));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
delete process.env.LOOM_DECK_DOCS_ROOT;

import { writeDelivery, type ProcessMark } from '../src/escalation-state.js';
import type { EscalationInput, EscalationIo } from '../src/escalation.js';
import type { HeadlessIo, LaunchOptions } from '../src/headless.js';

export const SOURCE_SID = '0a1b2c3d-1111-4222-8333-444455556666';
export const START = Date.parse('2026-12-07T10:00:00Z');

export function project(id: string, cfg: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), `loom-esc-${id}-`));
  mkdirSync(join(root, '.claude'), { recursive: true });
  writeFileSync(
    join(root, '.claude', 'loom-works.json'),
    JSON.stringify({ id, emoji: '🧪', owner: 'LOCAL', name: id, permissionMode: 'auto', ...cfg }),
  );
  mkdirSync(join(root, 'docs', 'tasks'), { recursive: true });
  writeFileSync(
    join(root, 'docs', 'tasks.md'),
    '# Tasks\n\n## Tasks Overview\n\n| ID | Pri | Prog | Task |\n| --- | --- | --- | --- |\n| T1 | ⚡ | 🟡 | Custode |\n| T2 | ⚡ | 🟡 | Altro custode |\n| T9 | ⚡ | 🟡 | Figlia |\n',
  );
  for (const t of ['T1', 'T2', 'T9']) writeFileSync(join(root, 'docs', 'tasks', `${t}-demo.md`), `# Task: ${t}\n`);
  return root;
}

export const REPORT = '**🚦 Segnalazioni**\n\n**S1** — il `deck` non chiude\n  subito · task · ignora\n';

export function input(root: string, sourceRoot: string, over: Partial<EscalationInput> = {}): EscalationInput {
  return {
    ancestor: 'T1',
    root,
    directives: ['2026-12-01-1000-su-t1'],
    source: { task: 'T9', root: sourceRoot, sessionId: SOURCE_SID, skill: 'run-task' },
    report: REPORT,
    ...over,
  };
}

/** Come finisce una session dell'antenato. */
export type Ending = 'delivered' | 'silent' | 'error' | 'denied' | 'denied after delivery' | 'hangs' | 'does not start';

export interface FakeIo extends EscalationIo {
  launches: { args: string[]; opts: LaunchOptions; at: number }[];
  queues: string[];
  killed: number[];
  notices: string[];
  /** Quante session sono vive adesso, e il massimo visto. */
  live: Set<number>;
  maxLive: number;
  clock: { now: number };
}

const RESULT = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'fatto', ...extra });

/**
 * Un `claude` finto: la session resta viva per tre giri d'attesa, poi finisce
 * nel modo che `endings` dice, nell'ordine dei lanci.
 */
export function fakeIo(endings: Ending[] = [], over: { headless?: Partial<HeadlessIo>; self?: ProcessMark; queueProblem?: string; ledger?: string } = {}): FakeIo {
  const clock = { now: START };
  const pending: { pid: number; root: string; request: string; ending: Ending; left: number; opts: LaunchOptions }[] = [];
  let nextPid = 5000;
  let nextSession = 1;
  const alive = new Set<number>([over.self?.pid ?? 100]);
  const io: FakeIo = {
    launches: [],
    queues: [],
    killed: [],
    notices: [],
    live: new Set(),
    maxLive: 0,
    clock,
    ledger: over.ledger ?? mkdtempSync(join(tmpdir(), 'loom-esc-ledger-')),
    self: over.self ?? { pid: 100, procStart: 'q' },
    headless: {
      env: { PATH: '/usr/bin', LOOM_TASK: 'T9', LOOM_ORCHESTRATOR: 'T5', CLAUDE_CODE_SESSION_ID: SOURCE_SID },
      platform: 'linux',
      claude: { cmd: 'claude', prefix: [] },
      now: () => new Date(clock.now),
      newId: () => `aaaaaaaa-0000-4000-8000-${String(nextSession++).padStart(12, '0')}`,
      launch: async (_cmd, args, opts) => {
        const ending = endings[io.launches.length] ?? 'delivered';
        io.launches.push({ args, opts, at: clock.now });
        if (ending === 'does not start') return { error: 'claude non lanciabile (ENOENT)' };
        const pid = nextPid++;
        alive.add(pid);
        io.live.add(pid);
        io.maxLive = Math.max(io.maxLive, io.live.size);
        pending.push({ pid, root: opts.cwd, request: args.at(-1)!.split(' ').at(-1)!, ending, left: 3, opts });
        return { pid };
      },
      procStartOf: () => 'p',
      running: (pid) => alive.has(pid),
      processes: () => [],
      ...over.headless,
    },
    sleep: async (ms) => {
      clock.now += ms;
      for (const s of pending) {
        if (s.left <= 0 || s.ending === 'hangs' || --s.left > 0) continue;
        if (s.ending === 'delivered' || s.ending === 'denied after delivery') {
          writeDelivery(s.root, s.request, { channel: 'reply', at: new Date(clock.now).toISOString() });
        }
        const denied = { permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'git push' } }] };
        writeFileSync(
          s.opts.outFile,
          RESULT(s.ending === 'error' ? { is_error: true, subtype: 'error_during_execution' } : s.ending.startsWith('denied') ? denied : {}),
        );
        alive.delete(s.pid);
        io.live.delete(s.pid);
      }
    },
    startQueue: async (root, ancestor) => {
      io.queues.push(`${root} ${ancestor}`);
      return over.queueProblem ?? null;
    },
    kill: (pid) => {
      io.killed.push(pid);
      alive.delete(pid);
      io.live.delete(pid);
    },
    notify: (title, body) => void io.notices.push(`${title} | ${body}`),
  };
  return io;
}
