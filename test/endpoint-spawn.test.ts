import { highSetting } from './activity-fixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { awaitAnnounce, handleSpawnRequest, planSpawnRequest, spawnPlanned, type SpawnRequestDeps } from '../src/endpoint-spawn.js';
import { HEADLESS_USAGE } from '../src/headless-client.js';
import { CLIENT_USAGE } from '../src/spawn-client.js';
import { PROMPT_KINDS } from '../src/tab-args.js';
import {
  kindRefusal,
  requestKinds,
  type RequestChannel,
  type SpawnRequest,
} from '../src/spawn-endpoint.js';
import { spawnDeck } from '../src/spawn.js';
import type { PromptKind } from '../src/spawn-catalog.js';
import { unixOnly } from './platform-gates.js';

const TASK_TEXT = `# Task: demo

- **Size**: M

## Deliverables Checklist

- [x] DLV1 · primo
- [ ] DLV2 · secondo
- [ ] DLV3 · terzo
`;

/** Un figlio finto che annuncia come `deck-run`, o esce senza annunciare. */
function fakeChild(lines: string[] | null, exitCode = 0): ChildProcess {
  const child = new EventEmitter() as ChildProcess & { stdout: PassThrough };
  child.stdout = new PassThrough();
  setImmediate(() => {
    if (lines) for (const l of lines) child.stdout.write(`${l}\n`);
    child.stdout.end();
    child.emit('close', exitCode);
  });
  return child;
}

interface Calls {
  spawned: Array<{ id: string; model: string; note: string; prompt: string }>;
  defaults: PromptKind[];
}

function deps(over: Partial<SpawnRequestDeps> = {}, calls: Calls = { spawned: [], defaults: [] }): SpawnRequestDeps {
  return {
    spawnOff: () => null,
    taskExists: (id) => id === 'T9',
    taskText: () => TASK_TEXT,
    defaults: (kind, taskId) => {
      calls.defaults.push(kind);
      return {
        modelSetting: highSetting('sonnet'),
        title: `${kind}-titolo`,
        prompt: kind === 'none' ? '' : `/loom-works:${kind} ${taskId}`,
        overridden: new Set(),
      };
    },
    spawn: (id, { model }, note, prompt) => {
      calls.spawned.push({ id, model, note, prompt });
      return {
        sessionId: 'sid-1',
        spawned: { child: fakeChild(['LOOM_DECK_TITLE 🧵 demo · T9', 'LOOM_DECK_INTAB claude …']), cmd: 'deck-run' },
      };
    },
    ...over,
  };
}

const req = (r: Partial<SpawnRequest>): SpawnRequest => ({ verb: 'spawn', task: 'T9', kind: 'preflight', ...r });

test('preflight: la terna del catalogo, e la risposta porta titolo e comando in-tab', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const r = await handleSpawnRequest(req({}), deps({}, calls));
  assert.deepEqual(r, {
    ok: true,
    sessionId: 'sid-1',
    task: 'T9',
    kind: 'preflight',
    model: 'sonnet',
    effort: 'high',
    prompt: '/loom-works:preflight T9',
    orchestrator: null,
    title: '🧵 demo · T9',
    inTab: 'claude …',
  });
  assert.deepEqual(calls.spawned, [{ id: 'T9', model: 'sonnet', note: 'preflight-titolo', prompt: '/loom-works:preflight T9' }]);
});

const EPIC_TEXT = '# Task: cappello\n\n- **Size**: Epic\n';
const ORCHESTRATOR_SID = '0a1b2c3d-1111-2222-3333-444455556666';

function orchestratorDeps(spawnedOrchestrator: unknown[], over: Partial<SpawnRequestDeps> = {}): SpawnRequestDeps {
  const base = deps();
  return {
    ...base,
    taskExists: (id) => id === 'T9' || id === 'T197' || id === 'T8',
    taskText: (id) => (id === 'T197' ? EPIC_TEXT : TASK_TEXT),
    spawn: (id, model, note, prompt, orchestrator) => {
      spawnedOrchestrator.push(orchestrator);
      return base.spawn(id, model, note, prompt, orchestrator);
    },
    ...over,
  };
}

