import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { fakeIo, input, project, SOURCE_SID, START } from './escalation-kit.js';
import { deliver, markDelivered } from '../src/escalation-delivery.js';
import { runEscalationClient } from '../src/escalation-client.js';
import { readDelivery, readRequest, writeRequest, type EscalationRequest } from '../src/escalation-state.js';
import { requestEscalation } from '../src/escalation.js';
import { outPath, readState, writeState, type HeadlessState } from '../src/headless-state.js';
import type { SessionProcess } from '../src/live-sessions.js';
import { projectDirName } from '../src/sessions.js';
import { appendTaskBinding } from '../src/task-index.js';

const TAB: SessionProcess = { pid: 9, entrypoint: 'cli', kind: 'interactive', state: 'idle', name: '🧪 pb · T9 run' };
const TURN: SessionProcess = { ...TAB, pid: 8, entrypoint: 'sdk-cli', state: 'busy' };
const MESSAGE = 'Risposte alle segnalazioni di T9 — decise dalla session di pa·T1 su delega permanente dell’utente, direttiva d1.\nparole\n\nS1 → subito: chiudi la tab\n';

/** Una richiesta in corso: la session dell'antenato sta decidendo. */
async function running(processes: () => SessionProcess[] = () => [], source = project('pb')) {
  const root = project('pa');
  const io = fakeIo([], { headless: { processes } });
  const reply = await requestEscalation(input(root, source), io);
  assert.ok(reply.ok);
  const request: EscalationRequest = { ...reply.request, phase: 'running', sessionId: 'x', launchedAt: reply.request.createdAt };
  writeRequest(root, request);
  const transcript = join(homedir(), '.claude', 'projects', projectDirName(source), `${SOURCE_SID}.jsonl`);
  mkdirSync(dirname(transcript), { recursive: true });
  writeFileSync(transcript, '');
  appendTaskBinding(source, SOURCE_SID, 'T9');
  return { root, source, io, request };
}

function turn(source: string, over: Partial<HeadlessState> = {}): void {
  writeState(source, {
    sessionId: SOURCE_SID, task: 'T9', kind: 'run', model: 'opus', title: 't', permissionMode: 'auto', turn: 1,
    startedAt: new Date(START).toISOString(), pid: 77, procStart: 'p', prompt: 'x', ...over,
  });
}

test('consegna: una session ferma riceve un turno headless nel suo repo, con la sua task', async () => {
  const { root, source, io, request } = await running();
  assert.deepEqual(await deliver(root, request, MESSAGE, 0, io), { result: 'delivered' });
  const { args, opts } = io.launches[0]!;
  assert.equal(opts.cwd, source);
  assert.equal(opts.env.LOOM_TASK, 'T9');
  assert.equal(args[args.indexOf('--resume') + 1], SOURCE_SID);
  assert.equal(args.at(-1), MESSAGE);
  assert.equal(readDelivery(root, request.id)!.channel, 'reply');
});

test('consegna: l’orchestrator dell’ultimo turno resta dichiarato nel turno nuovo', async () => {
  const { root, source, io, request } = await running();
  writeFileSync(join(source, 'docs', 'tasks', 'T2-demo.md'), '# Task: T2\n\n- **Size**: Epic\n');
  turn(source, { orchestrator: 'T2' });
  writeFileSync(outPath(source, SOURCE_SID), JSON.stringify({ type: 'result', is_error: false, result: 'x' }));
  assert.deepEqual(await deliver(root, request, MESSAGE, 0, io), { result: 'delivered' });
  assert.equal(io.launches[0]!.opts.env.LOOM_ORCHESTRATOR, 'T2');
});

test('consegna: l’orchestrator di un altro repo resta dichiarato con la sua root', async () => {
  const { root, source, io, request } = await running();
  const other = project('pc');
  writeFileSync(join(other, 'docs', 'tasks', 'T2-demo.md'), '# Task: T2\n\n- **Size**: Epic\n');
  turn(source, { orchestrator: 'pc·T2', orchestratorRoot: other });
  writeFileSync(outPath(source, SOURCE_SID), JSON.stringify({ type: 'result', is_error: false, result: 'x' }));
  assert.deepEqual(await deliver(root, request, MESSAGE, 0, io), { result: 'delivered' });
  assert.equal(io.launches[0]!.opts.env.LOOM_ORCHESTRATOR, 'pc·T2');
  assert.equal(readState(source, SOURCE_SID)!.orchestratorRoot, other);
});

