// Le RICHIESTE DI ESCALATION su disco: una task chiede a un suo antenato di
// decidere le segnalazioni del proprio report. Contratto nel plugin:
// `docs/escalation-format.md`.
//
// Sede: `<repo dell'antenato>/.claude/loom/escalation/`, fuori da git. Sta nel
// repo dell'antenato e non in quello della task perché task di progetti diversi
// possono avere lo stesso antenato, e la coda di un antenato è una sola.
//
// Ogni file ha un solo scrittore alla volta:
//   <id>.json            la richiesta: la crea chi chiede, poi la riscrive il
//                        processo della coda
//   <id>.delivery.json   la consegna della risposta: la scrive la session
//                        dell'antenato, col comando `deliver` o `delivered`
//   <T<n>>.lock          il processo della coda dell'antenato
//   <T<n>>.log/.err      il suo output
import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type EscalationPhase = 'queued' | 'running' | 'closed' | 'failed';

/** La task che chiede, e la session a cui torna la risposta. */
export interface EscalationSource {
  task: string;
  /** L'`id` del progetto della task. */
  project: string;
  root: string;
  sessionId: string;
  /** La skill del report. */
  skill: string;
}

export interface EscalationRequest {
  id: string;
  /** ISO 8601. */
  createdAt: string;
  /** La task dell'antenato, `T<n>` nel suo repo. */
  ancestor: string;
  /** Gli id delle direttive su cui l'antenato decide. */
  directives: string[];
  source: EscalationSource;
  /** La sezione delle segnalazioni, come il report la stampa. */
  report: string;
  phase: EscalationPhase;
  /** La session dell'antenato, da quando la richiesta è `running`. */
  sessionId?: string;
  launchedAt?: string;
  endedAt?: string;
  /** Perché la richiesta è `failed`. */
  reason?: string;
}

export interface Delivery {
  /** `reply` un turno headless della session, `message` un messaggio alla tab. */
  channel: 'reply' | 'message';
  at: string;
}

/** La prova che un processo è ancora lo stesso: il pid si ricicla, l'ora di
 *  avvio no. */
export interface ProcessMark {
  pid: number;
  procStart: string;
}

const REQUEST_ID = /^\d{8}T\d{9}Z-[0-9a-f]{8}$/;

export function escalationDir(root: string): string {
  return join(root, '.claude', 'loom', 'escalation');
}

export function requestPath(root: string, id: string): string {
  return join(escalationDir(root), `${id}.json`);
}

function deliveryPath(root: string, id: string): string {
  return join(escalationDir(root), `${id}.delivery.json`);
}

export function lockPath(root: string, ancestor: string): string {
  return join(escalationDir(root), `${ancestor}.lock`);
}

export function queueLog(root: string, ancestor: string): { outFile: string; errFile: string } {
  return { outFile: join(escalationDir(root), `${ancestor}.log`), errFile: join(escalationDir(root), `${ancestor}.err`) };
}

export function isRequestId(id: string): boolean {
  return REQUEST_ID.test(id);
}

/** L'id comincia con l'istante della richiesta: l'ordine dei nomi è l'ordine
 *  della coda. */
export function newRequestId(now: Date, suffix: string = randomBytes(4).toString('hex')): string {
  return `${now.toISOString().replace(/[-:.]/g, '')}-${suffix}`;
}

function writeAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

function readJson<T>(path: string): T | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return raw && typeof raw === 'object' ? (raw as T) : null;
  } catch {
    return null;
  }
}

export function writeRequest(root: string, request: EscalationRequest): void {
  mkdirSync(escalationDir(root), { recursive: true });
  writeAtomic(requestPath(root, request.id), request);
}

export function readRequest(root: string, id: string): EscalationRequest | null {
  if (!isRequestId(id)) return null;
  const request = readJson<EscalationRequest>(requestPath(root, id));
  return request && request.id === id ? request : null;
}

