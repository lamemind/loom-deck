import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';

import { fakeIo, input, project, REPORT, SOURCE_SID, START, type Ending } from './escalation-kit.js';
import { parseEscalateArgs, runEscalationClient } from '../src/escalation-client.js';
import {
  acquireLock,
  escalationDir,
  listRequests,
  lockHolder,
  lockPath,
  newRequestId,
  pruneRequests,
  readRequest,
  releaseLock,
  REQUEST_KEEP_MS,
  writeRequest,
} from '../src/escalation-state.js';
import { requestEscalation, runQueue, TURN_MAX_MS } from '../src/escalation.js';
import { readState } from '../src/headless-state.js';
import { loadSessionIndex } from '../src/task-index.js';

async function queued(io: ReturnType<typeof fakeIo>, root: string, source: string, over = {}) {
  const reply = await requestEscalation(input(root, source, over), io);
  assert.ok(reply.ok, JSON.stringify(reply));
  io.clock.now += 1;
  return reply.request;
}

test('request: in coda nel repo dell’antenato, e il processo della coda parte', async () => {
  const root = project('pa');
  const source = project('pb');
  const io = fakeIo();
  const request = await queued(io, root, source);
  assert.deepEqual(io.queues, [`${root} T1`]);
  assert.equal(io.launches.length, 0, 'chi chiede non lancia la session');
  assert.deepEqual(readRequest(root, request.id), {
    id: request.id,
    createdAt: new Date(START).toISOString(),
    ancestor: 'T1',
    directives: ['2026-12-01-1000-su-t1'],
    source: { task: 'T9', root: source, sessionId: SOURCE_SID, skill: 'run-task', project: 'pb' },
    report: REPORT,
    phase: 'queued',
  });
  assert.equal(existsSync(escalationDir(source)), false, 'niente nel repo della task');
});

test('request: dove la session non si può lanciare è un rifiuto, senza richiesta né processo', async () => {
  const source = project('pb');
  const cases: Array<[string, Parameters<typeof input>[2], RegExp]> = [
    [source + '-non-esiste', {}, /nessun progetto loom-works/],
    [project('pa'), { ancestor: 'T77' }, /T77 non è nella lista task di pa/],
    [project('pa', { permissionMode: 'manual' }), {}, /permissionMode manual/],
    [project('pa', { permissionMode: undefined }), {}, /permissionMode manual/],
    [project('pa', { permissionMode: 'acceptEdits' }), {}, /permissionMode acceptEdits/],
    [project('pa'), { report: ' \n' }, /nessuna segnalazione/],
    [project('pa'), { source: { task: 'T9', root: source, sessionId: '0a1b2c3d', skill: 'run-task' } }, /sessionId della task non valido/],
    [project('pa'), { source: { task: 'T9', root: '/non/esiste', sessionId: SOURCE_SID, skill: 'run-task' } }, /nessun progetto loom-works/],
  ];
  for (const [root, over, reason] of cases) {
    const io = fakeIo();
    const reply = await requestEscalation(input(root, source, over), io);
    assert.equal(reply.ok, false, String(reason));
    if (!reply.ok) assert.match(reply.reason, reason);
    assert.deepEqual(io.queues, []);
    assert.equal(existsSync(escalationDir(root)), false);
  }
});

test('request: se il processo della coda non parte è un rifiuto, e la richiesta non resta in attesa', async () => {
  const root = project('pa');
  const io = fakeIo([], { queueProblem: 'node non lanciabile' });
  const reply = await requestEscalation(input(root, project('pb')), io);
  assert.deepEqual(reply, { ok: false, reason: 'node non lanciabile' });
  assert.deepEqual(listRequests(root).map((r) => r.phase), ['failed']);
});

test('request: con la coda già tenuta da un processo vivo non ne parte un secondo', async () => {
  const root = project('pa');
  const io = fakeIo();
  assert.ok(acquireLock(root, 'T1', io.self, io.headless.running));
  await queued(io, root, project('pb'));
  assert.deepEqual(io.queues, []);
});

test('coda: la session nuova dell’antenato nasce nel suo repo, con opus, la sua task e la richiesta', async () => {
  const root = project('pa');
  const io = fakeIo();
  const request = await queued(io, root, project('pb'));
  await runQueue(root, 'T1', io);
  assert.equal(io.launches.length, 1);
  const { args, opts } = io.launches[0]!;
  assert.equal(opts.cwd, root);
  assert.equal(opts.env.LOOM_TASK, 'T1');
  assert.equal(opts.env.LOOM_ORCHESTRATOR, undefined, 'la session non eredita l’orchestrator di chi chiede');
  assert.equal(args[args.indexOf('--model') + 1], 'opus');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'auto');
  assert.equal(args[args.indexOf('--name') + 1], '🧪 pa · T1 segnalazioni pb T9');
  assert.deepEqual(args.slice(-2), ['--', `/loom-works:decide-signals T1 ${request.id}`]);
  const done = readRequest(root, request.id)!;
  assert.equal(done.phase, 'closed');
  assert.equal(loadSessionIndex(root).bindings.get(done.sessionId!), 'T1');
  assert.equal(readState(root, done.sessionId!)!.kind, 'escalation');
  assert.deepEqual(io.notices, []);
  assert.equal(lockHolder(root, 'T1', io.headless.running), null, 'la coda vuota lascia il lock');
});

