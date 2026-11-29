// T266 — il giro periodico della potatura (`purge-round.ts`).
//
// I casi dell'AC del giro: con `purgeDays` e soglia N il giro parte al più una
// volta al giorno per progetto (la voce ha una scadenza di un giorno, misurata
// dal record su disco), passa allo script solo `--days N` e lascia allo script
// la selezione delle task chiuse da almeno N giorni, passa sempre
// `--ignored-files skip` e mai `keep` né `purge`, e non parte quando una
// sessione del progetto è in un turno. Più la guardia sullo stato di git, e lo
// script vero eseguito con la riga di comando della voce.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchDue, type LaunchRecord } from '../src/launch-run.js';
import { loadPurgeDays, parsePurgeDays } from '../src/config.js';
import { resetPluginCache } from '../src/plugin-cache.js';
import { gitBash } from '../src/git-bash.js';
import {
  gitStateBlocker,
  purgeArgs,
  purgeBlocker,
  purgeCommandLine,
  purgeRoundEntry,
  purgeRoundFor,
  purgeRoundNotice,
  purgeRoundSummary,
  readGitHead,
  sessionsBlocker,
  tasksMdDirty,
  PURGE_INTERVAL_MS,
  PURGE_SCRIPT,
  PURGE_SLUG,
} from '../src/purge-round.js';
import { fakeProject, git, PLUGIN_SRC, scriptSkip, untracked, withPluginCache } from './purge-kit.js';

const HOUR = 60 * 60 * 1000;

// ── la chiave ───────────────────────────────────────────────────────────────

test('purgeDays: intero positivo, altrimenti giro spento', () => {
  assert.equal(parsePurgeDays({ purgeDays: 60 }), 60);
  for (const v of [0, -3, 1.5, '60', null, true]) assert.equal(parsePurgeDays({ purgeDays: v }), null, String(v));
  assert.equal(parsePurgeDays({}), null);
  assert.equal(parsePurgeDays(null), null);
});

test('loadPurgeDays legge il file di progetto; senza file o senza chiave il giro è spento', () => {
  const root = mkdtempSync(join(tmpdir(), 'deck-purgedays-'));
  assert.equal(loadPurgeDays(root), null);
  mkdirSync(join(root, '.claude'));
  writeFileSync(join(root, '.claude', 'loom-works.json'), JSON.stringify({ id: 'x', archivableDays: 30 }));
  assert.equal(loadPurgeDays(root), null, 'archivableDays non accende il giro');
  writeFileSync(join(root, '.claude', 'loom-works.json'), JSON.stringify({ id: 'x', purgeDays: 45 }));
  assert.equal(loadPurgeDays(root), 45);
});

// ── la voce ─────────────────────────────────────────────────────────────────

test('purgeArgs passa la soglia e il modo skip, mai keep né purge', () => {
  const args = purgeArgs(60);
  assert.deepEqual(args, ['--days', '60', '--apply', '--ignored-files', 'skip']);
  assert.ok(!args.includes('keep') && !args.includes('purge'));
});

test('la voce del giro: esito, scadenza di un giorno, fuori dalla riga launch, fuori dal file', () => {
  const e = purgeRoundEntry('/cache/99.0.0/scripts/task/cleanup-done-tasks.sh', '/p/progetto', 60, 'linux');
  assert.equal(e.capture, true);
  assert.equal(e.every, '1d');
  assert.equal(e.intervalMs, 24 * HOUR);
  assert.equal(e.header, false);
  assert.equal(e.startup, false);
  assert.equal(e.slug, PURGE_SLUG);
  assert.equal(e.builtin, 'purge');
  assert.equal(e.index, undefined, 'una voce con index verrebbe scritta nel file da `w`');
  assert.equal(e.windows, null);
  assert.equal(
    e.command,
    'PROJECT_ROOT=/p/progetto /cache/99.0.0/scripts/task/cleanup-done-tasks.sh --days 60 --apply --ignored-files skip',
  );
});

test('su Windows la voce porta il comando nel campo windows, con le barre /', () => {
  const e = purgeRoundEntry('C:\\Users\\u\\cache\\cleanup-done-tasks.sh', 'C:\\work\\p q', 30, 'win32');
  assert.equal(e.command, null);
  assert.equal(
    e.windows,
    "PROJECT_ROOT='C:/work/p q' C:/Users/u/cache/cleanup-done-tasks.sh --days 30 --apply --ignored-files skip",
  );
});

test('il giro parte al più una volta al giorno: la scadenza si misura dall\'ultimo giro sul disco', () => {
  const now = Date.now();
  const ended = (ago: number): LaunchRecord => ({
    pid: null,
    procStart: null,
    startedAt: now - ago - 1000,
    endedAt: now - ago,
    exit: 0,
    origin: 'every',
    lastOutcome: null,
  });
  assert.equal(launchDue(null, PURGE_INTERVAL_MS, now), true, 'mai girato: dovuto');
  assert.equal(launchDue(ended(23 * HOUR), PURGE_INTERVAL_MS, now), false);
  assert.equal(launchDue(ended(25 * HOUR), PURGE_INTERVAL_MS, now), true);
});