test('orchestrator: un’epica del progetto passa allo spawn con la sessione, e torna nella risposta', async () => {
  const seen: unknown[] = [];
  const sid = '0a1b2c3d-1111-2222-3333-444455556666';
  const r = await handleSpawnRequest(req({ orchestrator: 'T197', orchestratorSession: sid }), orchestratorDeps(seen));
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.orchestrator, 'T197');
  assert.deepEqual(seen, [{ orchestrator: 'T197', session: sid }]);
  await handleSpawnRequest(req({ orchestrator: 'T197' }), orchestratorDeps(seen));
  assert.deepEqual(seen[1], { orchestrator: 'T197' });
  const plain = await handleSpawnRequest(req({}), orchestratorDeps(seen));
  assert.deepEqual(seen[2], null);
  assert.equal(plain.ok && plain.orchestrator, null);
});

test('orchestrator: una task che non è un perimetro orchestrabile, o che non c’è, è un rifiuto senza tab', async () => {
  const seen: unknown[] = [];
  const notPerimeter = await handleSpawnRequest(req({ orchestrator: 'T8' }), orchestratorDeps(seen));
  assert.deepEqual(notPerimeter, { ok: false, reason: "orchestrator T8: non è un'epica né una lista custom" });
  const missing = await handleSpawnRequest(req({ orchestrator: 'T404' }), orchestratorDeps(seen));
  assert.deepEqual(missing, { ok: false, reason: 'orchestrator T404: non è nella lista task del progetto' });
  assert.deepEqual(seen, [], 'nessuno spawn');
  // Una lista custom è un perimetro orchestrabile come un'epica, col nome di prima
  // (`Size: Mandate`) come col nuovo.
  for (const size of ['Custom', 'Mandate']) {
    const custom = planSpawnRequest(
      req({ orchestrator: 'T197' }),
      { ...orchestratorDeps(seen), taskText: (id) => (id === 'T197' ? `- **Size**: ${size}\n` : TASK_TEXT) },
      'endpoint',
    );
    assert.equal(custom.ok && custom.orchestrator?.orchestrator, 'T197', `Size: ${size}`);
  }
});

// L'orchestrator dichiarato si scarta quando la conversazione aperta è a sua
// volta un orchestrator. Il kind `orchestrator` passa dall'endpoint (passaggio di
// consegne): la regola vale con la tabella vera.
test('orchestrator: con il kind orchestrator sull’endpoint, l’orchestrator dichiarato si scarta senza rifiuto', () => {
  const d = orchestratorDeps([]);
  assert.equal(kindRefusal('orchestrator', 'endpoint'), null);
  assert.notEqual(kindRefusal('orchestrator', 'headless'), null);
  const asOrchestrator = planSpawnRequest(
    req({ task: 'T197', kind: 'orchestrator', orchestrator: 'T197', orchestratorSession: ORCHESTRATOR_SID, from: ORCHESTRATOR_SID }),
    d,
    'endpoint',
  );
  assert.equal(asOrchestrator.ok, true, JSON.stringify(asOrchestrator));
  assert.equal(asOrchestrator.ok && asOrchestrator.kind, 'orchestrator');
  assert.equal(asOrchestrator.ok && asOrchestrator.orchestrator, null, 'un orchestrator non è un membro: nessuna LOOM_ORCHESTRATOR');
  const asMember = planSpawnRequest(req({ kind: 'run', orchestrator: 'T197', orchestratorSession: ORCHESTRATOR_SID }), d, 'endpoint');
  assert.deepEqual(asMember.ok && asMember.orchestrator, { orchestrator: 'T197', session: ORCHESTRATOR_SID });
});

test('run col perimetro eseguibile: DLV in coda al prompt di run già risolto, come il modo DLV', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const r = await handleSpawnRequest(req({ kind: 'run', scope: [3, 2] }), deps({}, calls));
  assert.equal(r.ok, true);
  assert.equal(calls.spawned[0]!.prompt, '/loom-works:run T9 DLV 2,3');
});

