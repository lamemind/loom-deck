// L'orchestrator di un perimetro che sta in un altro progetto: il flusso apre
// un membro nel repo del membro con `--orchestrator T<n> --orchestrator-root
// <root del perimetro>`, e questo deck verifica il perimetro nella lista task di
// quella root e dà alla conversazione l'identità `<id>·T<n>`, con l'`id` del
// progetto del perimetro. Contratto nel plugin: `docs/perimeter-format.md`,
// §L'esecuzione nel repo del membro.
//
// La root arriva da chi chiede, e la regola di risoluzione dei progetti resta
// nel plugin (registro dei progetti): il deck non risolve id di progetto, legge
// solo la cartella che gli viene data.
import { readFileSync, realpathSync } from 'node:fs';
import { configFilePath, docsRootName } from './config.js';
import { comparablePath } from './project-path.js';
import { loadTaskFileText, loadTasks, resolveTasksDir, resolveTasksPath } from './tasks.js';

/** Le letture della lista task che verificano un orchestrator dichiarato. */
export interface TaskLookup {
  taskExists: (id: string) => boolean;
  taskText: (id: string) => string | null;
}

/** Il progetto di una root: il suo `id`, se la root è il progetto stesso del
 *  deck, e le letture della sua lista task. */
export interface PerimeterRoot extends TaskLookup {
  projectId: string;
  root: string;
  own: boolean;
}

/** Le letture della lista task di un progetto: la riga in `tasks.md` e il task file. */
export function taskLookupAt(tasksPath: string, tasksDir: string): TaskLookup {
  return {
    taskExists: (id: string) => {
      try {
        return loadTasks(tasksPath).some((t) => t.id === id);
      } catch {
        return false;
      }
    },
    taskText: (id: string) => loadTaskFileText(tasksDir, id),
  };
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Il progetto in `root`, visto dal deck del progetto in `ownRoot`; `null` se
 * `root` non porta un `.claude/loom-works.json` con un `id`. `own` è vero
 * quando `root` è il progetto stesso, anche scritta con un symlink o con
 * un'altra grafia del disco su Windows: lì l'orchestrator resta `T<n>`.
 */
export function perimeterRootAt(root: string, ownRoot: string): PerimeterRoot | null {
  let id: unknown;
  try {
    id = (JSON.parse(readFileSync(configFilePath(root), 'utf8')) as { id?: unknown }).id;
  } catch {
    return null;
  }
  if (typeof id !== 'string' || !id) return null;
  const docsRoot = docsRootName(root);
  return {
    projectId: id,
    root,
    own: comparablePath(realOrSelf(root)) === comparablePath(realOrSelf(ownRoot)),
    ...taskLookupAt(resolveTasksPath(root, docsRoot), resolveTasksDir(root, docsRoot)),
  };
}