test('purgeRoundFor: spento senza purgeDays, avviso senza plugin, voce con entrambi', async () => {
  const off = fakeProject([]);
  assert.deepEqual(purgeRoundFor(off), { entry: null, warning: null });

  const on = fakeProject([], { purgeDays: 60 });
  const prev = process.env.LOOM_DECK_PLUGIN_CACHE_ROOT;
  process.env.LOOM_DECK_PLUGIN_CACHE_ROOT = mkdtempSync(join(tmpdir(), 'deck-cache-vuota-'));
  resetPluginCache();
  try {
    const missing = purgeRoundFor(on);
    assert.equal(missing.entry, null);
    assert.match(missing.warning ?? '', /purgeDays=60: plugin loom-works non trovato/);
  } finally {
    if (prev === undefined) delete process.env.LOOM_DECK_PLUGIN_CACHE_ROOT;
    else process.env.LOOM_DECK_PLUGIN_CACHE_ROOT = prev;
    resetPluginCache();
  }

  await withPluginCache(() => {
    const round = purgeRoundFor(on, 'linux');
    assert.equal(round.warning, null);
    assert.match(round.entry?.command ?? '', /cleanup-done-tasks\.sh --days 60 --apply --ignored-files skip$/);
  });
});

// ── la guardia ──────────────────────────────────────────────────────────────

test('una sessione in un turno ferma il giro, una ferma no', () => {
  assert.equal(sessionsBlocker([]), null);
  assert.equal(sessionsBlocker([{ sessionId: 'aaaaaaaa-1', state: 'idle' }]), null);
  assert.match(
    sessionsBlocker([
      { sessionId: 'aaaaaaaa-1', state: 'idle' },
      { sessionId: 'bbbbbbbb-2', state: 'busy' },
    ]) ?? '',
    /^sessione bbbbbbbb in un turno \(busy\)$/,
  );
  // Un turno fermo su una domanda riparte appena riceve la risposta, e uno stato
  // che il deck non conosce non vale ferma: si ammette solo `idle`.
  assert.match(sessionsBlocker([{ sessionId: 'cccccccc', state: 'waiting' }]) ?? '', /in un turno \(waiting\)/);
  assert.match(sessionsBlocker([{ sessionId: 'dddddddd', state: '' }]) ?? '', /stato ignoto/);
  assert.match(
    sessionsBlocker([
      { sessionId: 'aaaaaaaa', state: 'busy' },
      { sessionId: 'bbbbbbbb', state: 'busy' },
    ]) ?? '',
    / e altre 1$/,
  );
});

test('gitStateBlocker: branch di default, HEAD staccata, operazione in corso', () => {
  const ok = { branch: 'main', defaultBranch: 'main', inProgress: null, repo: true };
  assert.equal(gitStateBlocker(ok), null);
  assert.match(gitStateBlocker({ ...ok, branch: 'feat/x' }) ?? '', /HEAD su feat\/x, non sul branch di default main/);
  assert.match(gitStateBlocker({ ...ok, branch: null }) ?? '', /HEAD staccata/);
  assert.match(gitStateBlocker({ ...ok, defaultBranch: null }) ?? '', /non determinabile/);
  assert.match(gitStateBlocker({ ...ok, inProgress: 'rebase' }) ?? '', /^rebase in corso$/);
  assert.match(gitStateBlocker({ ...ok, repo: false }) ?? '', /nessun repo/);
});

