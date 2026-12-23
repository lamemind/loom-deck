// Qui si misurano le regole del composer una per una, e le due forme
// dell'uscita — l'argv che su Windows viaggia nell'env della tab e la riga che
// su Linux gira in `bash -lc` — sugli stessi ingressi. Lo shim vero lo misura
// `deck-run.test.ts`, su Linux.

import { highSetting } from './activity-fixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { isHelpRequest, isUsageError, memberOrchestrator, parseTabArgs, USAGE, type TabRequest } from '../src/tab-args.js';
import { composeTab, posixQuote, projectLabel, ptyxisArgv, ptyxisEnv, type ComposeContext } from '../src/tab-compose.js';
import { INHERITED_SESSION_ENV } from '../src/session-env.js';
import type { CatalogEntry } from '../src/prompt-catalog.js';
import { unixOnly } from './platform-gates.js';

const SID = '11111111-2222-3333-4444-555555555555';

const CATALOG = new Map<string, CatalogEntry>([
  ['recap', { template: '/loom-works:recap-status-task {TASK}', modelSetting: highSetting('opus') }],
  ['preflight', { template: '/loom-works:preflight-task {TASK}', modelSetting: highSetting('fable') }],
  ['run', { template: '/loom-works:run-task {TASK}', modelSetting: highSetting('opus') }],
  ['bare', { template: '', modelSetting: { model: 'claude-opus-5-6', effort: 'low' } }],
]);

function ctx(over: Partial<ComposeContext> = {}): ComposeContext {
  return { env: {}, config: null, catalog: CATALOG, catalogPath: '/cat', platform: 'linux', ...over };
}

function req(argv: string[]): TabRequest {
  const r = parseTabArgs(argv);
  assert.ok(!isUsageError(r), `argv rifiutato: ${argv.join(' ')} → ${isUsageError(r) ? r.lines[0] : ''}`);
  return r as TabRequest;
}

function usage(argv: string[]): string[] {
  const r = parseTabArgs(argv);
  assert.ok(isUsageError(r), `argv accettato: ${argv.join(' ')}`);
  return r.lines;
}

test('le due forme di un flag con valore si equivalgono', () => {
  assert.deepEqual(
    req(['T1', '--model', 'opus', '--prompt', 'ciao', '--title-note', 'n', '--session-id', SID]),
    req(['T1', '--model=opus', '--prompt=ciao', '--title-note=n', `--session-id=${SID}`]),
  );
});

test('--prompt vuoto è un prompt dato, il flag assente no', () => {
  assert.equal(req(['T1', '--prompt', '']).promptGiven, true);
  assert.equal(req(['T1']).promptGiven, false);
});

test('gli errori d’uso, nell’ordine e con le parole dello script', () => {
  assert.deepEqual(usage(['--no-task', 'T1']), ['--no-task e <TaskID> sono mutuamente esclusivi', USAGE]);
  assert.deepEqual(usage([]), [USAGE]);
  assert.match(usage(['T1', '--fork'])[0]!, /^--fork richiede --resume/);
  assert.deepEqual(usage(['T1', '--resume', SID, '--session-id', SID]).slice(0, 2), [
    '--resume e --session-id sono mutuamente esclusivi (la sessione ripresa ha già il suo id)',
    'usa --fork se vuoi un ramo con id nuovo',
  ]);
  assert.equal(
    usage(['T1', '--prompt-kind', 'bogus'])[0],
    "--prompt-kind ignoto: 'bogus' (usa none|recap|recap-task|recap-epic|preflight|run|checkpoint|orchestrator)",
  );
  assert.match(usage(['--no-task', '--prompt-kind', 'run'])[0]!, /^--prompt-kind richiede una task/);
  assert.match(usage(['T1', '--prompt', 'x', '--prompt-kind', 'run'])[0]!, /mutuamente esclusivi/);
  assert.deepEqual(usage(['T1', 'T2']), ["argomento inatteso: 'T2'"]);
  assert.match(usage(['T1', '--model'])[0]!, /--model richiede un valore/);
});

// Senza questa regola `deck-run --help` apre una conversazione vera sulla
// «task» `--help`.
test('-h e --help chiedono l’uso in qualunque posizione', () => {
  for (const argv of [['--help'], ['-h'], ['T1', '--help'], ['--no-task', '-h'], ['-h', 'T1', '--model', 'opus']]) {
    const r = parseTabArgs(argv);
    assert.ok(isHelpRequest(r), `uso non chiesto: ${argv.join(' ')}`);
    assert.ok(!isUsageError(r), `uso letto come errore: ${argv.join(' ')}`);
  }
});

