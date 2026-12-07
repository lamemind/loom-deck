// La CONSEGNA della risposta di un antenato alla session della task. Il canale
// dipende da dove si trova quella session:
//
//  - senza un processo vivo: un turno headless nuovo (`replyHeadless`);
//  - in una tab: un messaggio, che solo un'altra conversazione sa mandare. Il
//    comando dice a quale nome, e la session dell'antenato registra la consegna
//    dopo averlo mandato;
//  - al lavoro in un turno headless: si aspetta la fine del turno. Il caso
//    normale è il turno che ha stampato il report, ancora in chiusura.
import { PROJECT_SEPARATOR } from './tasks.js';
import { readDelivery, writeDelivery, type EscalationRequest } from './escalation-state.js';
import { unattendedProblem, TURN_POLL_MS, type EscalationIo } from './escalation.js';
import { replyHeadless, turnOutcome } from './headless.js';
import { readState } from './headless-state.js';
import { processClass } from './live-sessions.js';

export type Target = { channel: 'reply' } | { channel: 'message'; name: string } | { channel: 'busy' };

export type DeliveryReply =
  | { result: 'delivered' }
  | { result: 'message'; name: string }
  | { result: 'busy' }
  | { result: 'refused'; reason: string };

/** Uno slash command nel messaggio farebbe partire la skill nella session che
 *  lo riceve, e lo script del flusso leggerebbe il turno come un passo di quella
 *  skill. */
const SLASH_COMMAND = /\/loom-works:/;

function targetOf(request: EscalationRequest, io: EscalationIo): Target {
  const { sessionId, root } = request.source;
  const live = io.headless.processes(sessionId);
  const tab = live.find((p) => processClass(p) === 'tab');
  if (tab) return { channel: 'message', name: tab.name };
  const last = readState(root, sessionId);
  if (live.length || (last && turnOutcome(root, last, io.headless).cls === 'in corso')) return { channel: 'busy' };
  return { channel: 'reply' };
}

/** Perché la risposta a questa richiesta non si può consegnare, o `null`. */
function closedProblem(root: string, request: EscalationRequest): string | null {
  if (request.phase !== 'running') return `la richiesta ${request.id} non è in corso (${request.phase})`;
  if (readDelivery(root, request.id)) return `la risposta a ${request.id} è già stata consegnata`;
  return null;
}

/** Consegna `message`, aspettando fino a `waitMs` che la session sia ferma. */
export async function deliver(
  root: string,
  request: EscalationRequest,
  message: string,
  waitMs: number,
  io: EscalationIo,
): Promise<DeliveryReply> {
  const closed = closedProblem(root, request);
  if (closed) return { result: 'refused', reason: closed };
  if (!message.trim()) return { result: 'refused', reason: 'messaggio vuoto' };
  if (SLASH_COMMAND.test(message)) {
    return { result: 'refused', reason: 'il messaggio nomina lo slash command di una skill: la session che lo riceve la eseguirebbe' };
  }
  const deadline = io.headless.now().getTime() + waitMs;
  let target = targetOf(request, io);
  while (target.channel === 'busy' && io.headless.now().getTime() < deadline) {
    await io.sleep(TURN_POLL_MS);
    target = targetOf(request, io);
  }
  if (target.channel === 'busy') return { result: 'busy' };
  if (target.channel === 'message') {
    return target.name
      ? { result: 'message', name: target.name }
      : { result: 'refused', reason: 'la session della task è aperta in una tab senza nome' };
  }
  const { source } = request;
  const unattended = unattendedProblem(source.root, io.headless);
  if (unattended) return { result: 'refused', reason: unattended };
  // L'orchestrator si dichiara a ogni turno: quello dell'ultimo turno resta la
  // guida anche di questo.
  const last = readState(source.root, source.sessionId);
  const reply = await replyHeadless(
    source.sessionId,
    message,
    source.root,
    io.headless,
    undefined,
    last?.orchestrator?.split(PROJECT_SEPARATOR).at(-1),
    last?.orchestratorRoot,
  );
  if (!reply.ok) return { result: 'refused', reason: reply.reason };
  writeDelivery(root, request.id, { channel: 'reply', at: io.headless.now().toISOString() });
  return { result: 'delivered' };
}

/** Registra la consegna di un messaggio alla tab; il motivo del rifiuto, o `null`. */
export function markDelivered(root: string, request: EscalationRequest, io: EscalationIo): string | null {
  const closed = closedProblem(root, request);
  if (closed) return closed;
  writeDelivery(root, request.id, { channel: 'message', at: io.headless.now().toISOString() });
  return null;
}