test('modello e nota della richiesta vincono sul catalogo', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  await handleSpawnRequest(req({ model: 'haiku', note: 'a mano' }), deps({}, calls));
  assert.deepEqual(calls.spawned[0], { id: 'T9', model: 'haiku', note: 'a mano', prompt: '/loom-works:preflight T9' });
});

test('recap su un’epica: la sotto-skill dell’epica, come il detail', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  await handleSpawnRequest(req({ kind: 'recap' }), deps({ taskText: () => '- **Size**: Epic\n' }, calls));
  assert.deepEqual(calls.defaults, ['recap-epic']);
  await handleSpawnRequest(req({ kind: 'recap' }), deps({ taskText: () => null }, calls));
  assert.equal(calls.defaults[1], 'recap', 'senza task file resta il kind recap');
});

const CUSTOM_TEXT = `# Task: lista custom

- **Size**: Custom

## Membri

- T1
- T2

## Deliverables Checklist

- [ ] una checklist che non conta
`;
/** Lo stesso file col nome di prima del valore, che vale uguale. */
const MANDATE_TEXT = CUSTOM_TEXT.replace('**Size**: Custom', '**Size**: Mandate');

test('lista custom: run rifiutato prima della tab, recap del perimetro orchestrabile, il resto parte', async () => {
  for (const text of [CUSTOM_TEXT, MANDATE_TEXT]) {
    const calls: Calls = { spawned: [], defaults: [] };
    const over = { taskText: () => text };
    for (const r of [req({ kind: 'run' }), req({ kind: 'run', scope: [1] })]) {
      const out = await handleSpawnRequest(r, deps(over, calls));
      assert.equal(out.ok, false);
      assert.match((out as { reason: string }).reason, /T9 è una lista custom: il lavoro sta nei membri, niente run/);
    }
    assert.equal(calls.spawned.length, 0, 'nessuna tab per un rifiuto certo');
    const recap = await handleSpawnRequest(req({ kind: 'recap' }), deps(over, calls));
    assert.equal(recap.ok, true);
    assert.deepEqual(calls.defaults, ['recap-epic']);
    const preflight = await handleSpawnRequest(req({ kind: 'preflight' }), deps(over, calls));
    assert.equal(preflight.ok, true);
  }
});

// L'orchestrator si apre da una richiesta solo come successore di un passaggio
// di consegne: su un perimetro orchestrabile, con chi passa le consegne (`from`), che il deck
// marca `origin: orchestrator` dopo l'annuncio del successore.
const OLD_ORCHESTRATOR = '9f8e7d6c-1111-2222-3333-444455556666';

test('orchestrator: successore su un’epica e su una lista custom, la marca su chi passa le consegne', async () => {
  for (const text of ['- **Size**: Epic\n', CUSTOM_TEXT, MANDATE_TEXT]) {
    const calls: Calls = { spawned: [], defaults: [] };
    const marked: string[] = [];
    const out = await handleSpawnRequest(
      req({ kind: 'orchestrator', from: OLD_ORCHESTRATOR }),
      deps({ taskText: () => text, markHandoff: (sid) => marked.push(sid) }, calls),
    );
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.ok && out.handoff, OLD_ORCHESTRATOR);
    assert.equal(out.ok && out.orchestrator, null);
    assert.deepEqual(marked, [OLD_ORCHESTRATOR]);
    assert.deepEqual(calls.defaults, ['orchestrator']);
    assert.equal(calls.spawned.length, 1);
  }
});

test('orchestrator: senza chi passa le consegne, o su una task che non è un perimetro orchestrabile, nessuna tab', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const marked: string[] = [];
  const noFrom = await handleSpawnRequest(
    req({ kind: 'orchestrator' }),
    deps({ taskText: () => '- **Size**: Epic\n', markHandoff: (sid) => marked.push(sid) }, calls),
  );
  assert.equal(noFrom.ok, false);
  assert.match((noFrom as { reason: string }).reason, /non porta il sessionId di chi passa le consegne \(from\)/);
  const notPerimeter = await handleSpawnRequest(
    req({ kind: 'orchestrator', from: OLD_ORCHESTRATOR }),
    deps({ markHandoff: (sid) => marked.push(sid) }, calls),
  );
  assert.deepEqual(notPerimeter, { ok: false, reason: "orchestrator T9: non è un'epica né una lista custom" });
  assert.equal(calls.spawned.length, 0);
  assert.deepEqual(marked, [], 'nessuna marca senza successore');
});

