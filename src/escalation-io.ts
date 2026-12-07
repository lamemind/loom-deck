// L'I/O vero dell'escalation: il processo della coda, la notifica, la fine
// forzata di una session. Il test usa un `EscalationIo` proprio.
import { fileURLToPath } from 'node:url';
import { ledgerDir } from './escalation-ledger.js';
import { queueLog } from './escalation-state.js';
import type { EscalationIo } from './escalation.js';
import { HEADLESS_DROP_ENV } from './headless.js';
import { launchDetached, realHeadlessIo } from './headless-io.js';
import { dropEnv } from './session-env.js';
import { notifyDone } from './spawn.js';

const COMMAND = fileURLToPath(new URL('./loom-deck-escalate.js', import.meta.url));

/** Il processo è il capo del proprio gruppo (`launchDetached`): il segnale al
 *  gruppo raggiunge anche i comandi che ha lanciato. Su Windows i gruppi non ci
 *  sono. */
function kill(pid: number): void {
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, 'SIGTERM');
  } catch {
    // già finito
  }
}

export function realEscalationIo(): EscalationIo {
  const headless = realHeadlessIo();
  return {
    headless,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    ledger: ledgerDir(),
    self: { pid: process.pid, procStart: headless.procStartOf(process.pid) },
    startQueue: async (root, ancestor) => {
      const env = dropEnv(process.env, HEADLESS_DROP_ENV) as NodeJS.ProcessEnv;
      const started = await launchDetached(process.execPath, [COMMAND, 'worker', ancestor, '--root', root], {
        cwd: root,
        env,
        ...queueLog(root, ancestor),
      });
      return 'error' in started ? `il processo della coda non è partito: ${started.error}` : null;
    },
    kill,
    notify: (title, body) => void notifyDone(title, body),
  };
}
