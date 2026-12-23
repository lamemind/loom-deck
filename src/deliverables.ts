// The DELIVERABLES of a task file, and the two rules of the plugin that the deck repeats to offer them in the detail.
//
// The deck executes nothing here: it reads the deliverables to show them and to compose the scope of `run-task`. But a
// scope is an ADDRESS: `run-task T189 2,4` executes the deliverables with the ids DLV2 and DLV4 as the plugin reads
// them, not as the author of the prompt does. If the two readings diverge, the human selects DLV3 and `run-task`
// executes another deliverable, without an error. So the two rules are exact copies, and a test compares the first one
// with the real script.
//
//  1. IDS AND SCOPE, `loom-works-plugin/scripts/task/task-deliverables.sh`: a deliverable is a checkbox at column zero
//     of `## Deliverables Checklist`, and its number is the one written in its id, `- [ ] DLV<n> · <text>`.
//  2. GATE OF THE RUN, §3 of the skill `run-task`: Size L wants a `### Preflight` in `## Decisions`, S and M do not, a
//     missing Size is M, and a last `### Preflight` with `— premessa decaduta` blocks every Size. The rule lives in the
//     prose of a skill and nothing executable guards it: a change there is repeated here by hand.
//
// A TypeScript parser and not the script of the plugin: the detail opens at every `⏎`, and a bash process for each key
// would be a cost, higher on Windows, where a `.sh` of the plugin goes through the bash of Git.
import { firstSetting, type ModelSetting, type PartialSetting } from './activity-models.js';
import { nextRunNumbers, parseRunPlan, plannedSetting } from './run-plan.js';
import { idNumbers, sectionLines } from './task-sections.js';
import { taskIsCustom, taskSizeWord } from './tasks.js';

export interface Deliverable {
  /** The number of the id `DLV<n>`, the one that `run-task` understands (`--scope 1,3-5`). Null for an item without an
   *  id: `run-task` refuses a task that has an open one. */
  n: number | null;
  done: boolean;
  /** The numbers after `req`: the deliverables of the task that this one depends on. */
  requires: number[];
  /** The text after the id, raw markdown, `req` included; the whole text for an item without an id. */
  text: string;
}

const SECTION_RE = /^## /;
const DLV_SECTION_RE = /^## Deliverables Checklist/;
const CHECKBOX_RE = /^- \[[ xX]\]/;
const DLV_ID_RE = /^- \[[ xX]\] DLV([1-9]\d*) · /;
const REQUIRES_RE = /^req (DLV[1-9]\d*(?:, DLV[1-9]\d*)*) · /;
const RETIRED_RE = /^Retired:/;

const checklistLines = (text: string | null): string[] => sectionLines(text, DLV_SECTION_RE);

/** The deliverables of the task file, in the order of the file, in which `run-task` executes them without a Run Plan. */
export function parseDeliverables(text: string | null): Deliverable[] {
  return checklistLines(text)
    .filter((line) => CHECKBOX_RE.test(line))
    .map((line) => {
      const identifier = DLV_ID_RE.exec(line);
      const itemText = identifier ? line.slice(identifier[0].length) : line.slice(6).replace(/^[ \t]+/, '');
      return {
        n: identifier ? Number(identifier[1]) : null,
        done: line[3] !== ' ',
        requires: identifier ? idNumbers(REQUIRES_RE.exec(itemText)?.[1] ?? '') : [],
        text: itemText,
      };
    });
}

/** The ids of the line `Retired:`, which no new deliverable can use. */
export function retiredIds(text: string | null): number[] {
  return checklistLines(text).filter((line) => RETIRED_RE.test(line)).flatMap(idNumbers);
}

const missesId = (dlv: Deliverable): boolean => dlv.n === null && !dlv.done;

/** A scope that `run-task` can execute, or the reason why it would refuse it. */
export type ScopeCheck = { scope: number[]; skipped: number[] } | { problem: string };

/**
 * The scope of a request against the deliverables of the task, with the rules of `task-deliverables.sh`: the session
 * would refuse the same scope after a turn of the model. Without a scope the check is on the open deliverables of the
 * next run, or on every open one without a Run Plan. The answer is in the order of the execution.
 *
 * `fromRanges` are the numbers of `scope` that only a range contains: a range skips the ids that do not exist, up to
 * the highest id of the task.
 */
