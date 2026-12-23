// Il blocco `spawn` di `.claude/loom-works.json`: formato, validazione
// al confine, scrittura.
//
// Il file è committato, editabile a mano e NON è del deck: regge identità,
// label, surface e registry di compass. Le asserzioni che contano qui sono
// quindi due — che una voce sbagliata non porti via le altre, e che il saver
// non tocchi niente di ciò che non è suo.

import { ACTIVITY_ENV, highSetting } from './activity-fixture.js';
import { FALLBACK_SETTING, modelLabel } from '../src/activity-models.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SPAWN_BLOCK,
  loadSpawnOverrides,
  parseSpawnOverrides,
  resolveSpawn,
  saveSpawnOverrides,
  serializeSpawnBlock,
  type SpawnOverride,
} from '../src/spawn-config.js';
import { spawnAction, type SpawnActionId } from '../src/spawn-catalog.js';
import { loadSpawnCatalog, type CatalogEntry } from '../src/prompt-catalog.js';

/** Un progetto finto col suo `.claude/loom-works.json`. */
function project(doc: unknown | null): string {
  const root = mkdtempSync(join(tmpdir(), 'loom-spawn-cfg-'));
  mkdirSync(join(root, '.claude'), { recursive: true });
  if (doc !== null) {
    const text = typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2) + '\n';
    writeFileSync(join(root, '.claude', 'loom-works.json'), text);
  }
  return root;
}

function readConfig(root: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, '.claude', 'loom-works.json'), 'utf8'));
}

function entries(pairs: Array<[SpawnActionId, SpawnOverride]>) {
  return new Map(pairs);
}

test('blocco assente → nessun override e nessun avviso', () => {
  const r = parseSpawnOverrides({ id: 'x', name: 'x' });
  assert.equal(r.entries.size, 0);
  assert.deepEqual(r.warnings, []);
});

test('una voce buona entra coi soli campi scritti', () => {
  const r = parseSpawnOverrides({ [SPAWN_BLOCK]: { run: { model: 'sonnet' } } });
  assert.deepEqual(r.entries.get('run'), { model: 'sonnet' });
  assert.deepEqual(r.warnings, []);
});

test('una voce sbagliata cade da sola: il resto del blocco vive', () => {
  // È il punto della validazione per voce: un refuso su una riga non deve
  // spegnere in silenzio gli override di tutte le altre.
  const r = parseSpawnOverrides({
    [SPAWN_BLOCK]: {
      run: { model: 'sonnet' },
      'azione-che-non-esiste': { model: 'opus' },
      preflight: { model: '--dangerously-skip-permissions' },
    },
  });
  assert.deepEqual(r.entries.get('run'), { model: 'sonnet' });
  assert.equal(r.entries.has('preflight'), false, 'il solo campo cade, e la voce resta vuota');
  assert.equal(r.warnings.length, 2);
  assert.match(r.warnings.join('\n'), /azione-che-non-esiste/);
  assert.match(r.warnings.join('\n'), /preflight: modello non valido/);
});

test('un override su una riga uscita dal catalogo cade con l’avviso, il resto vive', () => {
  // Il caso vero: un progetto con `spawn.drain.model` scritto quando la riga
  // esisteva. Il deck non lo applica a niente e lo dice all'avvio.
  const r = parseSpawnOverrides({
    [SPAWN_BLOCK]: {
      drain: { model: 'opus' },
      rebalance: { title: 'x' },
      unwrap: { model: 'haiku' },
      run: { model: 'sonnet' },
    },
  });
  assert.deepEqual([...r.entries.keys()], ['run']);
  assert.deepEqual(r.entries.get('run'), { model: 'sonnet' });
  assert.deepEqual(r.warnings, [
    `${SPAWN_BLOCK}.drain: azione fuori catalogo, voce scartata`,
    `${SPAWN_BLOCK}.rebalance: azione fuori catalogo, voce scartata`,
    `${SPAWN_BLOCK}.unwrap: azione fuori catalogo, voce scartata`,
  ]);
});

test('un campo su una cella fissa cade e lo dice con la sua ragione', () => {
  const r = parseSpawnOverrides({ [SPAWN_BLOCK]: { bare: { title: 'ciao', model: 'haiku' } } });
  assert.deepEqual(r.entries.get('bare'), { model: 'haiku' });
  assert.match(r.warnings.join('\n'), /bare\.title: nessun sessionId pinnato/);
});

