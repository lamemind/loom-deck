// L'ESCALATION: la session di un antenato decide le segnalazioni di una task.
// Contratto nel plugin: `docs/escalation-format.md`.
//
// Chi chiede mette la richiesta in coda nel repo dell'antenato e torna subito.
// Un processo staccato, uno per antenato, prende le richieste una alla volta e
// per ognuna lancia una session headless nuova dell'antenato: due session
// insieme sullo stesso task file entrerebbero in conflitto. Il comando sta nel
// pacchetto del deck e funziona a deck spento, come `loom-deck-headless`.
//
// L'I/O verso l'esterno passa da `EscalationIo`; il disco del progetto no.
import { readFileSync } from 'node:fs';
import { configFilePath } from './config.js';
import { reserveSlot } from './escalation-ledger.js';
import {
  acquireLock,
  isOver,
  listRequests,
  lockHolder,
  newRequestId,
  nextRequest,
  pruneRequests,
  readDelivery,
  readRequest,
  releaseLock,
  writeRequest,
  type EscalationRequest,
  type EscalationSource,
  type ProcessMark,
} from './escalation-state.js';
import { openTaskTurn, pruneHeadless, turnOutcome, type HeadlessIo } from './headless.js';
import { readState, type Outcome } from './headless-state.js';
import { perimeterRootAt } from './perimeter-root.js';
import { normalizeSession } from './spawn-endpoint.js';
import type { ModelKind } from './spawn-catalog.js';
import { permissionMode } from './tab-compose.js';
import { PROJECT_SEPARATOR } from './tasks.js';

export const ESCALATION_MODEL: ModelKind = 'opus';
export const ESCALATION_KIND = 'escalation';
const SKILL = '/loom-works:decide-signals';

/** Oltre, la session dell'antenato si ferma: una session bloccata terrebbe
 *  ferma tutta la coda. */
export const TURN_MAX_MS = 30 * 60 * 1000;
export const TURN_POLL_MS = 2000;

/** Oltre, una richiesta ancora in coda non si serve più: il processo della coda
 *  è rimasto fermo, e l'utente ha già avuto modo di decidere. */
export const QUEUED_MAX_MS = 24 * 60 * 60 * 1000;

export interface EscalationIo {
  headless: HeadlessIo;
  sleep: (ms: number) => Promise<void>;
  /** La cartella del conto giornaliero (`escalation-ledger.ts`). */
  ledger: string;
  /** Il processo che esegue questo codice. */
  self: ProcessMark;
  /** Avvia il processo della coda; il motivo se non parte. */
  startQueue: (root: string, ancestor: string) => Promise<string | null>;
  kill: (pid: number) => void;
  notify: (title: string, body: string) => void;
}

export interface EscalationInput {
  ancestor: string;
  /** Il repo dell'antenato. */
  root: string;
  directives: string[];
  source: Omit<EscalationSource, 'project'>;
  report: string;
}

export type RequestReply =
  | { ok: true; request: EscalationRequest; ahead: number }
  | { ok: false; reason: string };

export function sourceName(source: EscalationSource): string {
  return `${source.project}${PROJECT_SEPARATOR}${source.task}`;
}

/** Il motivo per cui un turno headless nel progetto non può lavorare, o `null`:
 *  in ogni altro permission mode una chiamata aspetta un'approvazione che
 *  nessuno dà. */
export function unattendedProblem(root: string, io: HeadlessIo): string | null {
  let config: unknown = null;
  try {
    config = JSON.parse(readFileSync(configFilePath(root), 'utf8'));
  } catch {
    // senza file di progetto: `manual`
  }
  const mode = permissionMode({ env: io.env, config }, []);
  if (mode === 'auto' || mode === 'bypassPermissions') return null;
  return `permissionMode ${mode} in ${root}: in un turno headless nessuno approva i permessi`;
}

/**
 * Mette in coda la richiesta e si assicura che il processo della coda sia vivo.
 *
 * I rifiuti sono i casi in cui la session dell'antenato non si può lanciare nel
 * suo repo, e il limite giornaliero: chi chiede li riporta all'umano, e non cerca
 * un antenato più lontano.
 */
export async function requestEscalation(input: EscalationInput, io: EscalationIo): Promise<RequestReply> {
  const { root, ancestor } = input;
  if (!input.report.trim()) return { ok: false, reason: 'nessuna segnalazione da decidere' };
  const sessionId = normalizeSession(input.source.sessionId);
  if (sessionId === null || sessionId.length !== 36) {
    return { ok: false, reason: `sessionId della task non valido: '${input.source.sessionId}'` };
  }
  const from = perimeterRootAt(input.source.root, input.source.root);
  if (!from) return { ok: false, reason: `nessun progetto loom-works in ${input.source.root}` };
  const project = perimeterRootAt(root, root);
  if (!project) return { ok: false, reason: `nessun progetto loom-works in ${root}` };
  if (!project.taskExists(ancestor)) return { ok: false, reason: `${ancestor} non è nella lista task di ${project.projectId}` };
  const unattended = unattendedProblem(root, io.headless);
  if (unattended) return { ok: false, reason: unattended };

  const now = io.headless.now();
  pruneRequests(root, now);
  const request: EscalationRequest = {
    id: newRequestId(now),
    createdAt: now.toISOString(),
    ancestor,
    directives: input.directives,
    source: { ...input.source, sessionId, project: from.projectId },
    report: input.report,
    phase: 'queued',
  };
  const limit = reserveSlot(io.ledger, request.id, now);
  if (limit) return { ok: false, reason: limit };
  const ahead = listRequests(root, ancestor).filter((r) => !isOver(r)).length;
  writeRequest(root, request);
  const problem = await ensureQueue(root, ancestor, io);
  if (problem) {
    writeRequest(root, { ...request, phase: 'failed', endedAt: now.toISOString(), reason: problem });
    return { ok: false, reason: problem };
  }
  return { ok: true, request, ahead };
}