test('orchestrator: la marca solo a successore annunciato, anche quando esce dalla coda', async () => {
  const plan = planSpawnRequest(req({ kind: 'orchestrator', from: OLD_ORCHESTRATOR }), deps({ taskText: () => CUSTOM_TEXT }), 'endpoint');
  assert.ok(plan.ok);
  const marked: string[] = [];
  // deck-run esce senza annunciare: la tab non c'è, l'orchestrator vecchio resta com'è.
  const failed = await spawnPlanned(req({ kind: 'orchestrator', from: OLD_ORCHESTRATOR }), plan, {
    spawn: () => ({ sessionId: 'sid-x', spawned: { child: fakeChild(null, 2), cmd: 'deck-run' } }),
    markHandoff: (sid) => marked.push(sid),
  });
  assert.equal(failed.ok, false);
  assert.equal(marked.length, 0);
  // Dalla coda: il sessionId annunciato, e la marca allo spawn vero.
  const seen: Array<string | undefined> = [];
  const queued = await spawnPlanned(
    req({ kind: 'orchestrator', from: OLD_ORCHESTRATOR }),
    plan,
    {
      spawn: (_id, _m, _n, _p, _r, sid) => {
        seen.push(sid);
        return { sessionId: sid ?? 'sid-y', spawned: { child: fakeChild(['LOOM_DECK_INTAB claude …']), cmd: 'deck-run' } };
      },
      markHandoff: (sid) => marked.push(sid),
    },
    null,
    'sid-coda',
  );
  assert.equal(queued.ok && queued.sessionId, 'sid-coda');
  assert.deepEqual(seen, ['sid-coda']);
  assert.deepEqual(marked, [OLD_ORCHESTRATOR]);
});

// L'help dei client elenca i kind che il canale accetta, e nasce
// dalla stessa regola del rifiuto: un kind fuori dall'elenco è un kind che
// `planSpawnRequest` rifiuta su quel canale, e viceversa.
test('requestKinds: l’orchestrator sull’endpoint e non sul turno headless, gli altri kind dentro', () => {
  assert.ok(requestKinds('endpoint').includes('orchestrator'), "endpoint: l’orchestrator manca dall'elenco");
  assert.ok(!requestKinds('headless').includes('orchestrator'), "headless: l'orchestrator è nell'elenco");
  for (const channel of ['endpoint', 'headless'] as const) {
    const kinds = requestKinds(channel);
    for (const k of ['recap', 'preflight', 'run', 'checkpoint'] as const) {
      assert.ok(kinds.includes(k), `${channel}: ${k} manca dall'elenco`);
    }
  }
});

test('requestKinds e il rifiuto di planSpawnRequest sono la stessa regola', () => {
  // L'orchestrator vuole un perimetro orchestrabile e chi passa le consegne: il resto della task
  // non deve decidere qui, la regola sotto misura il solo canale.
  const allow = {
    taskExists: () => true,
    taskText: (id: string) => (id === 'T1' ? '- **Size**: Epic\n' : TASK_TEXT),
    defaults: deps().defaults,
  };
  for (const channel of ['endpoint', 'headless'] as RequestChannel[]) {
    for (const kind of PROMPT_KINDS) {
      const r = kind === 'orchestrator' ? req({ task: 'T1', kind, from: OLD_ORCHESTRATOR }) : req({ kind });
      const plan = planSpawnRequest(r, allow, channel);
      const listed = requestKinds(channel).includes(kind);
      assert.equal(plan.ok, listed, `${channel}/${kind}: elenco e rifiuto divergono`);
      if (!plan.ok) assert.equal(plan.reason, kindRefusal(kind, channel));
    }
  }
});

