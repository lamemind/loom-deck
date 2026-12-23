// The model and the effort with which the deck launches `claude`, for every activity that the loom-works plugin declares.
//
// The declaration, the user file and the precedence are a contract of the plugin (docs/activity-models.md), and cockpit
// reads the same files. The deck has no value of its own but FALLBACK_SETTING.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pluginScript } from './plugin-cache.js';

export const COMPONENT_ID = 'loom-works';
export const DECLARATION_FILE = 'loom-activities.json';

/** The activities of loom-works that the deck launches. The ones of a run with a Run Plan are not here. */
export type ActivityId = 'chat' | 'preflight' | 'run-judgment' | 'recap-checkpoint' | 'orchestrator' | 'create-task';

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export interface ModelSetting {
  /** The full id of a model, or an alias of the CLI. */
  model: string;
  effort: EffortLevel;
}

/** What one level of the precedence says; a level can choose only one of the two values. */
export type PartialSetting = Partial<ModelSetting>;

/** An installation without a readable declaration still opens its conversations, with a warning. */
export const FALLBACK_SETTING: ModelSetting = { model: 'opus', effort: 'medium' };

// It cannot begin with `-`, which the CLI would read as an option. An unknown id is valid: the CLI knows the models.
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/;

export const isModelName = (value: unknown): value is string => typeof value === 'string' && MODEL_PATTERN.test(value);

export const isEffortLevel = (value: unknown): value is EffortLevel =>
  typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value);

/** The two values on a line of text; a deck or a state of an older version has no effort. */
export const modelLabel = ({ model, effort }: { model: string; effort?: string }): string =>
  effort ? `${model} ${effort}` : model;

/** For each value the first level that has it. */
export function firstSetting(...levels: ReadonlyArray<PartialSetting | null | undefined>): ModelSetting {
  const found: PartialSetting = {};
  for (const level of levels) {
    found.model ??= level?.model;
    found.effort ??= level?.effort;
  }
  return { model: found.model ?? FALLBACK_SETTING.model, effort: found.effort ?? FALLBACK_SETTING.effort };
}

/** The valid values of an object that comes from a file, from the environment or from another process. */
export function readSetting(source: { model?: unknown; effort?: unknown }, sourceName: string, warnings: string[]): PartialSetting {
  const setting: PartialSetting = {};
  if (isModelName(source.model)) setting.model = source.model;
  else if (source.model !== undefined) warnings.push(`${sourceName}: modello non valido, ignorato: ${JSON.stringify(source.model)}`);
  if (isEffortLevel(source.effort)) setting.effort = source.effort;
  else if (source.effort !== undefined) {
    warnings.push(`${sourceName}: effort non valido, ignorato: ${JSON.stringify(source.effort)} (usa ${EFFORT_LEVELS.join('|')})`);
  }
  return setting;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The object of a JSON file; null when the file is missing. Any other fault is a warning. */
function readJsonObject(filePath: string, warnings: string[]): Record<string, unknown> | null {
  try {
    const content: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (isObject(content)) return content;
    warnings.push(`${filePath}: non è un oggetto JSON, ignorato`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warnings.push(`${filePath}: illeggibile, ignorato`);
  }
  return null;
}

type Environment = Readonly<Record<string, string | undefined>>;

const declarationPath = (env: Environment): string | null => env.LOOM_DECK_ACTIVITIES || pluginScript(DECLARATION_FILE);

const userFilePath = (env: Environment): string =>
  env.LOOM_DECK_USER_FILE || join(homedir(), '.claude', 'loom-works', 'loom-works-user.json');

export interface LoadedSettings {
  settings: ReadonlyMap<string, ModelSetting>;
  warnings: string[];
}

function userChoices(filePath: string, warnings: string[]): Record<string, unknown> {
  const activities = readJsonObject(filePath, warnings)?.activities;
  const choices = isObject(activities) ? activities[COMPONENT_ID] : undefined;
  return isObject(choices) ? choices : {};
}

/** The setting of every declared activity: the choice of the user, else the default of the declaration. */
export function loadActivitySettings(env: Environment = process.env): LoadedSettings {
  const warnings: string[] = [];
  const settings = new Map<string, ModelSetting>();
  const filePath = declarationPath(env);
  const declaration = filePath === null ? null : readJsonObject(filePath, warnings);
  if (!Array.isArray(declaration?.activities)) {
    const { model, effort } = FALLBACK_SETTING;
    warnings.push(`attività del plugin ${COMPONENT_ID} non dichiarate: ogni conversazione nuova parte con ${model} ${effort}`);
    return { settings, warnings };
  }
  const userFile = userFilePath(env);
  const choices = userChoices(userFile, warnings);
  for (const activity of declaration.activities.filter(isObject)) {
    const activityId = String(activity.id);
    const choice = isObject(choices[activityId]) ? choices[activityId] : {};
    settings.set(activityId, firstSetting(
      readSetting(choice, `${userFile}: ${COMPONENT_ID}.${activityId}`, warnings),
      readSetting(activity, `${filePath}: ${activityId}`, warnings),
    ));
  }
  return { settings, warnings };
}

/** The families of models in the order of the buttons of the deck: a button is as wide as its name on every version. */
export const MODEL_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'] as const;

/** The place of the family of a model among the buttons; -1 for a model of another family. */
export const familyIndex = (model: string): number =>
  MODEL_FAMILIES.findIndex((family) => model.toLowerCase().includes(family));

/** The model of a button: the version in use for its own family, and the alias for the others. */
export const modelOfButton = (buttonIndex: number, modelInUse: string): string =>
  familyIndex(modelInUse) === buttonIndex ? modelInUse : MODEL_FAMILIES[buttonIndex]!;