test('il titolo si riduce alla lettura, non solo al salvataggio', () => {
  // Il file è editabile a mano: se la riduzione stesse solo nel saver, un
  // titolo scritto col vi comparirebbe intero nella pagina e mutilato nella tab.
  const r = parseSpawnOverrides({ [SPAWN_BLOCK]: { run: { title: "🔥 p'ova   {slug}!" } } });
  assert.equal(r.entries.get('run')?.title, 'pova {slug}');
});

test('vuoto non è assente: un titolo svuotato resta un override', () => {
  const r = parseSpawnOverrides({ [SPAWN_BLOCK]: { run: { title: '' } } });
  assert.deepEqual(r.entries.get('run'), { title: '' });
});

test('un blocco che non è un oggetto viene ignorato, non fa cadere il file', () => {
  const r = parseSpawnOverrides({ [SPAWN_BLOCK]: ['run'] });
  assert.equal(r.entries.size, 0);
  assert.equal(r.warnings.length, 1);
});

test('file assente → nessun override e NESSUN avviso', () => {
  // È lo stato normale di un progetto che non ha mai aperto la pagina: dirlo a
  // ogni avvio sarebbe lo stesso messaggio per sempre.
  const r = loadSpawnOverrides(project(null));
  assert.equal(r.entries.size, 0);
  assert.deepEqual(r.warnings, []);
});

test('file illeggibile come JSON → default CON avviso', () => {
  // Qui un file c'è, e sta dicendo qualcosa che non si riesce a leggere.
  const r = loadSpawnOverrides(project('{ questo non è json'));
  assert.equal(r.entries.size, 0);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0]!, /non si parsa/);
});

test('load legge il blocco del file vero', () => {
  const root = project({ id: 'p', name: 'p', [SPAWN_BLOCK]: { bare: { model: 'haiku' } } });
  assert.deepEqual(loadSpawnOverrides(root).entries.get('bare'), { model: 'haiku' });
});

test('nessun override → nessun blocco, non un blocco vuoto', () => {
  assert.equal(serializeSpawnBlock(new Map()), undefined);
  assert.equal(serializeSpawnBlock(entries([['run', {}]])), undefined);
});

test('le voci si scrivono nell’ordine del catalogo, non in quello di modifica', () => {
  // Il file è committato e lo si legge in diff: una riga che si sposta da sola a
  // ogni salvataggio è rumore su cui poi si fa merge.
  const block = serializeSpawnBlock(
    entries([
      ['bare', { model: 'opus' }],
      ['none', { title: 'x' }],
      ['run', { model: 'haiku' }],
    ]),
  );
  assert.deepEqual(Object.keys(block!), ['none', 'run', 'bare']);
});

test('il saver conserva ogni altra chiave, e il loro ordine', () => {
  const root = project({
    id: 'p',
    emoji: '🧵',
    name: 'p',
    surfaces: { claude: true, deck: true },
    order: 50,
  });
  saveSpawnOverrides(root, entries([['run', { model: 'haiku' }]]));
  const doc = readConfig(root);
  assert.deepEqual(Object.keys(doc), ['id', 'emoji', 'name', 'surfaces', 'order', SPAWN_BLOCK]);
  assert.deepEqual(doc.surfaces, { claude: true, deck: true });
  assert.deepEqual(doc[SPAWN_BLOCK], { run: { model: 'haiku' } });
});

test('un override rimosso non lascia residui: il blocco sparisce', () => {
  const root = project({ id: 'p', name: 'p', [SPAWN_BLOCK]: { run: { model: 'haiku' } } });
  saveSpawnOverrides(root, new Map());
  const doc = readConfig(root);
  assert.equal(SPAWN_BLOCK in doc, false);
  assert.deepEqual(Object.keys(doc), ['id', 'name']);
});

