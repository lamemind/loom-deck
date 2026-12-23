import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkScope,
  DLV_REASON,
  dlvGate,
  dlvLaunchable,
  parseDeliverables,
  preflightState,
  retiredIds,
  taskSize,
  type Deliverable,
} from '../src/deliverables.js';
import { parseRunPlan } from '../src/run-plan.js';
import { parseScope } from '../src/spawn-endpoint.js';
import { sanitize } from '../src/width.js';
import { plannedTask } from './run-plan-fixture.js';
import { unixOnly } from './platform-gates.js';

const HERE = dirname(fileURLToPath(import.meta.url));
/** Il cappello che contiene il deck come submodule: task file veri e sorgente
 *  del plugin, cioè le due metà del confronto. */
const PROJECT = dirname(dirname(HERE));
/** La sede dei task file del cappello, qualunque sia: lo script li cerca altrove,
 *  nella copia di `parityProject`. */
const TASKS_DIR = ['tasks', 'docs/tasks', 'runtime/tasks']
  .map((dir) => join(PROJECT, dir))
  .find((dir) => existsSync(dir));
const SCRIPT = join(PROJECT, 'loom-works-plugin', 'scripts', 'task', 'task-deliverables.sh');

const summary = (dlvs: readonly Deliverable[]) => dlvs.map((d) => `${d.n ?? '-'}:${d.done ? 'x' : ' '}`);

const TASK = `# Task: esempio

- **ID**: T1
- **Size**: M

## Acceptance Criteria

- [ ] DLV9 · un criterio, non un deliverable

## Deliverables Checklist
*Una nota in corsivo, che non è una voce.*

- [x] DLV1 · primo, fatto
  - [ ] DLV8 · sotto-voce indentata: prosa del primo, non una voce
- [X] DLV2 · req DLV1 · secondo, fatto con la X maiuscola
   continuazione indentata
- [ ] DLV7 · req DLV1, DLV2 · inserito a metà
- [ ] DLV3 · req DLV1 · [ARCHITECTURE] terzo
-  [ ] DLV10 · due spazi dopo il trattino: non è una checkbox a colonna zero
* [ ] DLV11 · asterisco: non è la grammatica del template
### un sotto-heading non chiude la sezione
- [ ] DLV4 · req DLV3 · quarto

Retired: DLV5, DLV6

## Decisions

- [ ] DLV12 · fuori sezione di nuovo
`;

test('the number of a deliverable is the one of its id, in the order of the file', () => {
  const dlvs = parseDeliverables(TASK);
  assert.deepEqual(summary(dlvs), ['1:x', '2:x', '7: ', '3: ', '4: ']);
  assert.deepEqual(dlvs.map((d) => d.requires), [[], [1], [1, 2], [1], [3]]);
  assert.equal(dlvs[3]!.text, 'req DLV1 · [ARCHITECTURE] terzo');
  assert.deepEqual(retiredIds(TASK), [5, 6]);
});

test('an item without an id has no number', () => {
  const dlvs = parseDeliverables('## Deliverables Checklist (fase 2)\n- [x]   vecchio\n- [ ] DLV2: due punti\n- [ ] DLV3 · tre\n');
  assert.deepEqual(summary(dlvs), ['-:x', '-: ', '3: ']);
  assert.equal(dlvs[0]!.text, 'vecchio');
});

test('sezione assente, testo assente → nessun DLV', () => {
  assert.deepEqual(parseDeliverables('# Task\n\n## Description\n\n- [ ] DLV1 · non è un DLV\n'), []);
  assert.deepEqual(parseDeliverables(null), []);
  assert.deepEqual(parseDeliverables(''), []);
});

test('un fence non sospende la lettura: lo script non lo vede, quindi nemmeno il deck', () => {
  const dlvs = parseDeliverables('## Deliverables Checklist\n```\n- [ ] DLV1 · nel fence\n```\n- [ ] DLV2 · dopo\n');
  assert.deepEqual(summary(dlvs), ['1: ', '2: ']);
});

test('CRLF: gli id non cambiano', () => {
  assert.deepEqual(parseDeliverables(TASK.replace(/\n/g, '\r\n')), parseDeliverables(TASK));
});

function taskFile(size: string | null, dlvs: string[], preflights: string[] = []): string {
  return [
    '# Task: esempio',
    '',
    '- **ID**: T7',
    ...(size === null ? [] : [`- **Size**: ${size}`]),
    '',
    '## Deliverables Checklist',
    '',
    ...dlvs,
    '',
    '## Decisions',
    '',
    ...preflights.flatMap((h) => [`### Preflight ${h}`, '', '- nessuna ambiguità', '']),
    '## Implementation Notes',
    '',
    '### Preflight fuori da Decisions: non conta',
  ].join('\n');
}

