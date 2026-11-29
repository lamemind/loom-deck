// T266 — la POTATURA PERIODICA delle task chiuse: il deck esegue, al più una
// volta al giorno per progetto, `cleanup-done-tasks.sh --days <purgeDays>
// --apply --ignored-files skip` dalla cache del plugin.
//
// Il giro è spento finché `.claude/loom-works.json` non porta `purgeDays`
// (`loadPurgeDays`). La selezione per età resta nello script: il deck passa
// `--days`, mai una lista di id, così la regola d'età vive in un posto solo.
//
// ── Una voce launch costruita dal deck ─────────────────────────────────────
// Il giro è una voce `launch` che il deck aggiunge alle voci del file
// (`purgeRoundEntry`), con `capture` e una scadenza di un giorno. Ne eredita il
// record su disco in `.claude/loom/launch/` (il limite di un giro al giorno vale
// anche con due deck sullo stesso progetto), la guardia sulla corsa in piedi, la
// scadenza misurata sull'ora di parete, il log, il glifo in testata (🚨 su un
// exit diverso da 0, cioè anche sulle task rimaste) e la riga nella pagina `^L`.
// Una voce scritta a mano nel file non basterebbe: non avrebbe un path stabile
// verso la cache del plugin, version-pinned, né la guardia sotto.
//
// ── La guardia ─────────────────────────────────────────────────────────────
// Il giro salta, e la pagina `^L` lo dice, quando:
// - una sessione del progetto non è ferma: i commit di purge su `tasks.md`
//   andrebbero in gara con un checkpoint. Una sessione ferma (`idle`) non lo
//   ferma, o con una tab aperta sul progetto il giro non partirebbe quasi mai;
// - HEAD non sta sul branch di default: una potatura su un branch di feature fa
//   divergere `tasks.md` fra due branch;
// - è in corso un merge, un rebase, un cherry-pick o un revert;
// - `tasks.md` ha modifiche non committate: lo script riscrive e mette in stage
//   `tasks.md` intero, e porterebbe nel commit di purge la riga non committata di
//   un'altra sessione.
// Un giro saltato non scrive niente sul disco: la scadenza resta passata, e il
// tick dopo (30 s) riprova.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { docsRootName, loadPurgeDays, type LaunchEntry } from './config.js';
import { pluginScript } from './plugin-cache.js';
import { parsePurgeLines, purgeLinesText } from './purge.js';
import { shellQuote } from './spawn.js';

export const PURGE_SCRIPT = 'scripts/task/cleanup-done-tasks.sh';

/** Lo slug dei file di esito del giro. Il `_` non esce mai da `launchSlug`, che
 *  riduce le label a `[a-z0-9-]`: nessuna voce del file può prenderlo. */
export const PURGE_SLUG = '_potatura';

export const PURGE_LABEL = 'potatura';

/** Un giorno: il giro parte al più una volta al giorno per progetto. */
export const PURGE_EVERY = '1d';
export const PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Gli argomenti dello script: la soglia, l'apply e il modo `skip`. Mai `keep`
 *  né `purge`: il giro non decide la sorte di un file che git non restituisce. */
export function purgeArgs(days: number): string[] {
  return ['--days', String(days), '--apply', '--ignored-files', 'skip'];
}

/**
 * La riga di comando della voce, per la shell della voce (`bash -lic` su Linux,
 * il bash di Git su Windows). `PROJECT_ROOT` sulla root del deck, come per ogni
 * script del plugin lanciato dal deck (`projectRootEnv`): una variabile ereditata
 * da un'altra shell farebbe potare un altro progetto. Su Windows i path viaggiano
 * con le barre `/`, la forma che il bash di Git legge.
 */
export function purgeCommandLine(
  script: string,
  projectRoot: string,
  days: number,
  platform: NodeJS.Platform = process.platform,
): string {
  const slash = (p: string) => (platform === 'win32' ? p.replace(/\\/g, '/') : p);
  return [`PROJECT_ROOT=${shellQuote(slash(projectRoot))}`, shellQuote(slash(script)), ...purgeArgs(days)].join(' ');
}