/** Le richieste del repo, nell'ordine della coda. */
export function listRequests(root: string, ancestor?: string): EscalationRequest[] {
  let files: string[];
  try {
    files = readdirSync(escalationDir(root));
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith('.json') && isRequestId(f.slice(0, -'.json'.length)))
    .sort()
    .map((f) => readRequest(root, f.slice(0, -'.json'.length)))
    .filter((r): r is EscalationRequest => r !== null && (ancestor === undefined || r.ancestor === ancestor));
}

export function isOver(request: EscalationRequest): boolean {
  return request.phase === 'closed' || request.phase === 'failed';
}

/** La prossima richiesta da servire. Una `running` viene prima di tutte: è la
 *  session che un processo della coda interrotto ha lasciato aperta. */
export function nextRequest(root: string, ancestor: string): EscalationRequest | null {
  const open = listRequests(root, ancestor).filter((r) => !isOver(r));
  return open.find((r) => r.phase === 'running') ?? open[0] ?? null;
}

export function writeDelivery(root: string, id: string, delivery: Delivery): void {
  writeAtomic(deliveryPath(root, id), delivery);
}

export function readDelivery(root: string, id: string): Delivery | null {
  return readJson<Delivery>(deliveryPath(root, id));
}

/** Quanto restano su disco i file di una richiesta finita. */
export const REQUEST_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** Toglie le richieste finite da più di `REQUEST_KEEP_MS`. */
export function pruneRequests(root: string, now: Date): void {
  for (const request of listRequests(root)) {
    if (!isOver(request) || now.getTime() - Date.parse(request.endedAt ?? request.createdAt) < REQUEST_KEEP_MS) continue;
    rmSync(requestPath(root, request.id), { force: true });
    rmSync(deliveryPath(root, request.id), { force: true });
  }
}

type Running = (pid: number, procStart: string) => boolean;

/** Il processo che tiene la coda dell'antenato, o `null` se nessuno è vivo. */
export function lockHolder(root: string, ancestor: string, running: Running): ProcessMark | null {
  const mark = readJson<ProcessMark>(lockPath(root, ancestor));
  return mark && running(mark.pid, mark.procStart) ? mark : null;
}

/**
 * Prende la coda dell'antenato; `false` se la tiene un processo vivo.
 *
 * Il lock nasce con `link`, che fallisce se il nome esiste e lo mostra già con
 * il suo contenuto: un file creato e poi scritto si leggerebbe vuoto nel mezzo,
 * e un secondo processo lo prenderebbe per abbandonato. Il lock di un processo
 * morto si sposta prima di crearne un altro; se lo spostato non è quello letto,
 * un altro processo l'ha appena preso, e si rimette al suo posto.
 */
export function acquireLock(root: string, ancestor: string, mark: ProcessMark, running: Running): boolean {
  mkdirSync(escalationDir(root), { recursive: true });
  const path = lockPath(root, ancestor);
  const mine = `${path}.${mark.pid}.tmp`;
  writeFileSync(mine, JSON.stringify(mark));
  try {
    if (tryLink(mine, path)) return true;
    const before = readText(path);
    const held = readJson<ProcessMark>(path);
    if (held && running(held.pid, held.procStart)) return false;
    const moved = `${path}.${mark.pid}.stale`;
    try {
      renameSync(path, moved);
    } catch {
      return tryLink(mine, path);
    }
    if (readText(moved) !== before) {
      tryLink(moved, path);
      rmSync(moved, { force: true });
      return false;
    }
    rmSync(moved, { force: true });
    return tryLink(mine, path);
  } finally {
    rmSync(mine, { force: true });
  }
}

/** Lascia la coda, solo se il lock è ancora di questo processo. */
export function releaseLock(root: string, ancestor: string, mark: ProcessMark): void {
  const path = lockPath(root, ancestor);
  const held = readJson<ProcessMark>(path);
  if (held && held.pid === mark.pid && held.procStart === mark.procStart) rmSync(path, { force: true });
}

function tryLink(from: string, to: string): boolean {
  try {
    linkSync(from, to);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}
