// Il MODO DLV del detail della task: la lista dei deliverable, selezionabile, al
// posto dell'area di compilazione.
//
// Con una selezione è una variante dell'azione `run` del detail, non un'azione
// nuova: stesso spawn, stesso modello, stesso titolo, override di progetto
// compreso, col perimetro eseguibile scelto in coda al prompt
// (`/loom-works:run-task <id> DLV 2,4`). Senza selezione è l'azione `open` dei
// campi: la task si apre a mani nude, senza nessun prompt.
//
// Vive fuori da `sheet.ts` e non lo importa: il detail possiede il modo,
// questo modulo ne possiede lo stato. Le regole del plugin che decide di
// rispettare — id dei DLV e gate di `run-task` — stanno in `deliverables.ts`.
import { useState } from 'react';
import type { Key } from 'ink';
import {
  dlvGate,
  dlvLaunchable,
  dlvPrompt,
  parseDeliverables,
  type Deliverable,
  type DlvGate,
  runSetting,
} from '../deliverables.js';

// `dlvPrompt` vive in `deliverables.ts`, senza React: lo usano anche
// l'endpoint del deck e `loom-deck-headless`, che non montano nessuna vista.
// Riesportato qui per chi lo importa dal modo DLV.
export { dlvPrompt };
import type { ModelSetting } from '../activity-models.js';
import type { ResolvedSpawn } from '../spawn-config.js';

/**
 * Il DLV aperto dopo (o prima di) `from`, in giro come le righe dell'area di
 * compilazione: `↑↓` si fermano solo sui DLV da fare. `from` è un NUMERO di DLV
 * e non un indice — resta valido comunque la lista venga finestrata a schermo.
 * `from` fuori dagli aperti → il primo aperto; nessun DLV aperto → 0.
 */
export function stepOpen(dlvs: readonly Deliverable[], from: number, delta: number): number {
  const open = dlvs.flatMap((d) => (d.done || d.n === null ? [] : [d.n]));
  if (open.length === 0) return 0;
  const at = open.indexOf(from);
  if (at < 0) return open[0]!;
  return open[(((at + delta) % open.length) + open.length) % open.length]!;
}

export function toggleIn(selected: ReadonlySet<number>, n: number): ReadonlySet<number> {
  const next = new Set(selected);
  if (next.has(n)) next.delete(n);
  else next.add(n);
  return next;
}

/** Ciò che serve all'apertura: la task fotografata dal detail, più le terne
 *  delle azioni `run` e `open` già risolte su questa task. */
export interface DlvOpenInput {
  id: string;
  text: string | null;
  /** La task è ✔️ in `tasks.md`. */
  done: boolean;
  run: ResolvedSpawn;
  open: ResolvedSpawn;
}

/** Lo spawn che `⏎` farebbe partire: gli stessi argomenti di `onAction`. */
export interface DlvLaunch {
  modelSetting: ModelSetting;
  title: string;
  prompt: string;
}

const NONE: ReadonlySet<number> = new Set();
const CLOSED: DlvGate = { kind: 'off', reason: '' };

export function useDlvMode() {
  /** Il detail mostra la lista DLV (`true`) o l'area di compilazione. */
  const [active, setActive] = useState(false);
  const [dlvs, setDlvs] = useState<readonly Deliverable[]>([]);
  const [gate, setGate] = useState<DlvGate>(CLOSED);
  const [taskText, setTaskText] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<number>>(NONE);
  const [run, setRun] = useState<ResolvedSpawn | null>(null);
  const [openAction, setOpenAction] = useState<ResolvedSpawn | null>(null);

  /**
   * Azzera tutto a ogni apertura del detail, come gli altri campi: una selezione
   * che sopravvive alla chiusura farebbe partire un perimetro eseguibile che a
   * schermo non si vede più.
   *
   * Il modo di apertura è il gate: si apre sui DLV quando `⏎` lì lancia
   * qualcosa, avviso compreso — su una task chiusa o senza DLV aperti l'area di
   * compilazione resta quella di sempre, e la lista si raggiunge con `tab`.
   */
  function open(input: DlvOpenInput) {
    const list = parseDeliverables(input.text);
    const g = dlvGate(input.id, input.text, list, input.done);
    setDlvs(list);
    setTaskText(input.text);
    setGate(g);
    setRun(input.run);
    setOpenAction(input.open);
    setCursor(dlvLaunchable(g) ? stepOpen(list, 0, 1) : 0);
    setSelected(NONE);
    setActive(dlvLaunchable(g));
  }

  function toggle() {
    setActive((a) => !a);
  }

  const prompt = dlvPrompt(run?.prompt ?? null, selected);
  const action = selected.size > 0 ? run : openAction;

  /** Lo spawn di `⏎`. Vale su ogni gate: in `off` nessun DLV è selezionabile,
   *  quindi `⏎` apre la task a mani nude come l'azione `open` dei campi. */
  function launch(): DlvLaunch | { problem: string } | null {
    if (!action) return null;
    if (selected.size > 0) {
      const setting = runSetting(taskText, [...selected], action.modelSetting);
      return 'problem' in setting ? setting : { modelSetting: setting, title: (action.title ?? '').trim(), prompt };
    }
    return { modelSetting: action.modelSetting, title: (action.title ?? '').trim(), prompt };
  }

  /** I tasti della lista. Il chiamante gestisce prima i suoi (`tab`, `⏎`, `esc`,
   *  `^F`, `PgUp`/`PgDn`); qui resta ciò che muove cursore e selezione. In `off`
   *  nessun DLV è selezionabile, quindi ogni tasto è inerte. */
  function onKey(input: string, key: Key) {
    if (!dlvLaunchable(gate)) return;
    if (key.upArrow || key.downArrow) {
      setCursor((c) => stepOpen(dlvs, c, key.upArrow ? -1 : 1));
    } else if (input === ' ' && !key.ctrl && !key.meta && cursor > 0) {
      setSelected((s) => toggleIn(s, cursor));
    }
  }

  return {
    active,
    dlvs,
    gate,
    cursor,
    selected,
    prompt,
    model: action?.modelSetting.model ?? null,
    open,
    toggle,
    launch,
    onKey,
  };
}