const gate = (text: string, done = false) => dlvGate('T7', text, parseDeliverables(text), done);

test('Size L senza preflight → avviso col motivo, lanciabile; con preflight → eseguibile', () => {
  assert.deepEqual(gate(taskFile('L', ['- [ ] DLV1 · uno'])), { kind: 'warn', reason: DLV_REASON.sizeL });
  assert.equal(dlvLaunchable(gate(taskFile('L', ['- [ ] DLV1 · uno']))), true);
  assert.deepEqual(gate(taskFile('L', ['- [ ] DLV1 · uno'], ['2026-10-26 11:56'])), { kind: 'ready' });
});

test('Size S, M e assente non chiedono il preflight', () => {
  for (const size of ['S', 'M', '', null]) {
    assert.deepEqual(gate(taskFile(size, ['- [ ] DLV1 · uno'])), { kind: 'ready' }, `Size ${size}`);
  }
  assert.equal(taskSize('T7', taskFile(null, [])), 'M');
  assert.equal(taskSize('T7', taskFile('', [])), 'M');
  assert.equal(taskSize('T7', taskFile('l (grande)', [])), 'L');
});

test('ultimo preflight con premessa decaduta → avviso a ogni Size', () => {
  for (const size of ['S', 'M', 'L', 'Epic', null]) {
    const text = taskFile(size, ['- [ ] DLV1 · uno'], ['2026-10-20 10:00', '2026-10-26 11:56 — premessa decaduta']);
    assert.deepEqual(gate(text), { kind: 'warn', reason: DLV_REASON.decayed }, `Size ${size}`);
  }
});

test('una premessa decaduta seguita da un preflight riuscito non blocca più', () => {
  const text = taskFile('L', ['- [ ] DLV1 · uno'], ['2026-10-20 10:00 — premessa decaduta', '2026-10-26 11:56']);
  assert.equal(preflightState(text), 'done');
  assert.deepEqual(gate(text), { kind: 'ready' });
});

test('un ### Preflight fuori da ## Decisions non conta come preflight', () => {
  // `taskFile` ne mette sempre uno sotto Implementation Notes.
  assert.equal(preflightState(taskFile('L', ['- [ ] DLV1 · uno'])), 'none');
});

test('Epic con DLV aperti: eseguibile come le altre (D2)', () => {
  assert.deepEqual(gate(taskFile('Epic', ['- [ ] DLV1 · uno'])), { kind: 'ready' });
});

test('disattivato: task chiusa, tutti i DLV fatti, nessun DLV', () => {
  assert.deepEqual(gate(taskFile('M', ['- [ ] DLV1 · uno']), true), { kind: 'off', reason: DLV_REASON.closed });
  assert.deepEqual(gate(taskFile('M', ['- [x] DLV1 · uno', '- [x] DLV2 · due'])), {
    kind: 'off',
    reason: DLV_REASON.allDone,
  });
  assert.deepEqual(gate(taskFile('M', [])), { kind: 'off', reason: DLV_REASON.empty });
  assert.deepEqual(dlvGate('T7', null, [], false), { kind: 'off', reason: DLV_REASON.empty });
  assert.equal(dlvLaunchable({ kind: 'off', reason: DLV_REASON.closed }), false);
});

test('disattivato: un DLV aperto senza id, perché run-task rifiuta la task', () => {
  assert.deepEqual(gate(taskFile('M', ['- [ ] DLV1 · uno', '- [ ] due'])), { kind: 'off', reason: DLV_REASON.missingIds });
  assert.deepEqual(gate(taskFile('M', ['- [x] uno', '- [ ] DLV2 · due'])), { kind: 'ready' });
});

test('su una task chiusa vince «chiusa», anche con una premessa decaduta o Size L', () => {
  const text = taskFile('L', ['- [ ] DLV1 · uno'], ['2026-10-26 11:56 — premessa decaduta']);
  assert.deepEqual(gate(text, true), { kind: 'off', reason: DLV_REASON.closed });
});

// Il deck replica la regola invece di eseguire lo script, quindi la parità
// non è garantita dalla fonte comune: la garantisce questo test, su OGNI task
// file del cappello. Il confronto è contro il SORGENTE del plugin nel submodule,
// cioè la versione che verrà pubblicata.
//
// Il deck legge il task file passato da `sanitize` (`loadTaskFileText`): la
// numerazione si confronta sul testo grezzo E su quello sanificato, perché è il
// secondo quello su cui il detail conta davvero.