export function checkScope(
  task: string,
  text: string | null,
  scope: readonly number[] | undefined,
  fromRanges: readonly number[] = [],
): ScopeCheck {
  if (text === null) {
    return scope ? { problem: `task file di ${task} non trovato: perimetro eseguibile non verificabile` } : { scope: [], skipped: [] };
  }
  const dlvs = parseDeliverables(text);
  if (dlvs.some(missesId)) return { problem: `${task} ha DLV aperti senza id: ${MIGRATION_HINT}` };
  const known = new Map(dlvs.flatMap((dlv) => (dlv.n === null ? [] : [[dlv.n, dlv] as const])));
  if (scope && known.size === 0) return { problem: `${task} non ha DLV` };

  const plan = parseRunPlan(text, dlvs);
  if (plan?.problem) return { problem: `Run Plan di ${task} non valido: ${plan.problem}` };

  const retired = retiredIds(text);
  const highestId = Math.max(0, ...known.keys(), ...retired);
  const missing = (scope ?? []).filter((n) => !known.has(n));
  const skipped = missing.filter((n) => fromRanges.includes(n) && n <= highestId);
  const unknown = missing.filter((n) => !skipped.includes(n));
  if (unknown.length) return { problem: `DLV inesistenti o ritirati in ${task}: ${unknown.join(',')}` };
  const closed = (scope ?? []).filter((n) => known.get(n)?.done);
  if (closed.length) return { problem: `DLV già chiusi in ${task}: ${closed.join(',')}` };

  const plannedNumbers = plan?.runs.flatMap((run) => run.dlvNumbers) ?? [];
  const placeOf = (dlv: Deliverable) => plannedNumbers.indexOf(dlv.n ?? 0);
  const openNumbers = plan ? nextRunNumbers(plan, dlvs) : null;
  const selected = dlvs
    .filter((dlv) => (scope ? scope.includes(dlv.n ?? 0) : openNumbers ? openNumbers.includes(dlv.n ?? 0) : !dlv.done))
    .sort((one, other) => placeOf(one) - placeOf(other));
  if (scope && selected.length === 0) return { problem: `il perimetro eseguibile non contiene DLV di ${task}` };
  const executed = new Set<number>();
  for (const dlv of selected) {
    const blocker = dlv.requires.find((n) => !known.get(n)?.done && !executed.has(n));
    if (blocker !== undefined) {
      return { problem: `DLV${dlv.n} di ${task} dipende da DLV${blocker}, che è aperto e non viene eseguito prima` };
    }
    executed.add(dlv.n ?? 0);
  }
  return { scope: selected.map((dlv) => dlv.n ?? 0), skipped };
}

/**
 * The model and the effort with which `run-task` is launched on a scope, or on the next run of the Run Plan without one:
 * what the launch chose, then the run, then `defaults`. The problem is a scope over runs with different models.
 */
export function runSetting(
  text: string | null,
  scope: readonly number[] | undefined,
  defaults: ModelSetting,
  launchChoice: PartialSetting = {},
): ModelSetting | { problem: string } {
  const dlvs = parseDeliverables(text);
  const plan = parseRunPlan(text, dlvs);
  if (plan === null) return firstSetting(launchChoice, defaults);
  return plannedSetting(plan, scope ?? nextRunNumbers(plan, dlvs), defaults, launchChoice);
}

/** The defaults of the action `run` with the values of the next run, for the launches where nobody chooses a scope. */
export function withNextRun<T extends { modelSetting: ModelSetting }>(actionDefaults: T, text: string | null): T {
  const setting = runSetting(text, undefined, actionDefaults.modelSetting);
  return 'problem' in setting ? actionDefaults : { ...actionDefaults, modelSetting: setting };
}

/**
 * Lo stato del modo DLV per una task, deciso all'apertura del detail.
 *
 *  - `ready` — `⏎` lancia `run-task`;
 *  - `warn` — `⏎` lancia lo stesso, ma `run-task` potrebbe rifiutare il lavoro:
 *    il motivo è quello che la skill direbbe, e sta a schermo accanto al prompt;
 *  - `off` — non c'è niente da selezionare (task chiusa, nessun DLV aperto):
 *    `⏎` apre la task a mani nude, come fa senza selezione negli altri due stati.
 *
 * `warn` non blocca per scelta dell'utente: il rifiuto è un diritto della
 * skill, e il deck non lo anticipa. Il deck lo DICE, perché l'umano lanci
 * sapendo cosa la sessione risponderà, ma la decisione resta di chi preme.
 */
export type DlvGate =
  | { kind: 'ready' }
  | { kind: 'warn'; reason: string }
  | { kind: 'off'; reason: string };

/** I DLV si selezionano e il detail si apre sulla lista: in `ready` e in `warn`,
 *  non in `off`. */
export function dlvLaunchable(gate: DlvGate): boolean {
  return gate.kind !== 'off';
}

export type PreflightState = 'none' | 'done' | 'decayed';

const DECISIONS_RE = /^## Decisions\b/;
const PREFLIGHT_RE = /^### Preflight\b/;
/** La dicitura che `preflight-task` mette nel heading quando si ferma davanti a
 *  una premessa smentita (§0b della skill). */
const DECAYED_RE = /premessa decaduta/i;

/**
 * L'ULTIMO blocco `### Preflight` di `## Decisions` decide: `preflight-task`
 * appende in fondo alla sezione, quindi l'ultimo nel file è il più recente.
 * Una premessa decaduta seguita da un preflight riuscito non blocca più; il
 * contrario sì.
 */
