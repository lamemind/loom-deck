// T266 — il deck ESEGUE gli script di potatura del plugin, e ne legge l'esito.
//
// Due chiamanti, uno script ciascuno: il CANC sul pane task esegue
// `clean-tasks.sh <id…>`, il giro periodico (`purge-round.ts`) esegue
// `cleanup-done-tasks.sh --days N`. Entrambi passano `--apply --ignored-files
// skip`: una task la cui folder in partenza contiene file ignorati o non
// tracciati resta intera, le altre partono, e l'esito la nomina. La scelta fra
// `keep` e `purge`, che decide se dei file si perdono, resta alla skill
// `loom-works:clean-tasks` invocata in chat.
//
// Il deck non replica nessuna regola degli script. Fino a T266 questo modulo
// ricalcolava il gate `--ignored-files` e il predicato «la folder resta» per
// scartare a monte le task sporche: era la terza copia di un criterio del
// plugin, e la regola delle citazioni di T266 sarebbe stata la quarta. Col modo
// `skip` lo script non annulla più l'invocazione intera per una folder sporca,
// quindi il deck può passargli il bersaglio intero e leggere dopo chi è
// rimasto. La conferma del CANC non dice più in anticipo quali task restano: lo
// dice l'esito.
//
// Lo script si trova nella cache del plugin (`pluginScript`) e parte col bash
// di Git su Windows (`scriptCommand`), come `bump-gitlink.sh` in `gitlink.ts`.
// Nessuna sessione Claude: un turno del modello a ogni CANC costerebbe secondi
// e token per una sequenza che lo script esegue da solo.

import type { ChildProcess } from 'node:child_process';
import { projectRootEnv, scriptCommand } from './git-bash.js';
import { pluginScript } from './plugin-cache.js';
import { spawnOut } from './spawn.js';

export const CLEAN_SCRIPT = 'scripts/task/clean-tasks.sh';

/** Gli argomenti di `clean-tasks.sh` per il CANC: il bersaglio intero, col modo
 *  `skip`. Mai `keep` né `purge`. */
export function cleanTasksArgs(ids: readonly string[]): string[] {
  return ['--apply', '--ignored-files', 'skip', ...ids];
}

/** Gli exit degli script di potatura. `2` (il gate) col modo `skip` non esce
 *  più: compare solo in un'invocazione senza direttiva. */
export const PURGE_EXIT = {
  ok: 0,
  error: 1,
  gate: 2,
  /** Almeno una task rifiutata per il materiale 💎 nella folder. */
  refused: 3,
  /** Almeno una task rimasta per file ignorati o non tracciati, nessuna per 💎. */
  untracked: 4,
} as const;

/** Le task che lo script ha lasciato intere, col motivo. */
export interface PurgeLines {
  /** Rifiutate per il materiale 💎 nella folder (`-> rifiutate:`). */
  refused: string[];
  /** Rimaste per file ignorati o non tracciati (`-> rimaste:`). */
  untracked: string[];
}

const ID_RE = /^[A-Z]+\d+$/;

function idsAfter(prefix: string, line: string): string[] {
  // `-> rifiutate: T1, T2 — materiale 💎 nella folder`: gli id stanno fra il
  // prefisso e il trattino lungo.
  const body = line.slice(prefix.length).split(' — ')[0] ?? '';
  return body
    .split(',')
    .map((s) => s.trim())
    .filter((s) => ID_RE.test(s));
}

/**
 * Le righe finali di `clean-tasks.sh` e `cleanup-done-tasks.sh`: `-> rifiutate:`
 * e `-> rimaste:`, scritte entrambe quando entrambe le cause ci sono. Sono il
 * solo posto dove lo script dice PERCHÉ una task è rimasta: l'exit dice solo
 * che almeno una lo è, e il 3 vince sul 4.
 */
export function parsePurgeLines(stdout: string): PurgeLines {
  const out: PurgeLines = { refused: [], untracked: [] };
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('-> rifiutate: ')) out.refused.push(...idsAfter('-> rifiutate: ', line));
    else if (line.startsWith('-> rimaste: ')) out.untracked.push(...idsAfter('-> rimaste: ', line));
  }
  return out;
}

/** Le task rimaste in una riga: `💎 T1 T2 · non tracciati T3`, vuota se nessuna. */
export function purgeLinesText(lines: PurgeLines): string {
  const parts: string[] = [];
  if (lines.refused.length > 0) parts.push(`💎 ${lines.refused.join(' ')}`);
  if (lines.untracked.length > 0) parts.push(`non tracciati ${lines.untracked.join(' ')}`);
  return parts.join(' · ');
}

export interface CleanRun {
  /** L'exit dello script; `null` se è stato ucciso da un segnale. */
  exit: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Esegue `clean-tasks.sh` sul bersaglio e chiama `onDone` a script finito.
 *
 * `null` quando lo script qui non si può eseguire — plugin assente dalla cache,
 * bash di Git assente su Windows — e niente parte: il chiamante lo dice. Un
 * processo che non si lancia arriva in `onError`.
 *
 * `PROJECT_ROOT` sulla root del deck, come per `bump-gitlink.sh`
 * (`projectRootEnv`): lo script cerca la root con `lw_find_project_root`, dove
 * la variabile batte la cartella di lavoro, e un deck che la eredita da una
 * shell di un altro progetto poterebbe quello.
 *
 * Col freno dei test (`LOOM_DECK_NO_SPAWN`) il figlio è inerte e `onDone` non
 * arriva: i gate pty girano sul progetto vero, e un CANC confermato lì non deve
 * potare niente.
 */
export function runCleanTasks(
  ids: readonly string[],
  projectRoot: string,
  onDone: (run: CleanRun) => void,
  onError: (err: Error) => void,
): ChildProcess | null {
  const script = pluginScript(CLEAN_SCRIPT);
  const command = script ? scriptCommand(script, cleanTasksArgs(ids)) : null;
  if (!command) return null;
  const child = spawnOut(command.cmd, command.args, {
    cwd: projectRoot,
    env: projectRootEnv(projectRoot),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.on('error', onError);
  child.on('close', (code: number | null) => onDone({ exit: code, stdout, stderr }));
  return child;
}