test('l help di loom-deck-spawn promette l’orchestrator, quello di loom-deck-headless no', () => {
  const kindLine = (usage: string) => usage.split('\n').find((l) => l.trim().startsWith('<kind>'))!;
  for (const [usage, orchestrator] of [
    [CLIENT_USAGE, true],
    [HEADLESS_USAGE, false],
  ] as const) {
    const line = kindLine(usage);
    assert.ok(line, `riga <kind> assente: ${usage}`);
    if (orchestrator) assert.match(line, /\| orchestrator\b/, `l'orchestrator manca dall'help: ${line}`);
    else assert.doesNotMatch(line, /orchestrator/, `l'orchestrator è nell'help: ${line}`);
    assert.match(line, /checkpoint/, `l'elenco non è quello dei kind: ${line}`);
  }
});

test('a range skips a retired id, and the reply says it', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const taskText = () => TASK_TEXT.replace('- [ ] DLV3 · terzo\n', '- [ ] DLV4 · quarto\n\nRetired: DLV3\n');
  const out = await handleSpawnRequest(
    req({ kind: 'run', scope: [2, 3, 4], scopeFromRanges: [2, 3, 4] }),
    deps({ taskText }, calls),
  );
  assert.equal((out as { warning?: string }).warning, 'T9 non ha DLV 3: saltati');
  assert.match(calls.spawned[0]!.prompt, / DLV 2,4$/);
});

test('rifiuti prima della tab: piattaforma, task assente, perimetro eseguibile inesistente o chiuso', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const cases: Array<[SpawnRequest, Partial<SpawnRequestDeps>, RegExp]> = [
    [req({}), { spawnOff: () => 'apertura di tab n/d su Windows' }, /n\/d su Windows/],
    [req({ task: 'T404' }), {}, /T404 non è nella lista task/],
    [req({ kind: 'run', scope: [4] }), {}, /inesistenti o ritirati in T9: 4/],
    [req({ kind: 'run', scope: [2, 4], scopeFromRanges: [4] }), {}, /inesistenti o ritirati in T9: 4/],
    [req({ kind: 'run' }), { taskText: () => '## Deliverables Checklist\n- [ ] senza id\n' }, /DLV aperti senza id/],
    [req({ kind: 'run', scope: [3] }), { taskText: () => TASK_TEXT.replace('DLV3 ·', 'DLV3 · req DLV2 ·') }, /DLV3 di T9 dipende da DLV2/],
    [req({ kind: 'run', scope: [1, 2] }), {}, /già chiusi in T9: 1/],
    [req({ kind: 'run', scope: [1] }), { taskText: () => null }, /non trovato/],
    [req({}), { spawn: () => null }, /rifiutato/],
  ];
  for (const [r, over, re] of cases) {
    const out = await handleSpawnRequest(r, deps(over, calls));
    assert.equal(out.ok, false, re.source);
    assert.match((out as { reason: string }).reason, re);
  }
  assert.equal(calls.spawned.length, 0, 'nessun rifiuto passa dallo spawn');
});

test('finestra del progetto non in focus: rifiuto col motivo, nessuno spawn e quindi nessun binding', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const r = await handleSpawnRequest(
    req({}),
    deps({ windowCheck: async () => ({ refuse: 'finestra del progetto non in focus (demo): …' }) }, calls),
  );
  assert.deepEqual(r, { ok: false, reason: 'finestra del progetto non in focus (demo): …' });
  assert.equal(calls.spawned.length, 0, 'il binding lo scrive spawn, e spawn non parte');
});

// Schermo bloccato con compass abilitato: nessuna tab alla cieca.
test('schermo bloccato senza la coda: rifiuto col motivo, nessuno spawn', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const r = await handleSpawnRequest(
    req({}),
    deps({ windowCheck: async () => ({ locked: 'schermo bloccato (demo): …' }) }, calls),
  );
  assert.deepEqual(r, { ok: false, reason: 'schermo bloccato (demo): …' });
  assert.equal(calls.spawned.length, 0);
});