test('file rotto → il saver RIFIUTA di scrivere invece di rigenerarlo', () => {
  // `loom-works.json` regge identità, label e registry di compass: sostituirlo
  // con uno rigenerato dal deck significherebbe perderli, e il deck non li
  // conosce nemmeno tutti.
  const root = project('{ rotto');
  const before = readFileSync(join(root, '.claude', 'loom-works.json'), 'utf8');
  assert.throws(() => saveSpawnOverrides(root, entries([['run', { model: 'haiku' }]])));
  assert.equal(readFileSync(join(root, '.claude', 'loom-works.json'), 'utf8'), before);
});

test('file assente → il saver rifiuta: un progetto non registrato resta tale', () => {
  assert.throws(() => saveSpawnOverrides(project(null), entries([['run', { model: 'haiku' }]])));
});

test('scritto e riletto: il giro completo non perde niente', () => {
  const root = project({ id: 'p', name: 'p' });
  const written = entries([
    ['run', { model: 'haiku', title: '🚀 {slug} mio', prompt: 'fai {TASK} adesso' }],
    ['bare', { model: 'opus' }],
  ]);
  saveSpawnOverrides(root, written);
  const back = loadSpawnOverrides(root);
  assert.deepEqual(back.warnings, []);
  assert.deepEqual(back.entries.get('run'), {
    title: '🚀 {slug} mio',
    model: 'haiku',
    prompt: 'fai {TASK} adesso',
  });
  assert.deepEqual(back.entries.get('bare'), { model: 'opus' });
});

test('effort del progetto: letto, conservato al salvataggio, e respinto quando non è un livello', () => {
  const root = project({ id: 'p', name: 'p', [SPAWN_BLOCK]: { run: { effort: 'max' }, preflight: { effort: 'enorme' } } });
  const loaded = loadSpawnOverrides(root);
  assert.deepEqual([...loaded.entries], [['run', { effort: 'max' }]]);
  assert.match(loaded.warnings.join('\n'), /spawn\.preflight: effort non valido/);
  saveSpawnOverrides(root, loaded.entries);
  assert.deepEqual(loadSpawnOverrides(root).entries.get('run'), { effort: 'max' });
  assert.deepEqual(resolveSpawn(spawnAction('run')!, loaded.entries, CATALOG).modelSetting, { model: 'opus', effort: 'max' });
});

/** Un catalogo dati finto: il merge si asserisce sui gradini, non sul contenuto
 *  reale di `scripts/prompt-catalog` (che ha un test suo). */
const CATALOG = new Map<string, CatalogEntry>([
  ['run', { template: '/loom-works:run-task {TASK}', modelSetting: highSetting('opus') }],
  ['preflight', { template: '/loom-works:preflight-task {TASK}' }],
  ['bare', { template: '', modelSetting: highSetting('claude-opus-5-6') }],
]);

const NONE = new Map();

test('senza override: un’azione con un kind prende modello e prompt dal catalogo dati', () => {
  const r = resolveSpawn(spawnAction('run')!, NONE, CATALOG, { TASK: 'T42', slug: 'la mia task' });
  assert.deepEqual(r.modelSetting, highSetting('opus'));
  assert.equal(r.prompt, '/loom-works:run-task T42');
  assert.equal(r.title, '🚀 la mia task');
});

// L'orchestrator è una riga del catalogo come le altre: il default viene dal
// catalogo dati VERO e dall'attività dichiarata, e un override nel blocco
// `spawn` di `.claude/loom-works.json` ne cambia le tre celle.
test('orchestrator: modello ed effort dell’attività, titolo 🎬', () => {
  const r = resolveSpawn(spawnAction('orchestrator')!, NONE, loadSpawnCatalog(undefined, ACTIVITY_ENV).entries, { TASK: 'T6', slug: 'epica' });
  assert.deepEqual(r.modelSetting, { model: 'claude-opus-5-6', effort: 'medium' });
  assert.equal(r.prompt, '/loom-works:orchestrate-perimeter T6');
  assert.equal(r.title, '🎬 epica');
  assert.equal(r.overridden.size, 0);
});