/**
 * Avvia il processo della coda, se nessuno la tiene. Chi chiede scrive la
 * richiesta PRIMA di guardare il lock, e il processo rilegge la coda DOPO averlo
 * lasciato: una richiesta arrivata mentre il processo finisce viene vista da uno
 * dei due.
 */
export async function ensureQueue(root: string, ancestor: string, io: EscalationIo): Promise<string | null> {
  if (lockHolder(root, ancestor, io.headless.running)) return null;
  return io.startQueue(root, ancestor);
}

/** Il processo della coda: serve le richieste dell'antenato finché ce ne sono. */
export async function runQueue(root: string, ancestor: string, io: EscalationIo): Promise<void> {
  while (nextRequest(root, ancestor)) {
    if (!acquireLock(root, ancestor, io.self, io.headless.running)) return;
    try {
      for (let request = nextRequest(root, ancestor); request; request = nextRequest(root, ancestor)) {
        await serve(root, request, io);
      }
    } finally {
      releaseLock(root, ancestor, io.self);
    }
  }
}

async function serve(root: string, request: EscalationRequest, io: EscalationIo): Promise<void> {
  const running = request.phase === 'running' ? request : await launch(root, request, io);
  if (running) await finish(root, running, io);
}

async function launch(root: string, request: EscalationRequest, io: EscalationIo): Promise<EscalationRequest | null> {
  if (io.headless.now().getTime() - Date.parse(request.createdAt) > QUEUED_MAX_MS) {
    fail(root, request, 'la richiesta è rimasta in coda più di un giorno', io);
    return null;
  }
  const sessionId = io.headless.newId();
  const running: EscalationRequest = {
    ...request,
    phase: 'running',
    sessionId,
    launchedAt: io.headless.now().toISOString(),
  };
  // Prima del lancio: se il processo muore a metà, il successivo ritrova la
  // session invece di lanciarne una seconda.
  writeRequest(root, running);
  pruneHeadless(root, io.headless);
  let refusal: string | null;
  try {
    const reply = await openTaskTurn(
      {
        sessionId,
        task: request.ancestor,
        kind: ESCALATION_KIND,
        model: ESCALATION_MODEL,
        note: `segnalazioni ${request.source.project} ${request.source.task}`,
        prompt: `${SKILL} ${request.ancestor} ${request.id}`,
        orchestrator: null,
      },
      root,
      io.headless,
    );
    refusal = reply.ok ? null : reply.reason;
  } catch (e) {
    refusal = e instanceof Error ? e.message : String(e);
  }
  if (refusal === null) return running;
  fail(root, running, `la session di ${request.ancestor} non è partita: ${refusal}`, io);
  return null;
}

/** Aspetta la fine della session dell'antenato e chiude la richiesta. */
async function finish(root: string, request: EscalationRequest, io: EscalationIo): Promise<void> {
  const deadline = Date.parse(request.launchedAt ?? request.createdAt) + TURN_MAX_MS;
  for (;;) {
    const state = readState(root, request.sessionId ?? '');
    if (!state) return fail(root, request, `la session di ${request.ancestor} non è mai partita`, io);
    const outcome = turnOutcome(root, state, io.headless);
    if (outcome.cls !== 'in corso') return settle(root, request, outcome, io);
    if (io.headless.now().getTime() >= deadline) {
      if (state.pid !== null) io.kill(state.pid);
      return fail(root, request, `la session di ${request.ancestor} non ha finito in ${TURN_MAX_MS / 60_000} minuti`, io);
    }
    await io.sleep(TURN_POLL_MS);
  }
}

function settle(root: string, request: EscalationRequest, outcome: Outcome, io: EscalationIo): void {
  if (outcome.cls === 'errore') {
    return fail(root, request, `la session di ${request.ancestor} è finita in errore: ${outcome.reason || 'senza motivo'}`, io);
  }
  if (outcome.cls === 'permesso negato') {
    const denied = (outcome.result?.denials ?? []).map((d) => `${d.tool} ${d.input}`.trim()).join('; ');
    return fail(root, request, `alla session di ${request.ancestor} è stato negato un permesso: ${denied}`, io);
  }
  if (!readDelivery(root, request.id)) {
    return fail(root, request, `la session di ${request.ancestor} si è chiusa senza consegnare la risposta`, io);
  }
  writeRequest(root, { ...request, phase: 'closed', endedAt: io.headless.now().toISOString() });
}

/** Chiude la richiesta e avvisa l'umano, a cui tornano le segnalazioni. Nessun
 *  secondo tentativo: ripetere una causa non capita ripete il guasto. */
function fail(root: string, request: EscalationRequest, reason: string, io: EscalationIo): void {
  writeRequest(root, { ...request, phase: 'failed', endedAt: io.headless.now().toISOString(), reason });
  const delivered = readDelivery(root, request.id) !== null;
  io.notify(
    `Segnalazioni di ${sourceName(request.source)}: ${delivered ? 'controlla la risposta' : 'aspettano te'}`,
    delivered ? `${reason}. La risposta era già stata consegnata.` : reason,
  );
}

/** La richiesta, col processo della coda riavviato se è morto prima di finirla. */
export async function followRequest(root: string, id: string, io: EscalationIo): Promise<EscalationRequest | null> {
  const request = readRequest(root, id);
  if (request && !isOver(request)) await ensureQueue(root, request.ancestor, io);
  return request;
}