test('un --help che è il valore di un flag resta un valore', () => {
  const r = req(['T1', '--prompt', '--help']);
  assert.equal(r.promptText, '--help');
  assert.equal(req(['T1', '--title-note', '-h']).titleNote, '-h');
});

test('un argomento ignoto che comincia con «-» non è mai il TaskID', () => {
  for (const arg of ['-x', '--bogus', '-', '--bogus=1']) {
    assert.deepEqual(usage([arg]), [`opzione ignota: '${arg}'`, USAGE], arg);
    assert.deepEqual(usage(['T1', arg]), [`opzione ignota: '${arg}'`, USAGE], `T1 ${arg}`);
  }
});

test('un fork pinna un id nuovo, una ripresa nuda no', () => {
  assert.equal(req(['T1', '--resume', SID, '--fork', '--session-id', 'NEW']).sessionId, 'NEW');
});

const LABELED = { id: 'demo', emoji: '🧵', name: 'demo', owner: 'LOCAL' };

test('la label è `{emoji} {name}`, owner escluso; senza file ricade su cc', () => {
  assert.equal(projectLabel(LABELED), '🧵 demo');
  assert.equal(projectLabel(null), '');
  assert.equal(projectLabel({ name: 'solo-nome' }), '');
  assert.equal(composeTab(req(['T1']), ctx()).title, 'cc T1');
  assert.equal(composeTab(req(['--no-task']), ctx()).title, 'cc');
  assert.equal(composeTab(req(['T1']), ctx({ config: LABELED })).title, '🧵 demo · T1');
  assert.equal(composeTab(req(['--no-task']), ctx({ config: LABELED })).title, '🧵 demo');
});

test('nota ridotta in coda alla task, fork in coda a tutto, label in testa', () => {
  const p = composeTab(req(['T64', '--resume', SID, '--fork', '--title-note', "l'apice; 🔥 ramo"]), ctx({ config: LABELED }));
  assert.equal(p.title, '🧵 demo · T64 lapice ramo · fork');
  // Una nota ridotta a vuoto non lascia nessun suffisso.
  assert.equal(composeTab(req(['T64', '--title-note', '🔥 !!']), ctx({ config: LABELED })).title, '🧵 demo · T64');
});

test('binding: LOOM_TASK sul ramo bound, mai su --no-task', () => {
  assert.deepEqual(composeTab(req(['T1']), ctx()).sessionEnv, { LOOM_TASK: 'T1' });
  assert.deepEqual(composeTab(req(['--no-task']), ctx()).sessionEnv, {});
});

test('orchestrator: --orchestrator diventa LOOM_ORCHESTRATOR, anche su una ripresa', () => {
  assert.equal(req(['T1', '--orchestrator', 'T197']).orchestrator, 'T197');
  assert.equal(req(['T1', '--orchestrator=T197']).orchestrator, 'T197');
  assert.deepEqual(composeTab(req(['T1', '--orchestrator', 'T197']), ctx()).sessionEnv, { LOOM_TASK: 'T1', LOOM_ORCHESTRATOR: 'T197' });
  assert.deepEqual(composeTab(req(['T1', '--resume', SID, '--orchestrator', 'T197']), ctx()).sessionEnv, {
    LOOM_TASK: 'T1',
    LOOM_ORCHESTRATOR: 'T197',
  });
  assert.match(
    composeTab(req(['T1', '--orchestrator', 'T197']), ctx({ config: LABELED })).inTab,
    /^PTYXIS_PROFILE=demo LOOM_TASK=T1 LOOM_ORCHESTRATOR=T197 claude /,
  );
  assert.equal(composeTab(req(['T1']), ctx()).sessionEnv.LOOM_ORCHESTRATOR, undefined);
});

test('orchestrator di un altro repo: <id>·T<n> diventa LOOM_ORCHESTRATOR', () => {
  assert.deepEqual(composeTab(req(['T1', '--orchestrator', 'loom-works·T276']), ctx()).sessionEnv, {
    LOOM_TASK: 'T1',
    LOOM_ORCHESTRATOR: 'loom-works·T276',
  });
  assert.match(usage(['T1', '--orchestrator', 'loom works·T276'])[0]!, /^--orchestrator: perimetro orchestrabile non valido/);
  assert.match(usage(['T1', '--orchestrator', 'loom-works·T'])[0]!, /^--orchestrator: perimetro orchestrabile non valido/);
});