test('coda: una richiesta alla volta, nell’ordine di arrivo, una session nuova per richiesta', async () => {
  const root = project('pa');
  const io = fakeIo();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await queued(io, root, project('pb'))).id);
  await runQueue(root, 'T1', io);
  assert.deepEqual(io.launches.map((l) => l.args.at(-1)!.split(' ').at(-1)), ids);
  assert.equal(io.maxLive, 1);
  assert.equal(new Set(listRequests(root).map((r) => r.sessionId)).size, 3);
});

test('coda: le richieste di un altro antenato non la riguardano', async () => {
  const root = project('pa');
  const io = fakeIo();
  await queued(io, root, project('pb'));
  await queued(io, root, project('pb'), { ancestor: 'T2' });
  await runQueue(root, 'T2', io);
  assert.deepEqual(io.launches.map((l) => l.opts.env.LOOM_TASK), ['T2']);
  assert.deepEqual(listRequests(root).map((r) => r.phase), ['queued', 'closed']);
});

test('coda: una session fallita libera il posto e le segnalazioni tornano all’umano col motivo, senza un secondo tentativo', async () => {
  const cases: Array<[Ending, RegExp]> = [
    ['does not start', /non è partita: claude non lanciabile/],
    ['error', /finita in errore: error_during_execution/],
    ['denied', /negato un permesso: Bash git push/],
    ['silent', /senza consegnare la risposta/],
    ['hangs', /non ha finito in 30 minuti/],
  ];
  for (const [ending, reason] of cases) {
    const root = project('pa');
    const io = fakeIo([ending, 'delivered']);
    const first = await queued(io, root, project('pb'));
    const second = await queued(io, root, project('pb'));
    await runQueue(root, 'T1', io);
    const failed = readRequest(root, first.id)!;
    assert.equal(failed.phase, 'failed', ending);
    assert.match(failed.reason!, reason);
    assert.equal(readRequest(root, second.id)!.phase, 'closed', `dopo ${ending} la coda prosegue`);
    assert.equal(io.launches.length, 2);
    assert.equal(io.notices.length, 1);
    assert.match(io.notices[0]!, /^Segnalazioni di pb·T9: aspettano te/);
    assert.match(io.notices[0]!, reason);
    assert.equal(io.killed.length, ending === 'hangs' ? 1 : 0);
  }
});

test('coda: un permesso negato dopo la consegna resta un fallimento, e l’avviso dice che la risposta è partita', async () => {
  const root = project('pa');
  const io = fakeIo(['denied after delivery']);
  const request = await queued(io, root, project('pb'));
  await runQueue(root, 'T1', io);
  assert.equal(readRequest(root, request.id)!.phase, 'failed');
  assert.match(io.notices[0]!, /controlla la risposta .*già stata consegnata/);
});

test('coda: il tempo massimo di una session conta dal lancio', async () => {
  const root = project('pa');
  const io = fakeIo(['hangs']);
  await queued(io, root, project('pb'));
  await runQueue(root, 'T1', io);
  const elapsed = io.clock.now - io.launches[0]!.at;
  assert.ok(elapsed >= TURN_MAX_MS && elapsed < TURN_MAX_MS + 10_000, String(elapsed));
});

test('coda: un processo interrotto lascia una session aperta, e il successivo la aspetta senza lanciarne un’altra', async () => {
  const root = project('pa');
  const io = fakeIo();
  const request = await queued(io, root, project('pb'));
  const crash = { ...io, sleep: async () => { throw new Error('processo ucciso'); } };
  await assert.rejects(runQueue(root, 'T1', crash));
  assert.equal(readRequest(root, request.id)!.phase, 'running');
  await queued(io, root, project('pb'));
  await runQueue(root, 'T1', io);
  assert.equal(io.launches.length, 2);
  assert.equal(io.maxLive, 1);
  assert.deepEqual(listRequests(root).map((r) => r.phase), ['closed', 'closed']);
});

test('coda: una richiesta arrivata mentre il processo lascia il lock viene servita', async () => {
  const root = project('pa');
  const source = project('pb');
  const io = fakeIo();
  await queued(io, root, source);
  let late = false;
  const sleep = io.sleep;
  io.sleep = async (ms) => {
    await sleep(ms);
    if (!late && io.live.size === 0) {
      late = true;
      await queued(io, root, source);
    }
  };
  await runQueue(root, 'T1', io);
  assert.deepEqual(listRequests(root).map((r) => r.phase), ['closed', 'closed']);
});

