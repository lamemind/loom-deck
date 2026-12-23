// The activities of the tests: a declaration of their own and no user file, so that neither the plugin installed on the PC
// nor the choices of the user change an outcome. `run.mjs` gives the same two paths to the processes of the suite.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelSetting } from '../src/activity-models.js';

export const ACTIVITY_ENV = {
  LOOM_DECK_ACTIVITIES: join(dirname(fileURLToPath(import.meta.url)), 'loom-activities.json'),
  LOOM_DECK_USER_FILE: '/non/esiste/loom-works-user.json',
};

export const highSetting = (model: string): ModelSetting => ({ model, effort: 'high' });