test('orchestrator: id del perimetro orchestrabile fuori forma e sessione nuda sono errori d’uso', () => {
  assert.match(usage(['T1', '--orchestrator', 'foo'])[0]!, /^--orchestrator: perimetro orchestrabile non valido: 'foo'/);
  assert.equal(req(['T1', '--orchestrator', '']).orchestrator, '', 'vuoto = flag non passato, come gli altri valori');
  assert.match(usage(['--no-task', '--orchestrator', 'T197'])[0]!, /^--orchestrator richiede una task/);
});

test('orchestrator: una conversazione che è un orchestrator non riceve l’orchestrator che la chiede (P3)', () => {
  assert.equal(memberOrchestrator('orchestrator', 'T197'), '');
  assert.equal(memberOrchestrator('run', 'T197'), 'T197');
  assert.equal(memberOrchestrator('', 'T197'), 'T197');
  const p = composeTab(req(['T197', '--prompt-kind', 'orchestrator', '--orchestrator', 'T197']), ctx());
  assert.deepEqual(p.sessionEnv, { LOOM_TASK: 'T197' });
  assert.deepEqual(p.warnings.filter((w) => /orchestrator/i.test(w)), [], 'scartata, non rifiutata');
});

test('continuità: la ripresa non porta prompt, il fork aggiunge --fork-session', () => {
  const resume = composeTab(req(['T1', '--resume', SID, '--prompt', 'ignorato']), ctx());
  assert.deepEqual(resume.claudeArgs.slice(-2), ['--resume', SID]);
  const fork = composeTab(req(['T1', '--resume', SID, '--fork', '--session-id', 'NEW']), ctx());
  assert.deepEqual(fork.claudeArgs.slice(-5), ['--session-id', 'NEW', '--resume', SID, '--fork-session']);
});

test('prompt: kind dal catalogo, letterale, none, nuda muta, ENTER_PROMPT', () => {
  const last = (argv: string[], over: Partial<ComposeContext> = {}) => composeTab(req(argv), ctx(over)).claudeArgs.at(-1);
  assert.equal(last(['T5', '--prompt-kind', 'run']), '/loom-works:run-task T5');
  assert.equal(last(['T5']), '/loom-works:recap-status-task T5');
  assert.equal(last(['T5', '--prompt', 'testo mio']), 'testo mio');
  // Senza prompt l'ultimo argomento è l'effort: qui `none` non ha una riga, e vale il ripiego.
  assert.equal(last(['T5', '--prompt-kind', 'none']), 'medium');
  assert.equal(last(['--no-task']), 'low');
  assert.equal(last(['T5', '--prompt-kind', 'run'], { env: { LOOM_DECK_ENTER_PROMPT: 'x {TASK} {TASK}' } }), 'x T5 T5');
  assert.equal(last(['T5', '--prompt', 'mio'], { env: { LOOM_DECK_ENTER_PROMPT: 'x' } }), 'mio');
});

test('catalogo senza la voce: nessun prompt, e lo dice', () => {
  const p = composeTab(req(['T5', '--prompt-kind', 'checkpoint']), ctx());
  assert.equal(p.claudeArgs.at(-1), 'medium');
  assert.deepEqual(p.warnings, ["catalogo prompt non leggibile ('/cat'): sessione senza prompt iniziale"]);
});

test('modello ed effort: flag > ambiente > conversazione ripresa > attività, ognuno per conto suo', () => {
  const setting = (argv: string[], env = {}, resumedSetting = {}) => {
    const a = composeTab(req(argv), ctx({ env, resumedSetting })).claudeArgs;
    return [a[a.indexOf('--model') + 1], a[a.indexOf('--effort') + 1]];
  };
  const env = { LOOM_DECK_MODEL: 'sonnet', LOOM_DECK_EFFORT: 'max' };
  const resumed = { model: 'claude-opus-5-5', effort: 'xhigh' };
  assert.deepEqual(setting(['T1', '--model', 'haiku'], env, resumed), ['haiku', 'max']);
  assert.deepEqual(setting(['T1', '--effort', 'low'], env, resumed), ['sonnet', 'low']);
  assert.deepEqual(setting(['T1', '--resume', SID], {}, resumed), ['claude-opus-5-5', 'xhigh']);
  assert.deepEqual(setting(['T1', '--prompt-kind', 'preflight']), ['fable', 'high']);
  assert.deepEqual(setting(['--no-task']), ['claude-opus-5-6', 'low']);
});