test('readGitHead legge branch, default e operazioni in corso dal filesystem', () => {
  const root = fakeProject([{ id: 'T01', doneDaysAgo: 100 }]);
  assert.deepEqual(readGitHead(root), { branch: 'main', defaultBranch: 'main', inProgress: null, repo: true });

  git(root, 'checkout', '-q', '-b', 'feat/x');
  assert.equal(readGitHead(root).branch, 'feat/x');
  assert.equal(readGitHead(root).defaultBranch, 'main');

  // origin/HEAD vince sul ripiego main/master.
  git(root, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
  git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
  assert.equal(readGitHead(root).defaultBranch, 'develop');

  git(root, 'checkout', '-q', '--detach');
  assert.equal(readGitHead(root).branch, null);

  writeFileSync(join(root, '.git', 'MERGE_HEAD'), 'x\n');
  assert.equal(readGitHead(root).inProgress, 'merge');
  rmSync(join(root, '.git', 'MERGE_HEAD'));
  mkdirSync(join(root, '.git', 'rebase-merge'));
  assert.equal(readGitHead(root).inProgress, 'rebase');

  assert.equal(readGitHead(mkdtempSync(join(tmpdir(), 'deck-norepo-'))).repo, false);
});

test('readGitHead su un worktree secondario: HEAD del worktree, ref della cartella comune', () => {
  const root = fakeProject([{ id: 'T01', doneDaysAgo: 100 }]);
  const wt = join(mkdtempSync(join(tmpdir(), 'deck-wt-')), 'wt');
  git(root, 'worktree', 'add', '-q', '-b', 'altro', wt);
  assert.deepEqual(readGitHead(wt), { branch: 'altro', defaultBranch: 'main', inProgress: null, repo: true });
});

test('tasksMdDirty vede una modifica non committata, nell\'indice o nel working tree', () => {
  const root = fakeProject([{ id: 'T01', doneDaysAgo: 100 }]);
  assert.equal(tasksMdDirty(root, 'docs/tasks.md'), false);
  writeFileSync(join(root, 'docs', 'tasks.md'), '# cambiato\n');
  assert.equal(tasksMdDirty(root, 'docs/tasks.md'), true);
  git(root, 'add', 'docs/tasks.md');
  assert.equal(tasksMdDirty(root, 'docs/tasks.md'), true);
  assert.equal(tasksMdDirty(mkdtempSync(join(tmpdir(), 'deck-norepo-')), 'docs/tasks.md'), null);
});

test('purgeBlocker: le letture si fermano alla prima che blocca', () => {
  const root = fakeProject([{ id: 'T01', doneDaysAgo: 100 }]);
  assert.equal(purgeBlocker(root, [{ sessionId: 'aaaaaaaa', state: 'idle' }]), null);
  assert.match(purgeBlocker(root, [{ sessionId: 'aaaaaaaa', state: 'busy' }]) ?? '', /in un turno/);
  writeFileSync(join(root, 'docs', 'tasks.md'), '# riga di un\'altra sessione\n');
  assert.match(purgeBlocker(root, []) ?? '', /^docs\/tasks\.md ha modifiche non committate$/);
  git(root, 'checkout', '-q', '-b', 'feat/x');
  assert.match(purgeBlocker(root, []) ?? '', /non sul branch di default/);
});

// ── l'esito ─────────────────────────────────────────────────────────────────

test('il riassunto e la notifica nominano le task rimaste, non un fallimento', () => {
  const log = '-> rifiutate: T01 — materiale 💎 nella folder\n-> rimaste: T03 — file ignorati o non tracciati nella folder\n';
  assert.equal(purgeRoundSummary(log), '💎 T01 · non tracciati T03');
  assert.equal(purgeRoundSummary('-> completato: 2 task purgate\n'), null);
  assert.equal(purgeRoundSummary(null), null);
  assert.equal(purgeRoundNotice(3, log), 'restano 💎 T01 · non tracciati T03');
  assert.equal(purgeRoundNotice(0, ''), 'potatura fatta');
  assert.equal(purgeRoundNotice(1, 'ERROR'), 'fallita (exit 1)');
});

// ── lo script vero con la riga di comando della voce ─────────────────────────

function runLine(line: string, cwd: string): { exit: number; out: string } {
  const bash = process.platform === 'win32' ? gitBash() ?? 'bash' : 'bash';
  try {
    const out = execFileSync(bash, ['-c', line], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    return { exit: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { exit: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

test(
  'la riga del giro esegue lo script vero: pota le chiuse da almeno N giorni, lascia le recenti, le aperte e le sporche',
  { skip: scriptSkip(PURGE_SCRIPT) },
  async () => {
    await withPluginCache((decoy) => {
      const root = fakeProject([
        { id: 'T01', doneDaysAgo: 100, folder: '.26-01-01-vecchia' },
        { id: 'T02', doneDaysAgo: 10 },
        { id: 'T03', doneDaysAgo: null },
        { id: 'T04', doneDaysAgo: 100, folder: '.26-01-01-sporca' },
      ]);
      untracked(root, '.26-01-01-sporca/note.txt');
      const script = join(PLUGIN_SRC, PURGE_SCRIPT);
      const { exit, out } = runLine(purgeCommandLine(script, root, 60), root);
      assert.equal(exit, 4, out);
      assert.equal(existsSync(join(root, 'docs', 'tasks', 'T01-x.md')), false, 'T01, chiusa da 100 giorni, doveva partire');
      assert.equal(existsSync(join(root, '.26-01-01-vecchia')), false);
      assert.equal(existsSync(join(root, 'docs', 'tasks', 'T02-x.md')), true, 'T02, chiusa da 10 giorni, doveva restare');
      assert.equal(existsSync(join(root, 'docs', 'tasks', 'T03-x.md')), true, 'T03, aperta, doveva restare');
      assert.equal(existsSync(join(root, 'docs', 'tasks', 'T04-x.md')), true, 'T04, con file non tracciati, doveva restare');
      assert.equal(purgeRoundSummary(out), 'non tracciati T04');
      assert.equal(existsSync(join(decoy, 'docs')), false, 'lo script ha lavorato sull\'esca');
    });
  },
);