export function preflightState(text: string | null): PreflightState {
  if (!text) return 'none';
  let inDecisions = false;
  let last: PreflightState = 'none';
  for (const line of text.split('\n')) {
    if (SECTION_RE.test(line)) {
      inDecisions = DECISIONS_RE.test(line);
      continue;
    }
    if (inDecisions && PREFLIGHT_RE.test(line)) last = DECAYED_RE.test(line) ? 'decayed' : 'done';
  }
  return last;
}

/**
 * La Size della task, ridotta alla sua prima parola maiuscola (`L`, `M`, `S`,
 * `EPIC`). Assente o vuota → `M`, come in `run-task` §4: la mancanza del campo
 * non deve far scattare il ramo più severo.
 */
export function taskSize(id: string, text: string | null): string {
  return taskSizeWord(id, text).toUpperCase() || 'M';
}

const MIGRATION_HINT = 'gli id si scrivono con migrate-deliverable-ids.sh';

export const DLV_REASON = {
  custom: 'lista custom: il lavoro sta nei membri',
  closed: 'task chiusa',
  empty: 'nessun deliverable in ## Deliverables Checklist',
  allDone: 'tutti i deliverable sono chiusi',
  missingIds: `DLV aperti senza id, ${MIGRATION_HINT}`,
  decayed: 'premessa decaduta, run-task può rifiutare',
  sizeL: 'Size L senza preflight, run-task può rifiutare',
  brokenPlan: 'Run Plan non valido, run-task può rifiutare',
} as const;

/**
 * Il gate di `run-task` §3 visto dal deck, più i due casi in cui non c'è niente
 * da lanciare.
 *
 * L'ordine dei controlli è quello della domanda «cosa partirebbe?»: prima se c'è
 * qualcosa da eseguire, poi se la skill lo eseguirebbe. Su una task chiusa con
 * una premessa decaduta il motivo utile è «chiusa», non il preflight.
 *
 * `done` viene da `tasks.md` (la Prog ✔️ della lista, `isDone`) e non dal campo
 * `Progress` del task file: è la stessa fonte che usa il resto del deck, e il
 * testo che il detail ha in mano è già sanificato — il glifo di Done lì non è
 * più quello scritto su disco.
 *
 * `Size: Epic` non esclude: un'epica con DLV propri resta lanciabile, e se
 * `run-task` si rifiuta il rifiuto è della skill, non del deck.
 *
 * `Size: Custom` sì, e per primo: una lista custom non ha
 * mai lavoro proprio, anche se il file porta una checklist, e il detail le toglie
 * già l'azione `run`. Il motivo dice dove sta il lavoro, che su una lista custom
 * chiusa conta più di «chiusa».
 */
export function dlvGate(
  id: string,
  text: string | null,
  dlvs: readonly Deliverable[],
  done: boolean,
): DlvGate {
  if (taskIsCustom(id, text)) return { kind: 'off', reason: DLV_REASON.custom };
  if (done) return { kind: 'off', reason: DLV_REASON.closed };
  if (dlvs.length === 0) return { kind: 'off', reason: DLV_REASON.empty };
  if (!dlvs.some((d) => !d.done)) return { kind: 'off', reason: DLV_REASON.allDone };
  if (dlvs.some(missesId)) return { kind: 'off', reason: DLV_REASON.missingIds };
  const preflight = preflightState(text);
  if (preflight === 'decayed') return { kind: 'warn', reason: DLV_REASON.decayed };
  if (taskSize(id, text) === 'L' && preflight === 'none') {
    return { kind: 'warn', reason: DLV_REASON.sizeL };
  }
  if (parseRunPlan(text, dlvs)?.problem) return { kind: 'warn', reason: DLV_REASON.brokenPlan };
  return { kind: 'ready' };
}

/**
 * Il prompt che parte da `⏎` nel modo DLV.
 *
 * Con una selezione: il prompt dell'azione `run` GIÀ RISOLTO (default del deck ←
 * override di progetto, buchi riempiti) con `DLV` e il perimetro eseguibile in
 * coda, in ordine crescente — `run-task T99 DLV 2,5,7`. La parola `DLV` dice
 * alla skill che i numeri sono deliverable e non un'altra cosa; l'ordine
 * crescente serve a chi legge la riga di stato prima di premere, `run-task`
 * normalizza da sé.
 * Lista semplice e non range: la grammatica `1,3-5` di `run-task` la accetta, e
 * compattare non toglie ambiguità.
 *
 * Senza selezione: nessun prompt, come l'azione `open` dei campi.
 */
export function dlvPrompt(runPrompt: string | null, selected: Iterable<number>): string {
  const scope = [...selected].sort((a, b) => a - b);
  if (scope.length === 0) return '';
  return `${(runPrompt ?? '').trim()} DLV ${scope.join(',')}`.trim();
}