test('consegna: una session in una tab non riceve un turno headless, e il comando dice a chi scrivere', async () => {
  const { root, io, request } = await running(() => [TAB]);
  assert.deepEqual(await deliver(root, request, MESSAGE, 0, io), { result: 'message', name: TAB.name });
  assert.equal(io.launches.length, 0);
  assert.equal(readDelivery(root, request.id), null, 'la consegna la registra chi manda il messaggio');
  assert.equal(markDelivered(root, request, io), null);
  assert.equal(readDelivery(root, request.id)!.channel, 'message');
  assert.match(markDelivered(root, request, io)!, /già stata consegnata/);
});

test('consegna: aspetta la fine del turno che ha stampato il report', async () => {
  let polls = 0;
  const { root, io, request } = await running(() => (polls++ < 3 ? [TURN] : []));
  assert.deepEqual(await deliver(root, request, MESSAGE, 60_000, io), { result: 'delivered' });
  assert.equal(io.launches.length, 1);
});

test('consegna: un turno che non finisce entro l’attesa resta da consegnare', async () => {
  const { root, io, request } = await running(() => [TURN]);
  assert.deepEqual(await deliver(root, request, MESSAGE, 10_000, io), { result: 'busy' });
  assert.equal(readDelivery(root, request.id), null);
});

test('consegna: un turno appena lanciato, non ancora nel registro, è al lavoro', async () => {
  const { root, source, io, request } = await running();
  turn(source, { pid: null, startedAt: new Date(io.clock.now).toISOString() });
  assert.deepEqual(await deliver(root, request, MESSAGE, 0, io), { result: 'busy' });
});

test('consegna: i rifiuti', async () => {
  const cases: Array<[string, RegExp]> = [
    [' \n', /messaggio vuoto/],
    [`${MESSAGE}S2 → task: lancia /loom-works:create-task`, /slash command/],
  ];
  for (const [message, reason] of cases) {
    const { root, io, request } = await running();
    const reply = await deliver(root, request, message, 0, io);
    assert.ok(reply.result === 'refused' && reason.test(reply.reason), JSON.stringify(reply));
    assert.equal(io.launches.length, 0);
  }
  for (const phase of ['queued', 'closed', 'failed'] as const) {
    const { root, io, request } = await running();
    const reply = await deliver(root, { ...request, phase }, MESSAGE, 0, io);
    assert.ok(reply.result === 'refused' && /non è in corso/.test(reply.reason), phase);
    assert.match(markDelivered(root, { ...request, phase }, io)!, /non è in corso/);
  }
  const { root, io, request } = await running(() => [], project('pb', { permissionMode: 'manual' }));
  const manual = await deliver(root, request, MESSAGE, 0, io);
  assert.ok(manual.result === 'refused' && /permissionMode manual/.test(manual.reason), 'nessuno approverebbe i permessi del turno');
  const unnamed = await running(() => [{ ...TAB, name: '' }]);
  const noName = await deliver(unnamed.root, unnamed.request, MESSAGE, 0, unnamed.io);
  assert.ok(noName.result === 'refused' && /senza nome/.test(noName.reason));
});

test('comando: deliver e delivered, con le loro uscite', async () => {
  const run = async (processes: () => SessionProcess[], argv: (id: string) => string[]) => {
    const { root, io, request } = await running(processes);
    const out = { stdout: '', stderr: '' };
    const code = await runEscalationClient(argv(request.id), {
      cwd: root,
      stdout: (s) => void (out.stdout += s),
      stderr: (s) => void (out.stderr += s),
      readStdin: async () => MESSAGE,
      escalation: io,
    });
    return { ...out, code, request: readRequest(root, request.id)!, delivery: readDelivery(root, request.id) };
  };
  assert.equal((await run(() => [], (id) => ['deliver', id])).code, 0);
  const tab = await run(() => [TAB], (id) => ['deliver', id, '--wait', '5']);
  assert.equal(tab.code, 4);
  assert.match(tab.stdout, /^nome: 🧪 pb · T9 run$/m);
  assert.equal((await run(() => [TURN], (id) => ['deliver', id])).code, 3);
  const marked = await run(() => [TAB], (id) => ['delivered', id]);
  assert.equal(marked.code, 0);
  assert.equal(marked.delivery!.channel, 'message');
});