test('schermo bloccato con la coda: la richiesta va in coda con la causa locked, nessuno spawn', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const causes: Array<string | undefined> = [];
  const reply = { ok: false as const, reason: 'in coda: schermo bloccato (demo), …' };
  const r = await handleSpawnRequest(
    req({}),
    deps(
      {
        windowCheck: async () => ({ locked: 'schermo bloccato (demo): …' }),
        queue: {
          enqueue: async (_q, _plan, cause) => {
            causes.push(cause);
            return reply;
          },
        },
      },
      calls,
    ),
  );
  assert.equal(r, reply);
  assert.deepEqual(causes, ['locked']);
  assert.equal(calls.spawned.length, 0);
});

test('finestra del progetto non in focus con la coda: la richiesta pianificata va in coda, nessuno spawn', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const queued: Array<{ task: string; kind: string; prompt: string }> = [];
  const reply = {
    ok: false as const,
    reason: 'in coda: …',
    queued: {
      sessionId: 'sid-q',
      task: 'T9',
      kind: 'preflight' as const,
      model: 'sonnet' as const,
      prompt: '/loom-works:preflight T9',
      orchestrator: null,
      expiresAt: '2026-11-20T17:30:00.000Z',
    },
  };
  const r = await handleSpawnRequest(
    req({}),
    deps(
      {
        windowCheck: async () => ({ refuse: 'finestra del progetto non in focus (demo): …' }),
        queue: {
          enqueue: async (q, plan) => {
            queued.push({ task: q.task, kind: plan.kind, prompt: plan.prompt });
            return reply;
          },
        },
      },
      calls,
    ),
  );
  assert.deepEqual(r, reply);
  assert.deepEqual(queued, [{ task: 'T9', kind: 'preflight', prompt: '/loom-works:preflight T9' }]);
  assert.equal(calls.spawned.length, 0);
});

test('la coda non vede le richieste con la finestra giusta né quelle sbagliate', async () => {
  let enqueued = 0;
  const queue = {
    enqueue: async () => {
      enqueued++;
      return { ok: false as const, reason: 'in coda' };
    },
  };
  const ok = await handleSpawnRequest(req({}), deps({ windowCheck: async () => ({ ok: true as const }), queue }));
  assert.equal(ok.ok, true);
  const bad = await handleSpawnRequest(req({ task: 'T404' }), deps({ windowCheck: async () => ({ refuse: 'x' }), queue }));
  assert.match((bad as { reason: string }).reason, /T404 non è nella lista task/);
  assert.equal(enqueued, 0);
});

test('spawnPlanned: il sessionId della coda arriva allo spawn, e la risposta è quella di una tab', async () => {
  const seen: Array<string | undefined> = [];
  const r = await spawnPlanned(
    req({}),
    { ok: true, kind: 'preflight', modelSetting: highSetting('opus'), note: 'n', prompt: 'p', orchestrator: null },
    {
      spawn: (_id, _m, _n, _p, _r, sessionId) => {
        seen.push(sessionId);
        return {
          sessionId: sessionId ?? 'nuovo',
          spawned: { child: fakeChild(['LOOM_DECK_TITLE 🧵 demo · T9', 'LOOM_DECK_INTAB claude …']), cmd: 'deck-run' },
        };
      },
    },
    null,
    'sid-annunciato',
  );
  assert.deepEqual(seen, ['sid-annunciato']);
  assert.equal(r.ok, true);
  assert.equal((r as { sessionId: string }).sessionId, 'sid-annunciato');
  assert.equal((r as { title: string }).title, '🧵 demo · T9');
});

test('finestra non verificata: la tab si apre e la risposta porta l’avviso', async () => {
  const calls: Calls = { spawned: [], defaults: [] };
  const r = await handleSpawnRequest(
    req({}),
    deps({ windowCheck: async () => ({ warning: 'finestra non verificata (compass non raggiungibile: ENOENT): …' }) }, calls),
  );
  assert.equal(r.ok, true);
  assert.equal((r as { warning?: string }).warning, 'finestra non verificata (compass non raggiungibile: ENOENT): …');
  assert.equal(calls.spawned.length, 1);
});

