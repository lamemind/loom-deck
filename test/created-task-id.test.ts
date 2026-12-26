import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createdTaskId } from '../src/task-ops.js';

const beforeIds = new Set(['T1', 'T2']);

test('createdTaskId: a single new task is the created one', () => {
  assert.equal(createdTaskId(beforeIds, [{ id: 'T3' }, { id: 'T2' }, { id: 'T1' }]), 'T3');
});

test('createdTaskId: two new tasks do not identify the created one', () => {
  assert.equal(createdTaskId(beforeIds, [{ id: 'T4' }, { id: 'T3' }, { id: 'T2' }, { id: 'T1' }]), null);
});

test('createdTaskId: no new task', () => {
  assert.equal(createdTaskId(beforeIds, [{ id: 'T2' }, { id: 'T1' }]), null);
});