test('modello sconosciuto passato com’è, valore non valido scartato con avviso', () => {
  const unknown = composeTab(req(['T1', '--model', 'claude-opus-9']), ctx());
  assert.ok(unknown.claudeArgs.includes('claude-opus-9'));
  assert.deepEqual(unknown.warnings, []);
  const bogus = composeTab(req(['T1', '--model', '-x', '--effort', 'enorme']), ctx());
  assert.deepEqual(bogus.claudeArgs.slice(4, 8), ['--model', 'opus', '--effort', 'high']);
  assert.deepEqual(bogus.warnings.map((w) => w.split(',')[0]), ['deck-run: modello non valido', 'deck-run: effort non valido']);
});

test('riga in-tab: un id con le parentesi quadre viaggia fra apici, perché la shell le espanderebbe', () => {
  assert.match(composeTab(req(['T1', '--model', 'claude-opus-5-6[1m]']), ctx()).inTab, /--model 'claude-opus-5-6\[1m\]' --effort high /);
});

test('permission mode: env > file > manual, ignoto → manual con avviso', () => {
  const mode = (env: Record<string, string>, config: unknown = null) => {
    const a = composeTab(req(['T1']), ctx({ env, config })).claudeArgs;
    return a[a.indexOf('--permission-mode') + 1];
  };
  assert.equal(mode({}), 'manual');
  assert.equal(mode({}, { permissionMode: 'plan' }), 'plan');
  assert.equal(mode({ LOOM_DECK_PERMISSION_MODE: 'acceptEdits' }, { permissionMode: 'plan' }), 'acceptEdits');
  const p = composeTab(req(['T1']), ctx({ env: { LOOM_DECK_PERMISSION_MODE: 'nope' } }));
  assert.deepEqual(p.warnings, ["permissionMode ignoto: 'nope' → fallback 'manual'"]);
});

test('Linux: la riga in-tab nella grafia storica, spazio finale senza prompt', () => {
  const p = composeTab(req(['T56', '--session-id', SID, '--prompt-kind', 'run']), ctx());
  assert.equal(
    p.inTab,
    `LOOM_TASK=T56 claude --name 'cc T56' --permission-mode manual --model opus --effort high --session-id ${SID} '/loom-works:run-task T56'`,
  );
  assert.equal(
    composeTab(req(['T56', '--resume', SID]), ctx()).inTab,
    `LOOM_TASK=T56 claude --name 'cc T56' --permission-mode manual --model opus --effort high --resume ${SID} `,
  );
});

test('Linux: chiave di stato in testa dal file, scartata fuori alfabeto', () => {
  assert.match(composeTab(req(['T60']), ctx({ config: LABELED })).inTab, /^PTYXIS_PROFILE=demo LOOM_TASK=T60 claude /);
  const bad = composeTab(req(['T60']), ctx({ config: { ...LABELED, id: 'demo:claude' } }));
  assert.match(bad.inTab, /^LOOM_TASK=T60 claude /);
  assert.match(bad.warnings[0]!, /profilo di stato ignorato/);
  // Settata a vuoto = nessun annuncio, anche col file.
  assert.match(composeTab(req(['T60']), ctx({ config: LABELED, env: { LOOM_DECK_STATE_PROFILE: '' } })).inTab, /^LOOM_TASK=/);
});

test('Windows: nessuna chiave di stato, compass lì non esiste', () => {
  const p = composeTab(req(['T60']), ctx({ config: LABELED, platform: 'win32', env: { LOOM_DECK_STATE_PROFILE: 'x"y' } }));
  assert.deepEqual(p.sessionEnv, { LOOM_TASK: 'T60' });
  assert.deepEqual(p.warnings, []);
  assert.match(p.inTab, /^LOOM_TASK=T60 claude --name '🧵 demo · T60' /);
});

test('Linux: argv di Ptyxis, tab o finestra nuova', () => {
  assert.deepEqual(ptyxisArgv(false, '/wd', 'cc T1', 'cmd'), ['--tab', '-d', '/wd', '-T', 'cc T1', '--', 'bash', '-lc', 'cmd']);
  assert.equal(ptyxisArgv(true, '/wd', 't', 'c')[0], '--new-window');
});