/** La voce del giro: con esito, a scadenza di un giorno, fuori dalla riga launch
 *  (`header: false`), senza `index` (la pagina non la scrive nel file). */
export function purgeRoundEntry(
  script: string,
  projectRoot: string,
  days: number,
  platform: NodeJS.Platform = process.platform,
): LaunchEntry {
  const line = purgeCommandLine(script, projectRoot, days, platform);
  return {
    emoji: '🧹',
    label: PURGE_LABEL,
    command: platform === 'win32' ? null : line,
    windows: platform === 'win32' ? line : null,
    capture: true,
    startup: false,
    every: PURGE_EVERY,
    intervalMs: PURGE_INTERVAL_MS,
    key: null,
    header: false,
    enabled: true,
    noOutcome: null,
    slug: PURGE_SLUG,
    builtin: 'purge',
  };
}

export interface PurgeRound {
  entry: LaunchEntry | null;
  /** Il giro è acceso ma qui non può girare: la nota lo dice una volta. */
  warning: string | null;
}

/** Il giro del progetto: spento senza `purgeDays`, senza voce quando lo script
 *  non è nella cache del plugin. */
export function purgeRoundFor(projectRoot: string, platform: NodeJS.Platform = process.platform): PurgeRound {
  const days = loadPurgeDays(projectRoot);
  if (days === null) return { entry: null, warning: null };
  const script = pluginScript(PURGE_SCRIPT);
  if (!script) {
    return { entry: null, warning: `purgeDays=${days}: plugin loom-works non trovato in cache, potatura spenta` };
  }
  return { entry: purgeRoundEntry(script, projectRoot, days, platform), warning: null };
}

// ── La guardia ─────────────────────────────────────────────────────────────

/** Una sessione viva del progetto, tab o turno headless, con lo `status` del
 *  registro com'è scritto. */
export interface SessionState {
  sessionId: string;
  state: string;
}

/**
 * Una sessione non ferma blocca il giro. Ferma è il solo `idle`: lo `status` si
 * confronta con una lista di valori ammessi, mai di valori esclusi (T204), così
 * `busy`, `waiting` (un turno fermo su una domanda, che riparte appena riceve la
 * risposta) e un valore nuovo del registro bloccano finché qualcuno non li
 * ammette.
 */
export function sessionsBlocker(sessions: readonly SessionState[]): string | null {
  const active = sessions.filter((s) => s.state !== 'idle');
  if (active.length === 0) return null;
  const first = active[0]!;
  const more = active.length > 1 ? ` e altre ${active.length - 1}` : '';
  return `sessione ${first.sessionId.slice(0, 8)} in un turno (${first.state || 'stato ignoto'})${more}`;
}

/** Lo stato di git che la guardia legge dal filesystem, senza processi. */
export interface GitHeadFacts {
  /** Il branch di HEAD; `null` = HEAD staccata, o repo non leggibile. */
  branch: string | null;
  /** Il branch di default; `null` = non determinabile. */
  defaultBranch: string | null;
  /** L'operazione in corso (`merge`, `rebase`, `cherry-pick`, `revert`), o `null`. */
  inProgress: string | null;
  /** Il repo si legge: `false` = nessuna cartella git trovata. */
  repo: boolean;
}

export function gitStateBlocker(f: GitHeadFacts): string | null {
  if (!f.repo) return 'nessun repo git leggibile';
  if (f.inProgress) return `${f.inProgress} in corso`;
  if (f.branch === null) return 'HEAD staccata da ogni branch';
  if (f.defaultBranch === null) return 'branch di default non determinabile';
  if (f.branch !== f.defaultBranch) return `HEAD su ${f.branch}, non sul branch di default ${f.defaultBranch}`;
  return null;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** La cartella git del progetto: `.git` directory, o il file `.git` di un
 *  submodule o di un worktree (`gitdir: <path>`). */
export function gitDirOf(projectRoot: string): string | null {
  const dotGit = join(projectRoot, '.git');
  try {
    if (statSync(dotGit).isDirectory()) return dotGit;
  } catch {
    return null;
  }
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? '');
  return m ? resolve(projectRoot, m[1]!) : null;
}