const PARITY_SKIP =
  unixOnly('task-deliverables.sh è uno script bash') ||
  (existsSync(SCRIPT) ? false : `sorgente del plugin assente (${SCRIPT})`) ||
  (TASKS_DIR ? false : `task file del cappello assenti (${PROJECT})`);

/** Una copia dei task file in `docs/tasks/`, la sede che lo script legge senza un
 *  file di progetto: così il confronto non dipende dalla sede del cappello. */
function parityProject(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'deck-parity-'));
  mkdirSync(join(root, 'docs', 'tasks'), { recursive: true });
  for (const f of files) copyFileSync(join(TASKS_DIR!, f), join(root, 'docs', 'tasks', f));
  return root;
}

/**
 * Lo script su tutti i task file in UNA bash: uno spawn per file costerebbe
 * secondi alla suite. Ogni blocco è delimitato da `@@@`, con l'exit dello
 * script in coda.
 */
function scriptRuns(files: readonly string[]): Map<string, { exit: number; out: string }> {
  const loop = [
    'S="$1"; shift',
    'for f in "$@"; do',
    '  printf "@@@ %s\\n" "$f"',
    '  bash "$S" "${f%%-*}" 2>&1',
    '  printf "@@@ exit %d\\n" "$?"',
    'done',
  ].join('\n');
  const root = parityProject(files);
  const env: NodeJS.ProcessEnv = { ...process.env, PROJECT_ROOT: root };
  delete env.LOOM_TASK;
  const raw = execFileSync('bash', ['-c', loop, 'parity', SCRIPT, ...files], {
    cwd: root,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const out = new Map<string, { exit: number; out: string }>();
  for (const block of raw.split(/^@@@ (?=\S+\.md\n)/m).slice(1)) {
    const nl = block.indexOf('\n');
    const file = block.slice(0, nl);
    const body = block.slice(nl + 1);
    const m = /^@@@ exit (\d+)\n?$/m.exec(body);
    assert.ok(m, `${file}: blocco senza exit`);
    out.set(file, { exit: Number(m[1]), out: body.slice(0, m.index) });
  }
  return out;
}

/** What the script says of a task file without a scope: the lines of its deliverables, or the reason of its refusal. */
function listed(out: string): string[] {
  return out.split('\n').filter((line) => line.startsWith('DLV|')).map((line) => {
    const [, n, state, , ...text] = line.split('|');
    return `${n}:${state === 'done' ? 'x' : ' '} ${text.join('|')}`;
  });
}

test('parità con task-deliverables.sh su ogni task file del cappello', { skip: PARITY_SKIP }, () => {
  const files = readdirSync(TASKS_DIR!)
    .filter((f) => /^T\d+-.*\.md$/.test(f))
    .sort();
  assert.ok(files.length > 0, 'nessun task file da confrontare');
  const runs = scriptRuns(files);
  let compared = 0;
  for (const file of files) {
    const run = runs.get(file);
    assert.ok(run, `${file}: lo script non ha prodotto un blocco`);
    const raw = readFileSync(join(TASKS_DIR!, file), 'utf8');
    const dlvs = parseDeliverables(raw);
    assert.deepEqual(summary(parseDeliverables(sanitize(raw))), summary(dlvs), `${file}: il testo sanificato cambia i DLV`);
    if (run.exit === 0) {
      assert.deepEqual(dlvs.map((d) => `${d.n ?? '-'}:${d.done ? 'x' : ' '} ${d.text}`), listed(run.out), file);
      compared += 1;
      continue;
    }
    assert.equal(run.exit, 1, `${file}: esito inatteso dello script\n${run.out}`);
    // The three refusals that a real task file can have. An unmigrated file is the work of a session with an old plugin.
    if (/no deliverable in/.test(run.out)) assert.deepEqual(dlvs, [], file);
    else if (/without an id/.test(run.out)) assert.ok(dlvs.some((d) => d.n === null && !d.done), file);
    else if (/'## Run Plan' of/.test(run.out)) assert.ok(parseRunPlan(raw, dlvs)?.problem, file);
    else {
      assert.match(run.out, new RegExp(`all ${dlvs.length} are already`), file);
      assert.ok(dlvs.every((d) => d.done), file);
    }
  }
  // Un confronto che non ha mai visto un DLV aperto passerebbe anche su un
  // parser che restituisce sempre la lista vuota.
  assert.ok(compared > 0, 'nessun task file con DLV aperti: il confronto non ha misurato niente');
});

test('checkScope accepts and refuses the same scopes as task-deliverables.sh, in the same order', { skip: PARITY_SKIP }, () => {
  const cyclic = '## Deliverables Checklist\n- [ ] DLV2 · req DLV1 · due\n- [ ] DLV1 · uno\n';
  const cases: Array<[string, string]> = [
    ...['', '7', '3,7', '3-7', '4', '3-4', '1', '2-3', '5', '5-7', '4-9', '9', '7-8', '12'].map((spec): [string, string] => [TASK, spec]),
    ...['', '1', '1-2', '2'].map((spec): [string, string] => [cyclic, spec]),
    ['## Deliverables Checklist\n- [ ] DLV1 · uno\n- [ ] due\n', '1'],
    ...['', '7,3', '3-7', '4', '3,4', '1'].map((spec): [string, string] => [
      plannedTask(['| 1 | DLV1, DLV2 | opus | high |', '| 4 | DLV3 | sonnet |  |', '| 2 | DLV4, DLV7 | | |']), spec,
    ]),
    [plannedTask([]), ''],
    ...[
      '| 1 | DLV7, DLV3, DLV4, DLV9 | opus | high |', '| 1 | DLV7, DLV3, DLV4, DLV8 | opus | high |', '| 1 | DLV7, DLV3 | opus | high |',
      '| 1 | DLV7, DLV3, DLV4, DLV7 | opus | high |', '| 1 | DLV7, DLV4, DLV3 | opus | high |', '| 1 | DLV7, DLV3, DLV4 | opus |',
      '| 0 | DLV7, DLV3, DLV4 | opus | high |', '| 1 | 7, 3, 4 | opus | high |', '| 1 | DLV7, DLV3, DLV4 | -p | high |',
      '| 1 | DLV7, DLV3, DLV4 | opus | enorme |', '| 1 | DLV7, DLV3, DLV4 | claude-opus-5-6[1m] | max |', '| 1 | DLV7,DLV3,DLV4 |||',
      '| 1 | DLV7, DLV3 | opus | high |\n| 1 | DLV4 | opus | high |',
    ].map((rows): [string, string] => [plannedTask([rows]), '']),
  ];
  for (const [text, spec] of cases) {
    const root = mkdtempSync(join(tmpdir(), 'deck-scope-'));
    mkdirSync(join(root, 'docs', 'tasks'), { recursive: true });
    writeFileSync(join(root, 'docs', 'tasks', 'T1-x.md'), text);
    const run = spawnSync('bash', [SCRIPT, 'T1', ...(spec ? ['--scope', spec] : [])], {
      encoding: 'utf8',
      env: { ...process.env, PROJECT_ROOT: root },
    });
    const parsed = spec ? parseScope(spec) : null;
    assert.ok(!parsed || 'scope' in parsed);
    const ours = checkScope('T1', text, parsed?.scope, parsed?.scopeFromRanges);
    const lines = new Map(run.stdout.split('\n').map((line) => line.split('=') as [string, string]));
    const theirs =
      run.status === 0
        ? { scope: lines.get('SCOPE_RESOLVED')!.split(',').map(Number), skipped: (lines.get('SCOPE_SKIPPED') ?? '').split(',').filter(Boolean).map(Number) }
        : null;
    if (theirs) assert.deepEqual(ours, theirs, `${spec}: ${run.stdout}`);
    else assert.ok('problem' in ours, `${spec}: the script refuses it, ${run.stderr}`);
  }
});

// Su una lista custom il modo DLV è spento col motivo, anche se il file
// porta una checklist: il lavoro sta nei membri.
test('lista custom: modo DLV spento col motivo, checklist o no, aperto o chiuso', () => {
  assert.deepEqual(gate(taskFile('Custom', ['- [ ] DLV1 · uno'])), { kind: 'off', reason: DLV_REASON.custom });
  assert.deepEqual(gate(taskFile('Custom', [])), { kind: 'off', reason: DLV_REASON.custom });
  assert.deepEqual(gate(taskFile('Custom', ['- [ ] DLV1 · uno']), true), { kind: 'off', reason: DLV_REASON.custom });
  assert.equal(dlvLaunchable(gate(taskFile('custom (orchestrator)', ['- [ ] DLV1 · uno']))), false);
});

test('lista custom: `Size: Mandate`, il nome di prima, spegne il modo DLV come `Size: Custom`', () => {
  assert.deepEqual(gate(taskFile('Mandate', ['- [ ] DLV1 · uno'])), { kind: 'off', reason: DLV_REASON.custom });
  assert.deepEqual(gate(taskFile('Mandate', ['- [ ] DLV1 · uno']), true), { kind: 'off', reason: DLV_REASON.custom });
  assert.equal(dlvLaunchable(gate(taskFile('mandate (orchestrator)', ['- [ ] DLV1 · uno']))), false);
});
