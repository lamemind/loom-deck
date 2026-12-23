import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DLV_REASON, dlvGate, parseDeliverables, runSetting, withNextRun } from '../src/deliverables.js';
import { nextRunNumbers, parseRunPlan } from '../src/run-plan.js';
import { highSetting } from './activity-fixture.js';
import { plannedTask } from './run-plan-fixture.js';

const DEFAULTS = highSetting('default-model');
const planOf = (text: string) => parseRunPlan(text, parseDeliverables(text));

test('the runs are in the order of the rows, and the next one is the first with an open deliverable', () => {
  const text = plannedTask(['| 1 | DLV1, DLV2 | opus | max |', '| 4 | DLV3 | claude-opus-5-6 |  |', '| 2 | DLV4, DLV7 | | low |']);
  const plan = planOf(text)!;
  assert.equal(plan.problem, null);
  assert.deepEqual(plan.runs[1], { runNumber: 4, dlvNumbers: [3], setting: { model: 'claude-opus-5-6' } });
  assert.deepEqual(nextRunNumbers(plan, parseDeliverables(text)), [3]);
  assert.deepEqual(runSetting(text, undefined, DEFAULTS), { model: 'claude-opus-5-6', effort: 'high' });
  assert.deepEqual(runSetting(text, [7], DEFAULTS), { model: 'default-model', effort: 'low' });
});

test('a section without rows, or no section, is no plan', () => {
  assert.equal(planOf(plannedTask([])), null);
  assert.equal(planOf('## Deliverables Checklist\n- [ ] DLV1 · uno\n'), null);
  assert.equal(parseRunPlan(null, []), null);
  assert.deepEqual(runSetting(plannedTask([]), [3], DEFAULTS), DEFAULTS);
});

test('a scope over two runs: the highest effort with one model, a problem with two', () => {
  const sameModel = plannedTask(['| 1 | DLV3 | opus | medium |', '| 2 | DLV4, DLV7 | opus | xhigh |']);
  assert.deepEqual(runSetting(sameModel, [3, 7], DEFAULTS), { model: 'opus', effort: 'xhigh' });
  const emptyCell = plannedTask(['| 1 | DLV3 | opus | medium |', '| 2 | DLV4, DLV7 | | |']);
  assert.deepEqual(runSetting(emptyCell, [3, 7], highSetting('opus')), highSetting('opus'));
  const twoModels = runSetting(emptyCell, [3, 7], DEFAULTS);
  assert.ok('problem' in twoModels);
  assert.match(twoModels.problem, /run 1: opus, run 2: default-model/);
});

test('the defaults of the action run take the values of the next run, and keep the rest', () => {
  const action = { title: 't', modelSetting: DEFAULTS };
  assert.deepEqual(withNextRun(action, plannedTask(['| 1 | DLV3, DLV4, DLV7 | opus | low |'])), {
    title: 't', modelSetting: { model: 'opus', effort: 'low' },
  });
  assert.deepEqual(withNextRun(action, null).modelSetting, DEFAULTS);
});

test('a plan that run-task refuses is a warning in the detail', () => {
  const text = plannedTask(['| 1 | DLV3 | opus | low |']);
  assert.deepEqual(dlvGate('T1', text, parseDeliverables(text), false), { kind: 'warn', reason: DLV_REASON.brokenPlan });
});