test('lock: di un processo vivo si rispetta, di uno morto si prende, e lo lascia solo chi lo tiene', () => {
  const root = project('pa');
  const alive = new Set([1, 2]);
  const running = (pid: number) => alive.has(pid);
  const first = { pid: 1, procStart: 'a' };
  const second = { pid: 2, procStart: 'b' };
  assert.ok(acquireLock(root, 'T1', first, running));
  assert.equal(acquireLock(root, 'T1', second, running), false);
  releaseLock(root, 'T1', second);
  assert.deepEqual(lockHolder(root, 'T1', running), first);
  alive.delete(1);
  assert.equal(lockHolder(root, 'T1', running), null);
  assert.ok(acquireLock(root, 'T1', second, running));
  assert.deepEqual(lockHolder(root, 'T1', running), second);
  releaseLock(root, 'T1', second);
  writeFileSync(lockPath(root, 'T1'), 'illeggibile');
  assert.ok(acquireLock(root, 'T1', second, running));
  releaseLock(root, 'T1', second);
  assert.deepEqual(readdirSync(escalationDir(root)), [], 'nessun file temporaneo');
});

test('richieste: quelle finite da più di sette giorni spariscono, quelle aperte restano', () => {
  const root = project('pa');
  const now = new Date(START);
  const old = new Date(START - REQUEST_KEEP_MS - 1).toISOString();
  const base = { ...input(root, root), source: { ...input(root, root).source, project: 'pa' }, createdAt: old };
  const ids = ['closed', 'failed', 'queued', 'running'].map((phase, i) => {
    const id = newRequestId(new Date(START - 1000 + i));
    writeRequest(root, { ...base, id, phase: phase as 'closed', ...(i < 2 ? { endedAt: old } : {}) });
    return id;
  });
  pruneRequests(root, now);
  assert.deepEqual(listRequests(root).map((r) => r.id), ids.slice(2));
});

function client(io: ReturnType<typeof fakeIo>, cwd: string, argv: string[], stdin = '') {
  const out = { code: -1, stdout: '', stderr: '' };
  return runEscalationClient(argv, {
    cwd,
    stdout: (s) => void (out.stdout += s),
    stderr: (s) => void (out.stderr += s),
    readStdin: async () => stdin,
    escalation: io,
  }).then((code) => ({ ...out, code }));
}

const requestArgs = (root: string, source: string) => [
  'request', 'T1', '--root', root, '--from-task', 'T9', '--from-root', source,
  '--from-session', SOURCE_SID, '--skill', 'run-task', '--directive', 'd1', '--directive', 'd2',
];

test('comando: request, status e show', async () => {
  const root = project('pa');
  const source = project('pb');
  const io = fakeIo();
  const asked = await client(io, source, requestArgs(root, source), REPORT);
  assert.equal(asked.code, 0, asked.stderr);
  const id = /^richiesta: (\S+)$/m.exec(asked.stdout)![1]!;
  assert.deepEqual(readRequest(root, id)!.directives, ['d1', 'd2']);

  const waiting = await client(io, root, ['status', id]);
  assert.equal(waiting.code, 3);
  assert.match(waiting.stdout, /stato: +in coda/);
  assert.deepEqual(io.queues, [`${root} T1`, `${root} T1`], 'status riavvia il processo della coda se nessuno la tiene');

  const shown = await client(io, root, ['show', id]);
  assert.equal(shown.code, 0);
  for (const part of [`T9 in ${source}`, SOURCE_SID, 'd1 d2', 'S1** — il `deck` non chiude']) assert.ok(shown.stdout.includes(part), part);

  await runQueue(root, 'T1', io);
  const done = await client(io, source, ['status', id, '--root', root, '--wait', '5']);
  assert.equal(done.code, 0);
  assert.match(done.stdout, /chiusa · risposta consegnata/);
});

test('comando: status su una richiesta fallita esce 1 col motivo', async () => {
  const root = project('pa');
  const io = fakeIo(['error']);
  const request = await queued(io, root, project('pb'));
  await runQueue(root, 'T1', io);
  const r = await client(io, root, ['status', request.id]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /motivo: .*finita in errore/);
});

test('comando: un rifiuto esce 1, un errore d’uso e una richiesta ignota 2', async () => {
  const source = project('pb');
  const refused = await client(fakeIo(), source, requestArgs(project('pa', { permissionMode: 'manual' }), source), REPORT);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /richiesta rifiutata: permissionMode manual/);
  const unknown = await client(fakeIo(), source, ['status', newRequestId(new Date(START))]);
  assert.equal(unknown.code, 2);
  for (const argv of [['boh'], ['status'], ['status', 'x'], ['request', 'T1'], ['status', newRequestId(new Date(START)), '--wait', 'x'], ['show', 'x', '--json']]) {
    assert.ok('usage' in parseEscalateArgs(argv), argv.join(' '));
  }
  assert.ok('help' in parseEscalateArgs(['--help']));
});
