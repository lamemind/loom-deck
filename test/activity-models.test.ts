import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FALLBACK_SETTING,
  familyIndex,
  firstSetting,
  loadActivitySettings,
  modelLabel,
  modelOfButton,
  readSetting,
} from '../src/activity-models.js';
import { ACTIVITY_ENV } from './activity-fixture.js';

function withUserFile(content: unknown) {
  const filePath = join(mkdtempSync(join(tmpdir(), 'loom-user-')), 'loom-works-user.json');
  writeFileSync(filePath, typeof content === 'string' ? content : JSON.stringify(content));
  return loadActivitySettings({ ...ACTIVITY_ENV, LOOM_DECK_USER_FILE: filePath });
}

test('precedenza: per ciascuno dei due valori vince il primo dei cinque livelli che lo dichiara', () => {
  const levels = ['launch', 'run-plan', 'project', 'user', 'default'].map((model) => ({ model, effort: 'low' as const }));
  for (let first = 0; first < levels.length; first++) {
    const present = levels.map((level, place) => (place < first ? {} : level));
    assert.equal(firstSetting(...present).model, levels[first]!.model);
  }
  assert.deepEqual(firstSetting({ effort: 'max' }, null, { model: 'opus' }, undefined, levels[4]), { model: 'opus', effort: 'max' });
  assert.deepEqual(firstSetting(), FALLBACK_SETTING);
});

test('file utente assente: i default della dichiarazione, senza avvisi', () => {
  const { settings, warnings } = loadActivitySettings(ACTIVITY_ENV);
  assert.deepEqual(warnings, []);
  assert.deepEqual(settings.get('preflight'), { model: 'claude-opus-5-6', effort: 'high' });
  assert.deepEqual(settings.get('run-mechanical'), { model: 'claude-sonnet-5-6', effort: 'medium' });
});

test('file utente: un valore solo lascia l’altro al default, e un id sconosciuto è valido', () => {
  const { settings, warnings } = withUserFile({
    altro: 1,
    activities: {
      'loom-works': { preflight: { effort: 'max' }, chat: { model: 'claude-opus-9' } },
      'loom-architect': { triage: { model: 'haiku' } },
    },
  });
  assert.deepEqual(warnings, []);
  assert.deepEqual(settings.get('preflight'), { model: 'claude-opus-5-6', effort: 'max' });
  assert.deepEqual(settings.get('chat'), { model: 'claude-opus-9', effort: 'high' });
  assert.deepEqual(settings.get('orchestrator'), { model: 'claude-opus-5-6', effort: 'medium' });
});

test('file utente: un valore non valido cade da solo con un avviso, e così un file che non è JSON', () => {
  const partial = withUserFile({ activities: { 'loom-works': { preflight: { model: '--resume', effort: 'low' }, chat: 7 } } });
  assert.deepEqual(partial.settings.get('preflight'), { model: 'claude-opus-5-6', effort: 'low' });
  assert.equal(partial.warnings.length, 1);
  assert.match(partial.warnings[0]!, /loom-works\.preflight: modello non valido, ignorato: "--resume"/);
  const broken = withUserFile('{ "activities": ');
  assert.deepEqual(broken.settings.get('preflight'), { model: 'claude-opus-5-6', effort: 'high' });
  assert.match(broken.warnings.join(), /illeggibile, ignorato/);
  assert.match(withUserFile([]).warnings.join(), /non è un oggetto JSON/);
});

test('dichiarazione assente: nessun valore, e un avviso che nomina il ripiego', () => {
  const { settings, warnings } = loadActivitySettings({ ...ACTIVITY_ENV, LOOM_DECK_ACTIVITIES: '/non/esiste' });
  assert.equal(settings.size, 0);
  assert.match(warnings.join(), /ogni conversazione nuova parte con opus medium/);
});

test('un id con il fornitore o con la finestra di contesto è valido', () => {
  const warnings: string[] = [];
  for (const model of ['us.anthropic.claude-opus-5-6-v1:0', 'claude-opus-5-6[1m]', 'opus']) {
    assert.deepEqual(readSetting({ model }, 'test', warnings), { model });
  }
  assert.deepEqual(warnings, []);
  for (const model of ['', '-p', 'a b', 'a;b', '$(x)']) assert.deepEqual(readSetting({ model }, 'test', warnings), {});
  assert.equal(warnings.length, 5);
});

test('i pulsanti: la famiglia in uso conserva la versione, le altre passano l’alias', () => {
  assert.deepEqual([0, 1, 2, 3].map((place) => modelOfButton(place, 'claude-opus-5-6')), ['fable', 'claude-opus-5-6', 'sonnet', 'haiku']);
  assert.equal(familyIndex('claude-3-5-sonnet-20241022'), 2);
  assert.equal(familyIndex('modello-ignoto'), -1);
});

test('modelLabel: uno stato di una versione precedente non ha l’effort', () => {
  assert.equal(modelLabel({ model: 'opus' }), 'opus');
  assert.equal(modelLabel({ model: 'claude-opus-5-6', effort: 'high' }), 'claude-opus-5-6 high');
});