// L'env del processo `ptyxis` diventa quello dell'istanza quando
// nessuna è aperta: via le variabili della conversazione che ha lanciato il
// deck e la sua task, resta quello che serve a Ptyxis per aprire una finestra.
test('Linux: env di ptyxis senza variabili di sessione né LOOM_TASK, il resto passa', () => {
  const parent: Record<string, string> = {
    ...Object.fromEntries(INHERITED_SESSION_ENV.map((m) => [m, '1'])),
    claude_pid: '42',
    LOOM_TASK: 'T9',
    LOOM_ORCHESTRATOR: 'T197',
    PATH: '/usr/bin',
    WAYLAND_DISPLAY: 'wayland-0',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    CLAUDE_CONFIG_DIR: '/cfg',
    PTYXIS_PROFILE: 'loom-works',
    LOOM_DECK_INTAB_CMD: 'env',
  };
  const env = ptyxisEnv(parent);
  for (const m of [...INHERITED_SESSION_ENV, 'claude_pid', 'LOOM_TASK', 'LOOM_ORCHESTRATOR']) {
    assert.equal(env[m], undefined, m);
  }
  assert.deepEqual(env, {
    PATH: '/usr/bin',
    WAYLAND_DISPLAY: 'wayland-0',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    CLAUDE_CONFIG_DIR: '/cfg',
    PTYXIS_PROFILE: 'loom-works',
    LOOM_DECK_INTAB_CMD: 'env',
  });
  assert.equal(parent.LOOM_TASK, 'T9', 'l’env di partenza resta intatto');
});

// Il prompt arriva a `claude` identico. Su Windows l'argv viaggia come
// JSON nell'env della tab, e il prompt non passa da nessun parser: è l'ultimo
// elemento dell'array, così com'era nel campo del deck.
const NASTY = `tutti ; ' " & % ^ | $ \` \\ ! * ? < > 🧵 🚀 à\nseconda riga`;

test('AC3 — il prompt con i caratteri speciali è l’ultimo argomento, identico, e regge il giro JSON', () => {
  for (const platform of ['linux', 'win32'] as const) {
    const p = composeTab(req(['T1', '--prompt', NASTY]), ctx({ platform }));
    assert.equal(p.claudeArgs.at(-1), NASTY);
    assert.deepEqual(JSON.parse(JSON.stringify(p.claudeArgs)), p.claudeArgs);
  }
});

test('AC3 — Linux: una shell vera riceve il prompt come UN argomento', { skip: unixOnly('serve bash') }, () => {
  const p = composeTab(req(['T1', '--prompt', NASTY]), ctx());
  const probe = spawnSync('bash', ['-c', `claude() { printf '%s' "\${@: -1}"; }; ${p.inTab}`], { encoding: 'utf8' });
  assert.equal(probe.stdout, NASTY);
});

test('posixQuote chiude e riapre sugli apici', () => {
  assert.equal(posixQuote("a'b"), `'a'\\''b'`);
});

// Ptyxis riscrive la riga prima di bash, apici ignorati: `${NOME}`
// espansa con l'env della tab, `$$` ridotto a `$` (misurato su Ptyxis 50.1).
// La riga non deve portare nessuna delle due sequenze, e bash deve ricucire il
// testo identico.
const DOLLARS = ['${CLAUDE_PLUGIN_ROOT}/x', 'costa $$', '$$$', '${HOME', '$${A}', "a$'b", '$HOME e $1', 'fine $'];

test('posixQuote: nessun `${` né `$$` nella riga, nessun cambio senza', () => {
  assert.equal(posixQuote('a${HOME}b$$c'), `'a$''{HOME}b$''$c'`);
  assert.equal(posixQuote('$HOME e $1 · fine $'), `'$HOME e $1 · fine $'`);
  for (const text of DOLLARS) {
    const q = posixQuote(text);
    assert.ok(!q.includes('${') && !q.includes('$$'), `${text} → ${q}`);
  }
});

test('posixQuote: bash ricuce il testo identico', { skip: unixOnly('serve bash') }, () => {
  for (const text of DOLLARS) {
    const probe = spawnSync('bash', ['-c', `printf '%s' ${posixQuote(text)}`], { encoding: 'utf8' });
    assert.equal(probe.stdout, text);
  }
});

test('Linux: un prompt con `${…}` e `$$` arriva a claude identico, la riga non li porta', { skip: unixOnly('serve bash') }, () => {
  const prompt = 'leggi ${CLAUDE_PLUGIN_ROOT}/docs, costa $$';
  const p = composeTab(req(['T1', '--prompt', prompt]), ctx());
  assert.ok(!p.inTab.includes('${') && !p.inTab.includes('$$'), p.inTab);
  assert.equal(p.claudeArgs.at(-1), prompt);
  const probe = spawnSync('bash', ['-c', `claude() { printf '%s' "\${@: -1}"; }; ${p.inTab}`], { encoding: 'utf8' });
  assert.equal(probe.stdout, prompt);
});