test('finestra del progetto in focus, o nessun controllo: la tab si apre senza avviso', async () => {
  for (const windowCheck of [async () => ({ ok: true as const }), undefined]) {
    const calls: Calls = { spawned: [], defaults: [] };
    const r = await handleSpawnRequest(req({}), deps({ windowCheck }, calls));
    assert.equal(r.ok, true);
    assert.equal('warning' in r, false, 'nessun campo warning');
    assert.equal(calls.spawned.length, 1);
  }
});

test('una richiesta sbagliata si rifiuta col suo motivo, senza chiedere la finestra', async () => {
  let asked = 0;
  const r = await handleSpawnRequest(
    req({ task: 'T404' }),
    deps({
      windowCheck: async () => {
        asked++;
        return { refuse: 'finestra' };
      },
    }),
  );
  assert.match((r as { reason: string }).reason, /T404 non è nella lista task/);
  assert.equal(asked, 0);
});

test('deck-run che esce prima di annunciare: ok:false col codice', async () => {
  const r = await handleSpawnRequest(
    req({}),
    deps({ spawn: () => ({ sessionId: 's', spawned: { child: fakeChild(null, 2), cmd: 'x' } }) }),
  );
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /uscito con 2 prima di aprire la tab/);
});

test('spawn inerte (figlio senza stdout): ok e inert, senza aspettare', async () => {
  const inert = new EventEmitter() as ChildProcess;
  const r = await handleSpawnRequest(req({}), deps({ spawn: () => ({ sessionId: 's', spawned: { child: inert, cmd: 'x' } }) }));
  assert.deepEqual(r, {
    ok: true,
    sessionId: 's',
    task: 'T9',
    kind: 'preflight',
    model: 'sonnet',
    effort: 'high',
    prompt: '/loom-works:preflight T9',
    orchestrator: null,
    title: null,
    inTab: null,
    inert: true,
  });
});

test('annuncio spezzato su più chunk e figlio muto: riga intera, o timeout', async () => {
  const child = new EventEmitter() as ChildProcess & { stdout: PassThrough };
  child.stdout = new PassThrough();
  const p = awaitAnnounce(child, 5_000);
  child.stdout.write('LOOM_DECK_TIT');
  child.stdout.write('LE t\nrumore\nLOOM_DECK_IN');
  child.stdout.write('TAB cmd\n');
  assert.deepEqual(await p, { title: 't', inTab: 'cmd' });

  const mute = new EventEmitter() as ChildProcess & { stdout: PassThrough };
  mute.stdout = new PassThrough();
  assert.deepEqual(await awaitAnnounce(mute, 30), { error: 'nessun annuncio da deck-run entro 30 ms' });
});

test(
  'percorso intero con deck-run vero e un ptyxis finto: titolo e comando annunciati tornano nella risposta',
  { skip: unixOnly('deck-run è lo shim bash, ptyxis finto in testa al PATH') },
  async () => {
    const shim = mkdtempSync(join(tmpdir(), 'loom-ep-shim-'));
    writeFileSync(join(shim, 'ptyxis'), '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(join(shim, 'ptyxis'), 0o755);
    const cwd = mkdtempSync(join(tmpdir(), 'loom-ep-wd-'));
    const saved = { ...process.env };
    process.env.PATH = `${shim}:${process.env.PATH ?? ''}`;
    process.env.LOOM_DECK_STATE_PROFILE = '';
    process.env.LOOM_DECK_LIVE_SESSIONS_ROOT = mkdtempSync(join(tmpdir(), 'loom-ep-reg-'));
    try {
      const r = await handleSpawnRequest(
        req({ kind: 'run', scope: [2] }),
        deps({
          spawn: (id, model, note, prompt) => ({
            sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
            spawned: spawnDeck(id, cwd, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', model, note, prompt),
          }),
        }),
      );
      assert.equal(r.ok, true, JSON.stringify(r));
      if (!r.ok) return;
      assert.equal(r.title, 'cc T9 run-titolo');
      assert.match(r.inTab!, /^LOOM_TASK=T9 claude --name 'cc T9 run-titolo' .*--model sonnet --effort high .*--session-id aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee '\/loom-works:run T9 DLV 2'$/);
    } finally {
      process.env = saved;
    }
  },
);