test('orchestrator: l’override di progetto cambia modello, titolo e prompt', () => {
  const parsed = parseSpawnOverrides({
    [SPAWN_BLOCK]: { orchestrator: { model: 'fable', title: 'orchestrator {slug}', prompt: '/loom-works:orchestrate-perimeter {TASK} a modo mio' } },
  });
  assert.deepEqual(parsed.warnings, []);
  const r = resolveSpawn(spawnAction('orchestrator')!, parsed.entries, loadSpawnCatalog(undefined, ACTIVITY_ENV).entries, { TASK: 'T6', slug: 'epica' });
  assert.deepEqual(r.modelSetting, { model: 'fable', effort: 'medium' });
  assert.equal(r.title, 'orchestrator epica');
  assert.equal(r.prompt, '/loom-works:orchestrate-perimeter T6 a modo mio');
  assert.deepEqual([...r.overridden].sort(), ['model', 'prompt', 'title']);
});

test('attività senza valori → si cade su FALLBACK_SETTING', () => {
  const r = resolveSpawn(spawnAction('preflight')!, NONE, CATALOG, { TASK: 'T42', slug: 'x' });
  assert.deepEqual(r.modelSetting, FALLBACK_SETTING);
});

test('catalogo dati assente: nessun prompt inventato dal deck', () => {
  // Un default scritto nel deck sarebbe la copia del catalogo che il file dati
  // esiste per non avere, e divergerebbe in silenzio.
  const r = resolveSpawn(spawnAction('checkpoint')!, NONE, new Map(), { TASK: 'T1', slug: 'x' });
  assert.equal(r.prompt, '');
  assert.deepEqual(r.modelSetting, FALLBACK_SETTING);
});

test('l’override vince su entrambe le sorgenti di default, cella per cella', () => {
  const ov = entries([['run', { model: 'haiku', prompt: 'fai {TASK} a modo mio' }]]);
  const r = resolveSpawn(spawnAction('run')!, ov, CATALOG, { TASK: 'T42', slug: 'la mia task' });
  assert.deepEqual(r.modelSetting, highSetting('haiku'));
  assert.equal(r.prompt, 'fai T42 a modo mio');
  // Il titolo non è stato toccato: resta il default, e la riga lo sa.
  assert.equal(r.title, '🚀 la mia task');
  assert.deepEqual([...r.overridden].sort(), ['model', 'prompt']);
});

test('un override a vuoto è onorato: nessun titolo, nessun prompt', () => {
  const ov = entries([['run', { title: '', prompt: '' }]]);
  const r = resolveSpawn(spawnAction('run')!, ov, CATALOG, { TASK: 'T42', slug: 'la mia task' });
  assert.equal(r.title, null, 'titolo a vuoto = nessuna nota');
  assert.equal(r.prompt, '', 'prompt a vuoto = nessun prompt, non il default');
});

test('un buco senza valore spegne il titolo invece di lasciare il solo prefisso', () => {
  // `📐` da solo sarebbe uguale per ogni task: peggio di nessun titolo.
  const r = resolveSpawn(spawnAction('preflight')!, NONE, CATALOG, { TASK: 'T42', slug: '' });
  assert.equal(r.title, null);
});

test('il titolo si riduce DOPO l’interpolazione: i buchi portano dentro l’alfabeto sporco', () => {
  const r = resolveSpawn(spawnAction('run')!, NONE, CATALOG, { TASK: 'T42', slug: 'runtime/reference.md' });
  assert.equal(r.title, '🚀 runtimereferencemd');
});

test('la nuda non ha un titolo da risolvere', () => {
  const r = resolveSpawn(spawnAction('bare')!, NONE, CATALOG, {});
  assert.equal(r.title, null);
  assert.equal(r.prompt, '');
  assert.deepEqual(r.modelSetting, highSetting('claude-opus-5-6'));
});

test('ogni azione prende modello ed effort dalla propria attività', () => {
  const real = loadSpawnCatalog(undefined, ACTIVITY_ENV).entries;
  const settingOf = (id: SpawnActionId) => modelLabel(resolveSpawn(spawnAction(id)!, NONE, real).modelSetting);
  for (const id of ['recap', 'recap-task', 'recap-epic', 'checkpoint'] as const) {
    assert.equal(settingOf(id), 'claude-sonnet-5-6 medium', id);
  }
  for (const id of ['none', 'bare', 'preflight', 'run'] as const) assert.equal(settingOf(id), 'claude-opus-5-6 high', id);
  assert.equal(
    resolveSpawn(spawnAction('none')!, NONE, real, { TASK: 'T42', slug: 'x' }).prompt,
    '',
    'open resta senza prompt',
  );
});
