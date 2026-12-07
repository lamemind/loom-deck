// `loom-deck-escalate`, la riga di comando dell'escalation.
//
// La logica sta in `escalation.ts`; qui argv, attesa e stampa. L'ingresso vero è
// `loom-deck-escalate.ts`.
import { resolve } from 'node:path';
import { DAILY_LIMIT } from './escalation-ledger.js';
import { deliver, markDelivered } from './escalation-delivery.js';
import { followRequest, requestEscalation, runQueue, sourceName, type EscalationIo } from './escalation.js';
import { isRequestId, readDelivery, readRequest, type EscalationPhase, type EscalationRequest } from './escalation-state.js';
import { findProjectRoot } from './tab-launch.js';

export const ESCALATE_USAGE = `uso: loom-deck-escalate request <TaskID dell'antenato> --root <dir> --from-task <TaskID> --from-root <dir> --from-session <sessionId> --skill <nome> --directive <id>...
     loom-deck-escalate status <richiesta> [--wait <secondi>] [--json] [--root <dir>]
     loom-deck-escalate show <richiesta> [--root <dir>]
     loom-deck-escalate deliver <richiesta> [--wait <secondi>] [--root <dir>]
     loom-deck-escalate delivered <richiesta> [--root <dir>]

Le segnalazioni del report di una task, decise dalla session di un suo antenato.
Le richieste stanno in coda nel repo dell'antenato, e un processo staccato lancia
una session headless alla volta per antenato, al massimo ${DAILY_LIMIT} al giorno in tutto.
Il deck non deve essere acceso.

  request  mette in coda la richiesta e torna subito; la sezione delle
           segnalazioni arriva da stdin
             --root          il repo dell'antenato
             --from-task     la task del report
             --from-root     il suo repo
             --from-session  la session a cui torna la risposta
             --skill         la skill del report
             --directive     una direttiva su cui l'antenato decide; si ripete
  status   a che punto è la richiesta: in coda · in corso · chiusa · fallita
             --wait <s>      aspetta la fine fino a <s> secondi
             --json          la richiesta come JSON
  show     la richiesta per chi la decide: la task, la session, le segnalazioni
  deliver  consegna la risposta, letta da stdin, alla session della task: un
           turno headless se è ferma, un messaggio alla tab se è aperta
             --wait <s>      aspetta fino a <s> secondi che il turno in corso
                             della session finisca
  delivered
           registra che il messaggio alla tab è partito

  --root   il repo dell'antenato (assente = risalita fino a .claude/loom-works.json)

Uscite  request  0 in coda · 1 rifiuto, le segnalazioni restano all'umano
        status   0 chiusa · 1 fallita · 3 in coda o in corso
        deliver  0 consegnata · 1 rifiuto · 3 la session della task lavora
                 ancora · 4 la session è in una tab: mandale il messaggio al nome
                 stampato, poi delivered
        delivered
                 0 registrata · 1 rifiuto
        tutti    2 errore d'uso, o richiesta ignota`;

/** Tetto di `--wait`: oltre le due ore è un errore di battitura. */
export const WAIT_MAX_S = 7200;

const PHASE_EXIT: Readonly<Record<EscalationPhase, number>> = { closed: 0, failed: 1, queued: 3, running: 3 };
const PHASE_LABEL: Readonly<Record<EscalationPhase, string>> = {
  closed: 'chiusa',
  failed: 'fallita',
  queued: 'in coda',
  running: 'in corso',
};

export interface EscalationClientIo {
  cwd: string;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  readStdin: () => Promise<string>;
  escalation: EscalationIo;
  /** Ogni quanto `--wait` rilegge la richiesta. */
  pollMs?: number;
}

const COMMANDS = ['request', 'status', 'show', 'deliver', 'delivered', 'worker'] as const;
type Command = (typeof COMMANDS)[number];

const VALUED: Readonly<Record<Command, readonly string[]>> = {
  request: ['--root', '--from-task', '--from-root', '--from-session', '--skill', '--directive'],
  status: ['--root', '--wait'],
  show: ['--root'],
  deliver: ['--root', '--wait'],
  delivered: ['--root'],
  worker: ['--root'],
};

interface Parsed {
  command: Command;
  subject: string;
  values: Map<string, string[]>;
  json: boolean;
}

export function parseEscalateArgs(argv: readonly string[]): Parsed | { help: true } | { usage: string } {
  const [name, ...rest] = argv;
  if (name === undefined || rest.concat(name).some((a) => a === '-h' || a === '--help')) return { help: true };
  const command = COMMANDS.find((c) => c === name);
  if (!command) return { usage: `sottocomando ignoto: '${name}'` };
  const values = new Map<string, string[]>();
  const positional: string[] = [];
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (VALUED[command].includes(a)) {
      const v = rest[++i];
      if (v === undefined || v === '') return { usage: `${a} senza valore` };
      values.set(a, [...(values.get(a) ?? []), v]);
    } else if (a === '--json' && command === 'status') json = true;
    else if (a.startsWith('--')) return { usage: `opzione ignota: ${a}` };
    else positional.push(a);
  }
  const [subject, ...extra] = positional;
  if (!subject) return { usage: `${command}: manca ${command === 'request' || command === 'worker' ? 'il TaskID' : 'la richiesta'}` };
  if (extra.length) return { usage: `argomenti in più: ${extra.join(' ')}` };
  const repeated = [...values].find(([k, v]) => k !== '--directive' && v.length > 1);
  if (repeated) return { usage: `${repeated[0]} ripetuto` };
  if (command === 'request' || command === 'worker') {
    if (!/^T\d+$/.test(subject)) return { usage: `TaskID non valido: '${subject}' (forma T<numero>)` };
    const missing = VALUED[command].find((o) => !values.has(o));
    if (missing) return { usage: `${command}: manca ${missing}` };
    const task = values.get('--from-task')?.[0];
    if (task !== undefined && !/^T\d+$/.test(task)) return { usage: `--from-task non valido: '${task}' (forma T<numero>)` };
  } else if (!isRequestId(subject)) return { usage: `richiesta non valida: '${subject}'` };
  const wait = values.get('--wait')?.[0];
  if (wait !== undefined && (!/^\d+$/.test(wait) || Number(wait) > WAIT_MAX_S)) {
    return { usage: `--wait: secondi interi fra 0 e ${WAIT_MAX_S}` };
  }
  return { command, subject, values, json };
}

