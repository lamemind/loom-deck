// Il testo dei prompt iniziali, letto dal file dati che il deck CONDIVIDE
// con `deck-run`.
//
// Un campo che MOSTRA il prompt prima dello spawn ha bisogno del testo — per
// mostrarlo bisogna averlo — e ricopiare il catalogo qui sarebbe una seconda
// scrittura delle stesse regole, divergente alla prima voce aggiunta da una
// parte sola: per questo il catalogo è un dato che entrambi leggono.
//
// Il file sta in `scripts/`, sibling di `deck-run`, e non in `src/`: la cartella
// è già dentro `files` di package.json, quindi viene pubblicata as-is su npm,
// mentre `tsc` non copia asset in `dist/` e un file dati sotto `src/` avrebbe
// richiesto un passo di build apposta.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadActivitySettings, type ModelSetting } from './activity-models.js';
import { SPAWN_ACTIONS, type PromptKind } from './spawn-catalog.js';

/** Stessa risalita di `DECK_RUN`: src/ (dev) e dist/ (build) sono entrambi
 *  figli della package root, quindi il sibling è un livello sopra. */
export const PROMPT_CATALOG = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'scripts',
  'prompt-catalog',
);

/** What the deck knows of an action before the override of the project. */
export interface CatalogEntry {
  /** Absent for an action without a line in the file, and for every action when the file is missing. */
  template?: string;
  modelSetting?: ModelSetting;
}

/**
 * Il catalogo come mappa kind → entry, col placeholder `{TASK}` del template
 * ancora dentro.
 *
 * File illeggibile → mappa VUOTA, non un fallback cablato: un default scritto
 * qui sarebbe esattamente la copia del catalogo che questo modulo esiste per non
 * avere, e divergerebbe in silenzio. L'assenza si vede — il campo prompt resta
 * vuoto — e uno spawn senza prompt è un esito benigno.
 */
export function loadPromptCatalog(path: string = PROMPT_CATALOG): Map<string, CatalogEntry> {
  const out = new Map<string, CatalogEntry>();
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return out;
  }
  for (const line of raw.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    out.set(line.slice(0, tab).trim(), { template: line.slice(tab + 1).trim() });
  }
  return out;
}

export interface SpawnCatalog {
  entries: Map<string, CatalogEntry>;
  /** What the declaration and the user file have of not valid. */
  warnings: string[];
}

/** The defaults of every action, by id: its template, and the model and the effort of its activity. */
export function loadSpawnCatalog(
  path: string = PROMPT_CATALOG,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SpawnCatalog {
  const entries = loadPromptCatalog(path);
  const { settings, warnings } = loadActivitySettings(env);
  for (const action of SPAWN_ACTIONS) {
    const modelSetting = settings.get(action.activity);
    if (modelSetting) entries.set(action.id, { ...entries.get(action.id), modelSetting });
  }
  return { entries, warnings };
}

/** Il prompt di un kind su una task. Kind fuori catalogo (`none`, o un file
 *  mutilo) → stringa vuota, che è la stessa cosa che `deck-run` fa con `none`. */
export function promptFor(
  catalog: Map<string, CatalogEntry>,
  kind: PromptKind,
  taskId: string,
): string {
  const template = catalog.get(kind)?.template;
  return template ? template.replaceAll('{TASK}', taskId) : '';
}
