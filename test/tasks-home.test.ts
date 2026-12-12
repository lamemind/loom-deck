// La sede delle task del deck: `tasks/0-tasks.md` quando il file esiste,
// altrimenti `docs/tasks.md`, la stessa cascata del plugin.
//
// Il caso che la regola esclude è una cartella `tasks/` di codice, senza la
// lista: lì il deck resta su `docs/`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTasks, resolveTasksHome } from '../src/tasks.js';

const TABLE = '# Tasks\n\n## Tasks Overview\n\n| ID | Pri | Prog | Task |\n| --- | --- | --- | --- |\n| T1 | ⚡ | 🔵 | %s |\n';

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'loom-deck-tasks-home-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

test('con tasks/0-tasks.md il deck legge la lista e i task file in tasks/', () => {
  const root = project({ 'tasks/0-tasks.md': TABLE.replace('%s', 'nuova'), 'docs/tasks.md': TABLE.replace('%s', 'vecchia') });
  try {
    const home = resolveTasksHome(root);
    assert.deepEqual(home, { tasksPath: join(root, 'tasks', '0-tasks.md'), tasksDir: join(root, 'tasks'), listRel: 'tasks/0-tasks.md' });
    assert.equal(loadTasks(home.tasksPath)[0]?.desc, 'nuova');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('senza tasks/0-tasks.md il deck legge docs/tasks.md, anche con una cartella tasks/ di codice', () => {
  const layouts: Record<string, string>[] = [
    { 'docs/tasks.md': TABLE.replace('%s', 'vecchia') },
    { 'docs/tasks.md': TABLE.replace('%s', 'vecchia'), 'tasks/build.ts': '' },
  ];
  for (const files of layouts) {
    const root = project(files);
    try {
      const home = resolveTasksHome(root);
      assert.deepEqual(home, { tasksPath: join(root, 'docs', 'tasks.md'), tasksDir: join(root, 'docs', 'tasks'), listRel: 'docs/tasks.md' });
      assert.equal(loadTasks(home.tasksPath)[0]?.desc, 'vecchia');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('un progetto senza nessuna lista ricade su docs/, come il plugin', () => {
  const root = project({});
  try {
    assert.equal(resolveTasksHome(root).listRel, 'docs/tasks.md');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