export async function runEscalationClient(argv: readonly string[], io: EscalationClientIo): Promise<number> {
  const p = parseEscalateArgs(argv);
  if ('help' in p) {
    io.stdout(`${ESCALATE_USAGE}\n`);
    return 0;
  }
  if ('usage' in p) {
    io.stderr(`loom-deck-escalate: ${p.usage}\n${ESCALATE_USAGE}\n`);
    return 2;
  }
  const value = (name: string) => p.values.get(name)?.[0] ?? '';
  const given = value('--root');
  const root = given ? resolve(io.cwd, given) : (findProjectRoot(io.cwd) ?? io.cwd);

  if (p.command === 'worker') {
    await runQueue(root, p.subject, io.escalation);
    return 0;
  }
  if (p.command === 'request') {
    const reply = await requestEscalation(
      {
        ancestor: p.subject,
        root,
        directives: p.values.get('--directive')!,
        source: {
          task: value('--from-task'),
          root: resolve(io.cwd, value('--from-root')),
          sessionId: value('--from-session'),
          skill: value('--skill'),
        },
        report: await io.readStdin(),
      },
      io.escalation,
    );
    if (!reply.ok) return refuse(io, `richiesta rifiutata: ${reply.reason}`);
    io.stdout(`richiesta: ${reply.request.id}\ncoda:      ${reply.ahead} prima di questa\n`);
    return 0;
  }

  const request = readRequest(root, p.subject);
  if (!request) {
    io.stderr(`loom-deck-escalate: nessuna richiesta ${p.subject} in ${root}\n`);
    return 2;
  }
  if (p.command === 'show') {
    io.stdout(showText(request));
    return 0;
  }
  if (p.command === 'deliver') return runDeliver(root, request, Number(value('--wait') || 0), io);
  if (p.command === 'delivered') {
    const refusal = markDelivered(root, request, io.escalation);
    return refusal ? refuse(io, refusal) : 0;
  }
  const current = await waitRequest(root, request, Number(value('--wait') || 0), io);
  const delivery = readDelivery(root, current.id);
  io.stdout(p.json ? `${JSON.stringify({ ...current, delivery }, null, 2)}\n` : statusText(current, delivery !== null));
  return PHASE_EXIT[current.phase];
}

function refuse(io: EscalationClientIo, reason: string): number {
  io.stderr(`loom-deck-escalate: ${reason}\n`);
  return 1;
}

async function runDeliver(root: string, request: EscalationRequest, seconds: number, io: EscalationClientIo): Promise<number> {
  const reply = await deliver(root, request, await io.readStdin(), seconds * 1000, io.escalation);
  switch (reply.result) {
    case 'delivered':
      io.stdout('consegnata: la session della task ha un turno nuovo\n');
      return 0;
    case 'busy':
      io.stdout('la session della task lavora ancora: la risposta non è partita\n');
      return 3;
    case 'message':
      io.stdout(`la session della task è aperta in una tab: la risposta non è partita\nnome: ${reply.name}\n`);
      return 4;
    case 'refused':
      return refuse(io, `risposta non consegnata: ${reply.reason}`);
  }
}

async function waitRequest(root: string, first: EscalationRequest, seconds: number, io: EscalationClientIo): Promise<EscalationRequest> {
  const { headless, sleep } = io.escalation;
  const deadline = headless.now().getTime() + seconds * 1000;
  let request = first;
  for (;;) {
    request = (await followRequest(root, request.id, io.escalation)) ?? request;
    const left = deadline - headless.now().getTime();
    if (PHASE_EXIT[request.phase] !== 3 || left <= 0) return request;
    await sleep(Math.min(io.pollMs ?? 2000, left));
  }
}

export function statusText(request: EscalationRequest, delivered: boolean): string {
  const lines = [
    `richiesta: ${request.id}`,
    `antenato:  ${request.ancestor}${request.sessionId ? ` · session ${request.sessionId}` : ''}`,
    `task:      ${sourceName(request.source)} · session ${request.source.sessionId}`,
    `stato:     ${PHASE_LABEL[request.phase]}${delivered ? ' · risposta consegnata' : ''}`,
  ];
  if (request.reason) lines.push(`motivo:    ${request.reason}`);
  return `${lines.join('\n')}\n`;
}

export function showText(request: EscalationRequest): string {
  const { source } = request;
  return [
    `richiesta:  ${request.id}`,
    `task:       ${sourceName(source)} (${source.task} in ${source.root})`,
    `session:    ${source.sessionId}`,
    `skill:      ${source.skill}`,
    `antenato:   ${request.ancestor}`,
    `direttive:  ${request.directives.join(' ')}`,
    '',
    'segnalazioni:',
    request.report.trimEnd(),
    '',
  ].join('\n');
}
