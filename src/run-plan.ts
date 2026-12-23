// The RUN PLAN of a task file: the rows of `## Run Plan`, each with the deliverables, the model and the effort of a run.
//
// The deck launches a run with the model and the effort of its row, and `run-task` then executes that run: as for the
// deliverables, the two readings must agree. The rules are the ones of `task-deliverables.sh` of the plugin, and a test
// compares the two. The format is in `docs/task-management-technical.md` of the plugin.
import {
  EFFORT_LEVELS,
  firstSetting,
  isEffortLevel,
  isModelName,
  type ModelSetting,
  type PartialSetting,
} from './activity-models.js';
import type { Deliverable } from './deliverables.js';
import { idNumbers, sectionLines } from './task-sections.js';

export interface PlannedRun {
  runNumber: number;
  /** The ids of its deliverables, in the order in which the run executes them. */
  dlvNumbers: number[];
  /** An empty cell is an absent value. */
  setting: PartialSetting;
}

export interface RunPlan {
  /** In the order of the rows, which is the one of the execution. */
  runs: PlannedRun[];
  /** Why `run-task` refuses the plan; null when it accepts it. */
  problem: string | null;
}

const PLAN_SECTION_RE = /^## Run Plan/;
const RUN_NUMBER_RE = /^[1-9]\d*$/;
const DLV_LIST_RE = /^DLV[1-9]\d*(?:, *DLV[1-9]\d*)*$/;
const SEPARATOR_RE = /^:?-+:?$/;

function readRow(cells: readonly string[]): PlannedRun | null {
  const [runNumber = '', dlvList = '', model = '', effort = ''] = cells;
  const isValid =
    cells.length === 4 && RUN_NUMBER_RE.test(runNumber) && DLV_LIST_RE.test(dlvList) &&
    (model === '' || isModelName(model)) && (effort === '' || isEffortLevel(effort));
  if (!isValid) return null;
  return {
    runNumber: Number(runNumber),
    dlvNumbers: idNumbers(dlvList),
    setting: { ...(model ? { model } : {}), ...(isEffortLevel(effort) ? { effort } : {}) },
  };
}

/** Why the runs cannot be executed as they are written, or null. */
function planProblem(runs: readonly PlannedRun[], dlvs: readonly Deliverable[]): string | null {
  const known = new Map(dlvs.map((dlv) => [dlv.n, dlv]));
  const runNumbers = runs.map(({ runNumber }) => runNumber);
  const repeatedRun = runNumbers.find((runNumber, place) => runNumbers.indexOf(runNumber) !== place);
  if (repeatedRun !== undefined) return `il run ${repeatedRun} compare due volte`;
  const executed = new Set<number>();
  for (const dlvNumber of runs.flatMap(({ dlvNumbers }) => dlvNumbers)) {
    const dlv = known.get(dlvNumber);
    if (dlv === undefined) return `DLV${dlvNumber} non è nella lista`;
    if (executed.has(dlvNumber)) return `DLV${dlvNumber} compare due volte`;
    const blocker = dlv.done ? undefined : dlv.requires.find((required) => !known.get(required)?.done && !executed.has(required));
    if (blocker !== undefined) return `DLV${dlvNumber} dipende da DLV${blocker}, che il piano esegue dopo`;
    executed.add(dlvNumber);
  }
  const forgotten = dlvs.find((dlv) => !dlv.done && dlv.n !== null && !executed.has(dlv.n));
  return forgotten ? `DLV${forgotten.n} è aperto e non è in nessun run` : null;
}

/** The Run Plan of a task file; null when the section is missing or has no rows. */
export function parseRunPlan(text: string | null, dlvs: readonly Deliverable[]): RunPlan | null {
  const rows = sectionLines(text, PLAN_SECTION_RE)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .map((line) => line.slice(1, line.endsWith('|') ? -1 : undefined).split('|').map((cell) => cell.trim()))
    .filter(([firstCell = '']) => firstCell !== 'Run' && !SEPARATOR_RE.test(firstCell));
  if (rows.length === 0) return null;
  const runs = rows.map(readRow);
  const brokenRow = rows[runs.indexOf(null)];
  if (brokenRow) return { runs: [], problem: `riga malformata: ${brokenRow.join(' | ')}` };
  const validRuns = runs.filter((run) => run !== null);
  return { runs: validRuns, problem: planProblem(validRuns, dlvs) };
}

/** The open deliverables of the first run that has some, which `run-task` executes without a scope. */
export function nextRunNumbers({ runs }: RunPlan, dlvs: readonly Deliverable[]): number[] {
  const open = new Set(dlvs.filter((dlv) => !dlv.done).map((dlv) => dlv.n));
  return runs.map(({ dlvNumbers }) => dlvNumbers.filter((n) => open.has(n))).find((numbers) => numbers.length > 0) ?? [];
}

/**
 * The model and the effort for some deliverables: what the launch chose, then the ones of their run, then `defaults`. Deliverables of
 * runs with different models cannot share a conversation; with different efforts the highest one holds.
 */
export function plannedSetting(
  { runs }: RunPlan,
  dlvNumbers: readonly number[],
  defaults: ModelSetting,
  launchChoice: PartialSetting = {},
): ModelSetting | { problem: string } {
  const touchedRuns = runs.filter((run) => run.dlvNumbers.some((n) => dlvNumbers.includes(n)));
  const settings = touchedRuns.map((run) => firstSetting(launchChoice, run.setting, defaults));
  const [first] = settings;
  if (first === undefined) return firstSetting(launchChoice, defaults);
  if (settings.some(({ model }) => model !== first.model)) {
    const models = touchedRuns.map((run, place) => `run ${run.runNumber}: ${settings[place]!.model}`).join(', ');
    return { problem: `i DLV scelti appartengono a run con modelli diversi (${models})` };
  }
  const highestEffort = Math.max(...settings.map(({ effort }) => EFFORT_LEVELS.indexOf(effort)));
  return { model: first.model, effort: EFFORT_LEVELS[highestEffort]! };
}
