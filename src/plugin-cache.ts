// T134 — dove sta il plugin loom-works su questa macchina, e quale versione.
//
// Il deck non riceve `CLAUDE_PLUGIN_ROOT`: è una env che esiste solo dentro un
// processo Claude Code, e il deck è un binario npm spawnato da Ptyxis. Qui si
// risolve la cache invece di replicare nel deck i criteri degli script: le due
// guardie di `bump-gitlink.sh`, sul verso e sul remote (T134), e da T266 la
// potatura, il cui gate `--ignored-files` il deck replicava in `purge.ts`.
// Una divergenza fra due copie dello stesso criterio non si vede finché non
// produce un esito sbagliato, giorni dopo. Resta replicata la sola età delle
// task archiviabili in `archivable.ts`, che è il contatore di preavviso.
//
// L'allow `Read(~/.claude/plugins/cache/…/**)` che `init` scrive in
// `.claude/settings.json` non c'entra: è un permesso per gli agent di Claude
// Code. Il deck non passa dal motore dei permessi e non ha niente da farsi
// autorizzare — gli manca soltanto di sapere quale versione eseguire.

import { readdirSync, statSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MARKETPLACE_OWNER = 'lamemind';
const PLUGIN_NAME = 'loom-works';

/** Radice delle cache version-pinned del plugin. */
export function pluginCacheRoot(): string {
  const env = process.env.LOOM_DECK_PLUGIN_CACHE_ROOT;
  if (env) return env;
  return join(homedir(), '.claude', 'plugins', 'cache', MARKETPLACE_OWNER, PLUGIN_NAME);
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Confronto semver NUMERICO per componente: `-1` se `a` precede `b`, `1` se lo
 * segue, `0` se pari.
 *
 * È il punto di tutto il modulo. In ordine lessicografico `10.1.3` precede
 * `7.9.1` — `'1' < '7'` al primo carattere — quindi un `sort()` ingenuo su
 * questa cartella sceglierebbe `9.0.0` fra le quaranta presenti, cioè una cache
 * di due major fa, e lo farebbe senza dare alcun segno di sbagliare: gli script
 * ci sono, girano, e rispondono col contratto di allora.
 */
export function compareSemver(a: string, b: string): number {
  const pa = SEMVER_RE.exec(a);
  const pb = SEMVER_RE.exec(b);
  if (!pa || !pb) return 0;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/** La più alta fra le versioni passate; `null` se nessuna è un semver X.Y.Z. */
export function pickLatestVersion(names: readonly string[]): string | null {
  let best: string | null = null;
  for (const name of names) {
    if (!SEMVER_RE.test(name)) continue;
    if (best === null || compareSemver(name, best) > 0) best = name;
  }
  return best;
}

export interface PluginCache {
  /** Radice della versione risolta, es. `~/.claude/plugins/cache/…/11.4.0`. */
  root: string;
  version: string;
}

/**
 * Cache installata più recente, o `null` se il plugin non è installato su questa
 * macchina (radice assente, o presente ma senza una sola cartella semver).
 *
 * `null` non è un errore da riportare: un deck su una macchina senza il plugin
 * deve restare muto sugli indicatori che ne dipendono, non rompersi.
 */
export function resolvePluginCache(): PluginCache | null {
  const root = pluginCacheRoot();
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((e) => isVersionDir(root, e))
      .map((e) => e.name);
  } catch {
    return null;
  }
  const version = pickLatestVersion(names);
  if (version === null) return null;
  return { root: join(root, version), version };
}

/**
 * T248 — una cartella di versione può essere un symlink a una cartella.
 *
 * `isDirectory()` del dirent NON segue i symlink: da solo scarterebbe una cache
 * finta per `LOOM_DECK_PLUGIN_CACHE_ROOT` costruita col symlink al sorgente del
 * plugin, e il deck la tratterebbe come «plugin assente» mentre gli script ci
 * sono e girano. Per un symlink decide quindi `statSync`, che lo segue: un
 * link rotto (`statSync` lancia) o diretto a un file resta fuori, come un file.
 */
function isVersionDir(root: string, entry: Dirent): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(join(root, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * La versione si risolve UNA VOLTA e resta quella per tutta la vita del
 * processo. La cache cambia solo a un `plugin update`, quindi un deck aperto
 * durante l'update continua a leggere la versione di prima fino al riavvio.
 * È il limite accettato, e sta scritto qui invece di essere scoperto dopo.
 */
let resolved: PluginCache | null | undefined;

export function pluginCache(): PluginCache | null {
  if (resolved === undefined) resolved = resolvePluginCache();
  return resolved;
}

/** Path assoluto di uno script del plugin, `null` se il plugin non c'è. */
export function pluginScript(relative: string): string | null {
  const cache = pluginCache();
  return cache ? join(cache.root, relative) : null;
}

/** Solo per i test: dimentica la versione risolta al primo accesso. */
export function resetPluginCache(): void {
  resolved = undefined;
}
