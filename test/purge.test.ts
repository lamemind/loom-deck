// T266 — il CANC esegue `clean-tasks.sh` del plugin col modo `skip`, e legge
// dall'esito quali task sono rimaste e perché.
//
// Il deck non misura più i file non tracciati prima della potatura: lo script
// lascia intera la task con la folder sporca, pota le altre e la nomina nelle
// righe finali. Il test esegue lo script vero, dal sorgente del plugin
// attraverso una cache finta, su un progetto finto.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLEAN_SCRIPT,
  cleanTasksArgs,
  parsePurgeLines,
  purgeLinesText,
  runCleanTasks,
  type CleanRun,
} from '../src/purge.js';
import { fakeProject, git, scriptSkip, untracked, withPluginCache } from './purge-kit.js';

test('cleanTasksArgs passa il bersaglio intero col modo skip, mai keep né purge', () => {
  const args = cleanTasksArgs(['T31', 'T40']);
  assert.deepEqual(args, ['--apply', '--ignored-files', 'skip', 'T31', 'T40']);
  assert.ok(!args.includes('keep') && !args.includes('purge'));
});

test('parsePurgeLines legge le rifiutate per 💎 e le rimaste per i file non tracciati', () => {
  const out = [
    '--- purge T02 ---',
    '-> commit: chore(tasks): purge T02',
    '',
    '-> completato: 1 task purgate, 0 righe orfane riconciliate',
    '-> rifiutate: T01, T05 — materiale 💎 nella folder',
    '-> rimaste: T03 — file ignorati o non tracciati nella folder',
  ].join('\n');
  assert.deepEqual(parsePurgeLines(out), { refused: ['T01', 'T05'], untracked: ['T03'] });
});

test('parsePurgeLines regge il CRLF e ignora le righe che citano gli stessi prefissi altrove', () => {
  const out = '-> rimaste: T03 — file ignorati o non tracciati nella folder\r\n   -> rifiutate: T09 — no\r\n';
  assert.deepEqual(parsePurgeLines(out), { refused: [], untracked: ['T03'] });
  assert.deepEqual(parsePurgeLines('-> completato: 2 task purgate'), { refused: [], untracked: [] });
});

test('purgeLinesText mette in una riga le task rimaste col motivo', () => {
  assert.equal(purgeLinesText({ refused: ['T01'], untracked: ['T03', 'T04'] }), '💎 T01 · non tracciati T03 T04');
  assert.equal(purgeLinesText({ refused: [], untracked: [] }), '');
});

test(
  'il CANC esegue il vero clean-tasks.sh: la task con file non tracciati resta, l\'altra parte, sul progetto del deck e non su PROJECT_ROOT ereditato',
  { skip: scriptSkip(CLEAN_SCRIPT) },
  async () => {
    await withPluginCache(async (decoy) => {
      const root = fakeProject([
        { id: 'T01', doneDaysAgo: 100, folder: '.26-01-01-sporca' },
        { id: 'T02', doneDaysAgo: 100, folder: '.26-01-01-pulita' },
      ]);
      untracked(root, '.26-01-01-sporca/note.txt');
      const run = await new Promise<CleanRun>((resolve, reject) => {
        const child = runCleanTasks(['T01', 'T02'], root, resolve, reject);
        assert.ok(child, 'lo script non è stato trovato nella cache finta');
      });
      assert.equal(run.exit, 4, run.stdout + run.stderr);
      assert.deepEqual(parsePurgeLines(run.stdout), { refused: [], untracked: ['T01'] });
      assert.ok(existsSync(join(root, 'docs', 'tasks', 'T01-x.md')), 'T01 doveva restare intera');
      assert.ok(existsSync(join(root, '.26-01-01-sporca', 'note.txt')), 'il file non tracciato doveva restare');
      assert.ok(!existsSync(join(root, 'docs', 'tasks', 'T02-x.md')), 'T02 doveva partire');
      assert.ok(!existsSync(join(root, '.26-01-01-pulita')), 'la folder di T02 doveva partire');
      assert.match(git(root, 'log', '-1', '--format=%s'), /^chore\(tasks\): purge T02 /);
      assert.equal(existsSync(join(decoy, 'docs')), false, 'lo script ha lavorato sull\'esca');
    });
  },
);
