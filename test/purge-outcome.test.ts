// T250/T266 — l'esito di `CANC` a potatura finita. Il deck non legge il
// materiale 💎 di `## Materiale` né misura i file non tracciati: le task che
// restano le scopre dall'esito, cioè dalla riga di `tasks.md` che resta e dalle
// righe finali di `clean-tasks.sh`, che le nominano col motivo. La riga di stato
// deve portare tutte e due le cose: una task rimasta che sparisse in un «✔» o in
// un «⚠» muto sarebbe un'eliminazione dichiarata che non è avvenuta.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { purgeOutcomeNote } from '../src/task-ops.js';

const MIXED = {
  exit: 3,
  stdout:
    '-> completato: 1 task purgate, 0 righe orfane riconciliate\n' +
    '-> rifiutate: T07 — materiale 💎 nella folder\n' +
    '-> rimaste: T09 — file ignorati o non tracciati nella folder\n',
  stderr: '',
};

test('le task rimaste restano nominate, col motivo dello script', () => {
  const note = purgeOutcomeNote(['T07', 'T08', 'T09'], ['T07', 'T09'], MIXED);
  assert.match(note, /^⚠ 1\/3 eliminate · restano T07 T09 · 💎 T07 · non tracciati T09$/);
  assert.doesNotMatch(note, /✔/);
});

test('un CANC su una sola task con file non tracciati non dichiara nessuna eliminazione', () => {
  const run = { exit: 4, stdout: '-> rimaste: T09 — file ignorati o non tracciati nella folder\n', stderr: '' };
  assert.equal(purgeOutcomeNote(['T09'], ['T09'], run), '⚠ 0/1 eliminate · restano T09 · non tracciati T09');
});

test('tutte eliminate: ✔ e il push che manca', () => {
  assert.equal(
    purgeOutcomeNote(['T07', 'T08'], [], { exit: 0, stdout: '', stderr: '' }),
    '✔ 2 task eliminate · commit locali, nessun push',
  );
});

test('uno script fallito nomina la prima riga dello stderr, o l\'exit', () => {
  const failed = { exit: 1, stdout: '', stderr: '\nERROR: tasks.md non trovato: /p/docs/tasks.md\naltro\n' };
  assert.match(purgeOutcomeNote(['T07'], ['T07'], failed), /restano T07 · ERROR: tasks\.md non trovato/);
  assert.match(purgeOutcomeNote(['T07'], ['T07'], { exit: 1, stdout: '', stderr: '' }), /restano T07 · clean-tasks\.sh exit 1$/);
});

test('la riga di stato resta una riga sola, tagliata', () => {
  const long = { exit: 1, stdout: '', stderr: `ERROR: ${'x'.repeat(200)}\n` };
  const note = purgeOutcomeNote(['T07'], ['T07'], long);
  assert.doesNotMatch(note, /\n/);
  assert.match(note, /…$/);
});
