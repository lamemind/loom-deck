import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fakeIo, input, project, REPORT, SOURCE_SID, START } from './escalation-kit.js';
import { DAILY_LIMIT, localDay, reserveSlot } from '../src/escalation-ledger.js';
import { listRequests, readRequest } from '../src/escalation-state.js';
import { QUEUED_MAX_MS, requestEscalation, runQueue } from '../src/escalation.js';
import { unixOnly } from './platform-gates.js';

test('limite: dieci session al giorno in tutta la macchina, oltre le segnalazioni restano all’umano', async () => {
  const ledger = mkdtempSync(join(tmpdir(), 'loom-esc-ledger-'));
  const source = project('pb');
  const roots = [project('pa'), project('pc')];
  const io = fakeIo([], { ledger });
  for (let i = 0; i < DAILY_LIMIT; i++) {
    const reply = await requestEscalation(input(roots[i % 2]!, source, { ancestor: i % 3 ? 'T1' : 'T2' }), io);
    assert.ok(reply.ok, `richiesta ${i + 1}: ${JSON.stringify(reply)}`);
    io.clock.now += 1;
  }
  const over = await requestEscalation(input(roots[0]!, source), io);
  assert.deepEqual(over, { ok: false, reason: 'limite di 10 session al giorno raggiunto' });
  assert.equal(roots.flatMap((r) => listRequests(r)).length, DAILY_LIMIT, 'la richiesta oltre il limite non entra in coda');
  io.clock.now += 24 * 60 * 60 * 1000;
  assert.ok((await requestEscalation(input(roots[0]!, source), io)).ok, 'il giorno dopo il conto riparte');
});

test('limite: una richiesta rifiutata per un altro motivo non consuma un posto', async () => {
  const ledger = mkdtempSync(join(tmpdir(), 'loom-esc-ledger-'));
  const io = fakeIo([], { ledger });
  const manual = project('pa', { permissionMode: 'manual' });
  for (let i = 0; i < DAILY_LIMIT + 2; i++) await requestEscalation(input(manual, project('pb')), io);
  assert.deepEqual(readdirSync(ledger), []);
});

test('limite: il conto che non si scrive è un rifiuto', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-esc-ledger-'));
  writeFileSync(join(dir, 'file'), '');
  assert.match(reserveSlot(join(dir, 'file'), 'a', new Date(START))!, /non si scrive/);
});

test('limite: il giorno è quello locale, e i giorni vecchi spariscono', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-esc-ledger-'));
  const noon = new Date(2026, 11, 7, 12);
  assert.equal(localDay(new Date(2026, 11, 7, 0, 1)), '2026-12-07');
  assert.equal(localDay(new Date(2026, 11, 7, 23, 59)), '2026-12-07');
  for (let d = 1; d <= 9; d++) writeFileSync(join(dir, `2026-11-0${d}.log`), '');
  assert.equal(reserveSlot(dir, 'a', noon), null);
  assert.deepEqual(readdirSync(dir).sort(), [...[3, 4, 5, 6, 7, 8, 9].map((d) => `2026-11-0${d}.log`), '2026-12-07.log']);
});

test('coda: una richiesta rimasta in coda più di un giorno torna all’umano senza una session', async () => {
  const root = project('pa');
  const io = fakeIo();
  const reply = await requestEscalation(input(root, project('pb')), io);
  assert.ok(reply.ok);
  io.clock.now += QUEUED_MAX_MS + 1;
  await runQueue(root, 'T1', io);
  assert.equal(io.launches.length, 0);
  assert.equal(readRequest(root, reply.request.id)!.phase, 'failed');
  assert.match(io.notices[0]!, /più di un giorno/);
});

// Processi veri: i comandi del build, un processo della coda staccato e un
// `claude` finto che scrive quando comincia e quando finisce.
const COMMAND = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'loom-deck-escalate.js');

test('processi veri: richieste contemporanee per lo stesso antenato, una session viva alla volta', { skip: unixOnly('il claude finto è uno script sh') }, async () => {
  const root = project('pa');
  const source = project('pb');
  const work = mkdtempSync(join(tmpdir(), 'loom-esc-proc-'));
  const log = join(work, 'log');
  writeFileSync(log, '');
  writeFileSync(
    join(work, 'claude'),
    `#!/bin/sh
for last; do :; done
id="\${last##* }"
echo "start $LOOM_TASK $id" >> "${log}"
sleep 0.6
"${process.execPath}" "${COMMAND}" delivered "$id" --root "$PWD" || echo "delivered fallito" >> "${log}"
echo "end $LOOM_TASK $id" >> "${log}"
echo '{"type":"result","subtype":"success","is_error":false,"result":"fatto"}'
`,
    { mode: 0o755 },
  );
  const env = {
    ...process.env,
    LOOM_DECK_CLAUDE_CMD: join(work, 'claude'),
    LOOM_DECK_NOTIFY_CMD: 'true',
    LOOM_DECK_LIVE_SESSIONS_ROOT: work,
    LOOM_ESCALATION_LEDGER: join(work, 'ledger'),
  };
  const run = (args: string[], stdin = '') =>
    new Promise<{ code: number; out: string }>((resolve) => {
      const child = execFile(process.execPath, [COMMAND, ...args], { env, cwd: source, windowsHide: true }, (e, out, err) =>
        resolve({ code: e ? Number(e.code ?? -1) : 0, out: out + err }),
      );
      child.stdin!.end(stdin);
    });
  const request = (ancestor: string) =>
    run(['request', ancestor, '--root', root, '--from-task', 'T9', '--from-root', source, '--from-session', SOURCE_SID, '--skill', 'run-task', '--directive', 'd1'], REPORT);

  const asked = await Promise.all([request('T1'), request('T1'), request('T1'), request('T2')]);
  for (const a of asked) assert.equal(a.code, 0, a.out);
  const ids = asked.map((a) => /^richiesta: (\S+)$/m.exec(a.out)![1]!);
  const done = await Promise.all(ids.map((id) => run(['status', id, '--root', root, '--wait', '60'])));
  for (const d of done) assert.equal(d.code, 0, d.out);

  const lines = readFileSync(log, 'utf8').trim().split('\n');
  const ofT1 = lines.filter((l) => l.includes(' T1 '));
  assert.equal(ofT1.length, 6, lines.join('\n'));
  for (let i = 0; i < 6; i += 2) {
    assert.equal(ofT1[i]!.replace('start', ''), ofT1[i + 1]!.replace('end', ''), `una session di T1 sopra un'altra:\n${lines.join('\n')}`);
  }
  assert.equal(lines.filter((l) => l.includes(' T2 ')).length, 2, 'l’altro antenato ha la sua coda');
});
