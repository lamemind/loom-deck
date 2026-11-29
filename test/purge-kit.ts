// T266 — il kit dei test che eseguono gli script di potatura veri del plugin:
// un progetto finto con task chiuse, e la cache finta del plugin che punta al
// sorgente del submodule fratello.
//
// Non è un file di test (`*.test.ts`): il runner non lo esegue, lo importano.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitBash } from '../src/git-bash.js';
import { resetPluginCache } from '../src/plugin-cache.js';

export const PLUGIN_SRC = fileURLToPath(new URL('../../loom-works-plugin/', import.meta.url));

/** Il motivo per cui un test sullo script vero non gira qui, o `false`. */
export function scriptSkip(script: string): string | false {
  if (!existsSync(join(PLUGIN_SRC, script))) {
    return 'sorgente del plugin assente accanto al deck: il deck è clonato da solo';
  }
  if (process.platform === 'win32' && !gitBash()) return 'bash di Git non trovato su questa macchina';
  return false;
}

export const GIT_ENV = {
  GIT_AUTHOR_NAME: 'bench',
  GIT_AUTHOR_EMAIL: 'bench@loom',
  GIT_COMMITTER_NAME: 'bench',
  GIT_COMMITTER_EMAIL: 'bench@loom',
};

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, windowsHide: true });
}

/** `YYYY-MM-DD` di `days` giorni fa, in ora locale come `date -d` dello script. */
export function daysAgo(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export interface FakeTask {
  id: string;
  /** Chiusa da tanti giorni; `null` = aperta. */
  doneDaysAgo: number | null;
  /** Il campo `Folder`, senza `./`; vuoto = nessuna folder. */
  folder?: string;
}

/**
 * Un progetto con `docs/tasks.md`, i task file e le folder (un file tracciato
 * ciascuna), committato su `main`. `extra` entra nel file di progetto.
 */
export function fakeProject(tasks: readonly FakeTask[], extra: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'deck-purge-'));
  mkdirSync(join(root, '.claude'));
  mkdirSync(join(root, 'docs', 'tasks'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeFileSync(
    join(root, '.claude', 'loom-works.json'),
    JSON.stringify({ id: 'bench', emoji: '🧪', name: 'bench', docsRoot: 'docs', ...extra }) + '\n',
  );
  let md = '# Tasks\n\n## Tasks Overview\n\n| ID  | Pri | Prog | Task |\n| --- | --- | ---- | ---- |\n';
  for (const t of tasks) {
    md += `| ${t.id} | ⚡ | ${t.doneDaysAgo === null ? '🔵' : '✔️'} | ${t.id} |\n`;
    const progress = t.doneDaysAgo === null ? '🔵 Todo' : `✔️ Done at ${daysAgo(t.doneDaysAgo)}`;
    writeFileSync(
      join(root, 'docs', 'tasks', `${t.id}-x.md`),
      `# Task: ${t.id}\n\n- **ID**: ${t.id}\n- **Folder**: ${t.folder ? `./${t.folder}` : ''}\n- **Progress**: ${progress}\n`,
    );
    if (t.folder) {
      mkdirSync(join(root, t.folder), { recursive: true });
      writeFileSync(join(root, t.folder, 'a.md'), `${t.id}\n`);
    }
  }
  writeFileSync(join(root, 'docs', 'tasks.md'), md + '\n## Execution Plan\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'fixture');
  return root;
}

/** Un file non tracciato in una folder del progetto. */
export function untracked(root: string, rel: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), 'non tracciato\n');
}

/**
 * La cache finta del plugin (una versione, giunzione al sorgente), un
 * `PROJECT_ROOT` ereditato che punta a un'esca e l'identità git: `fn` gira con
 * tutto questo nell'env, che dopo torna com'era.
 */
export async function withPluginCache<T>(fn: (decoy: string) => Promise<T> | T): Promise<T> {
  const base = mkdtempSync(join(tmpdir(), 'deck-purge-cache-'));
  const cache = join(base, 'cache');
  mkdirSync(cache);
  symlinkSync(PLUGIN_SRC, join(cache, '99.0.0'), 'junction');
  const decoy = join(base, 'esca');
  mkdirSync(decoy);
  const keys = ['LOOM_DECK_PLUGIN_CACHE_ROOT', 'PROJECT_ROOT', 'LOOM_TASK', ...Object.keys(GIT_ENV)];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.LOOM_DECK_PLUGIN_CACHE_ROOT = cache;
  process.env.PROJECT_ROOT = decoy;
  delete process.env.LOOM_TASK;
  Object.assign(process.env, GIT_ENV);
  resetPluginCache();
  try {
    return await fn(decoy);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetPluginCache();
  }
}