/** La cartella comune di un worktree secondario (`commondir`), dove stanno i
 *  ref; per il worktree principale e per un submodule è la cartella git stessa. */
function commonDirOf(gitDir: string): string {
  const rel = readText(join(gitDir, 'commondir'))?.trim();
  return rel ? resolve(gitDir, rel) : gitDir;
}

function symbolicTarget(path: string, prefix: string): string | null {
  const m = /^ref:\s*(\S+)/.exec(readText(path) ?? '');
  if (!m || !m[1]!.startsWith(prefix)) return null;
  return m[1]!.slice(prefix.length) || null;
}

function branchExists(commonDir: string, name: string): boolean {
  if (existsSync(join(commonDir, 'refs', 'heads', name))) return true;
  const packed = readText(join(commonDir, 'packed-refs')) ?? '';
  return packed.split('\n').some((l) => l.trimEnd().endsWith(` refs/heads/${name}`));
}

/**
 * Il branch di default: quello a cui punta `origin/HEAD` (il ref simbolico che
 * `git clone` scrive), altrimenti `main` o `master` se esiste come branch locale,
 * in quest'ordine. Senza nessuno dei due, `null`: la guardia salta il giro invece
 * di indovinare.
 */
export function readGitHead(projectRoot: string): GitHeadFacts {
  const gitDir = gitDirOf(projectRoot);
  if (!gitDir) return { branch: null, defaultBranch: null, inProgress: null, repo: false };
  const common = commonDirOf(gitDir);
  const branch = symbolicTarget(join(gitDir, 'HEAD'), 'refs/heads/');
  let defaultBranch = symbolicTarget(join(common, 'refs', 'remotes', 'origin', 'HEAD'), 'refs/remotes/origin/');
  if (defaultBranch === null) defaultBranch = ['main', 'master'].find((b) => branchExists(common, b)) ?? null;
  const ops: [string, string][] = [
    ['MERGE_HEAD', 'merge'],
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
  ];
  const inProgress = ops.find(([f]) => existsSync(join(gitDir, f)))?.[1] ?? null;
  return { branch, defaultBranch, inProgress, repo: true };
}

/** `tasks.md` ha modifiche non committate, nell'indice o nel working tree;
 *  `null` se git non risponde. È l'unica lettura della guardia che lancia un
 *  processo, ed è l'ultima: un giro bloccato prima non la paga. */
export function tasksMdDirty(projectRoot: string, tasksRel: string): boolean | null {
  try {
    const out = execFileSync('git', ['status', '--porcelain', '-z', '--', tasksRel], {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return out.length > 0;
  } catch {
    return null;
  }
}

/** Il motivo per cui il giro adesso non parte, o `null`. Le letture vanno dalla
 *  più economica alla più cara, e si fermano alla prima che blocca. */
export function purgeBlocker(projectRoot: string, sessions: readonly SessionState[]): string | null {
  const bySession = sessionsBlocker(sessions);
  if (bySession) return bySession;
  const byGit = gitStateBlocker(readGitHead(projectRoot));
  if (byGit) return byGit;
  const tasksRel = `${docsRootName(projectRoot)}/tasks.md`;
  const dirty = tasksMdDirty(projectRoot, tasksRel);
  if (dirty === null) return `stato di ${tasksRel} non leggibile da git`;
  if (dirty) return `${tasksRel} ha modifiche non committate`;
  return null;
}

// ── L'esito ────────────────────────────────────────────────────────────────

/** Le task che il giro ha lasciato, dal log: `💎 T1 · non tracciati T3`, o
 *  `null` se non ne ha lasciata nessuna. */
export function purgeRoundSummary(log: string | null): string | null {
  if (!log) return null;
  return purgeLinesText(parsePurgeLines(log)) || null;
}

/** Il corpo della notifica a giro finito: le task rimaste col motivo, invece
 *  di un «fallito (exit 3)» che direbbe un errore dove c'è una decisione da
 *  prendere. */
export function purgeRoundNotice(exit: number, log: string | null): string {
  const summary = purgeRoundSummary(log);
  if (exit === 0) return 'potatura fatta';
  if (summary) return `restano ${summary}`;
  return `fallita (exit ${exit})`;
}
