// `loom-deck-spawn`, il CLIENT dell'endpoint del deck: una conversazione
// Claude Code chiede al deck del proprio progetto di aprire una conversazione
// su una task, e il deck la apre come col tasto.
//
// Un comando a sé del pacchetto e non un sottocomando di `loom-deck`:
// `loom-deck` ignora gli argomenti e avvia la TUI, quindi un deck
// vecchio chiamato con un sottocomando partirebbe come TUI dentro la Bash della
// conversazione, mentre un comando che manca risponde «command not found».
//
// Una richiesta per invocazione, nessuna domanda e nessuna conferma: la conferma
// è già avvenuta nella conversazione che chiama.
//
// Uscite:
//   0  tab aperta (o spawn inerte, se il deck gira col freno dei test)
//   1  il deck ha risposto con un rifiuto, o non ha risposto in tempo
//   2  errore d'uso, nessuna richiesta partita
//   3  nessun deck in ascolto sull'indirizzo del progetto
//   4  in coda: su Linux la finestra in focus non è del progetto, o lo schermo
//      è bloccato, e la tab nasce quando una finestra del progetto torna in
//      focus. Lo stdout porta già il `sessionId` della conversazione e l'ora
//      di scadenza, non il titolo, che `deck-run` compone allo spawn. Non `0`:
//      `spawn-task` e l'orchestrator leggono `0` come «tab aperta, riga `titolo:`
//      presente». `4` è il primo codice libero: `0`–`3` li condivide
//      `loom-deck-close`
//
// La logica sta qui e l'ingresso in `loom-deck-spawn.ts`, così il test esegue il
// client intero contro un server vero senza lanciare un processo. Lo scambio sul
// socket sta in `endpoint-client.ts`, condiviso con `loom-deck-close`.
import { resolve } from 'node:path';
import { exchange, REPLY_TIMEOUT_MS, type ClientIo } from './endpoint-client.js';
import { EFFORT_LEVELS, isEffortLevel, isModelName, modelLabel } from './activity-models.js';
import {
  ENDPOINT_SINCE,
  endpointFor,
  normalizeSession,
  parseScope,
  requestKinds,
  type QueuedSpawn,
  type SpawnReply,
  type SpawnRequest,
} from './spawn-endpoint.js';
import { PROMPT_KINDS } from './tab-args.js';
import { findProjectRoot } from './tab-launch.js';

export const CLIENT_USAGE = `uso: loom-deck-spawn <TaskID> <kind> [perimetro eseguibile] [--model <modello>] [--effort <livello>] [--note <testo>] [--orchestrator <id del perimetro orchestrabile> [--orchestrator-root <dir>]] [--root <dir>]

Chiede al deck acceso sul progetto di aprire una conversazione sulla task, come
il tasto del deck: stesso binding, titolo, modello ed effort (override di
progetto compreso).

  <kind>       ${requestKinds('endpoint').join(' | ')}
               orchestrator: il successore di un orchestrator che passa le consegne, chiesto
               dalla conversazione dell'orchestrator — il deck marca chi chiede
               (CLAUDE_CODE_SESSION_ID) chiudibile dal successore
  [perimetro eseguibile]
               solo con run: DLV come in run-task, 1,3-5 (assente = tutti gli aperti)
  --model      un id completo, per esempio claude-opus-5-6, o un alias
  --effort     ${EFFORT_LEVELS.join(' | ')}
               (assenti = i valori dell'azione nel deck)
  --note       nota del titolo della tab (assente = il titolo dell'azione)
  --orchestrator
               l'orchestrator che chiede, con l'id del suo perimetro orchestrabile
               (T<numero>, epica o lista custom): la conversazione nasce con
               LOOM_ORCHESTRATOR, e il sidecar registra perimetro orchestrabile e
               sessione dell'orchestrator
  --orchestrator-root
               la root del progetto del perimetro, quando il membro sta in un altro
               repo: il deck verifica il perimetro nella sua lista task, e la
               conversazione riceve l'identità <id>·T<numero>
  --root       root del progetto (assente = risalita dalla cartella corrente
               fino a .claude/loom-works.json)

Uscite: 0 tab aperta · 1 rifiuto o nessuna risposta dal deck · 2 errore d'uso ·
3 nessun deck in ascolto sul progetto · 4 in coda: la tab nasce quando una
finestra del progetto torna in focus (sessionId e scadenza in stdout)`;

export { REPLY_TIMEOUT_MS, type ClientIo };

export type ClientArgs = { request: SpawnRequest; root: string | null } | { usage: string[] } | { help: true };

/**
 * Puro: nessun disco, nessuna rete.
 *
 * `env` serve solo con `--orchestrator` e col kind `orchestrator`: il `sessionId`
 * dell'orchestrator il client lo legge da sé (`CLAUDE_CODE_SESSION_ID`, l'ambiente
 * del tool Bash della conversazione che chiama), invece di chiederlo come
 * argomento che il modello dovrebbe ricopiare a ogni comando. Con
 * `--orchestrator`, assente o malformato = il campo non parte.
 */
export function parseClientArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): ClientArgs {
  const positional: string[] = [];
  let model: string | undefined;
  let effort: string | undefined;
  let note: string | undefined;
  let orchestrator: string | undefined;
  let orchestratorRoot: string | undefined;
  let root: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') return { help: true };
    if (a === '--model' || a === '--effort' || a === '--note' || a === '--orchestrator' || a === '--orchestrator-root' || a === '--root') {
      const v = argv[i + 1];
      if (v === undefined) return { usage: [`${a} senza valore`] };
      i++;
      if (a === '--model') model = v;
      else if (a === '--effort') effort = v;
      else if (a === '--note') note = v;
      else if (a === '--orchestrator') orchestrator = v;
      else if (a === '--orchestrator-root') orchestratorRoot = v;
      else root = v;
      continue;
    }
    if (a.startsWith('--')) return { usage: [`opzione ignota: ${a}`] };
    positional.push(a);
  }
  const [task, kind, scopeSpec, ...extra] = positional;
  if (!task || !kind) return { usage: ['servono <TaskID> e <kind>'] };
  if (extra.length) return { usage: [`argomenti in più: ${extra.join(' ')}`] };
  if (!/^T\d+$/.test(task)) return { usage: [`TaskID non valido: '${task}' (forma T<numero>)`] };
  if (!(PROMPT_KINDS as readonly string[]).includes(kind)) {
    return { usage: [`kind ignoto: '${kind}' (usa ${PROMPT_KINDS.join('|')})`] };
  }
  const request: SpawnRequest = { verb: 'spawn', task, kind: kind as SpawnRequest['kind'] };
  if (scopeSpec !== undefined) {
    if (kind !== 'run') return { usage: ['il perimetro eseguibile vale solo con kind run'] };
    const scope = parseScope(scopeSpec);
    if ('error' in scope) return { usage: [scope.error] };
    request.scope = scope.scope;
    if (scope.scopeFromRanges.length) request.scopeFromRanges = scope.scopeFromRanges;
  }
  if (model !== undefined) {
    if (!isModelName(model)) return { usage: [`modello non valido: '${model}'`] };
    request.model = model;
  }
  if (effort !== undefined) {
    if (!isEffortLevel(effort)) return { usage: [`effort non valido: '${effort}' (usa ${EFFORT_LEVELS.join('|')})`] };
    request.effort = effort;
  }
  if (note !== undefined) {
    if (/[\r\n]/.test(note)) return { usage: ['--note: una riga sola'] };
    request.note = note;
  }
  if (orchestrator !== undefined) {
    if (!/^T\d+$/.test(orchestrator)) return { usage: [`--orchestrator: perimetro orchestrabile non valido: '${orchestrator}' (forma T<numero>)`] };
    request.orchestrator = orchestrator;
    const session = orchestratorSessionOf(env);
    if (session) request.orchestratorSession = session;
  }
  // La root viaggia assoluta: il deck che la riceve dall'endpoint gira in
  // un'altra cartella di lavoro.
  if (orchestratorRoot !== undefined) {
    if (orchestrator === undefined) return { usage: ['--orchestrator-root vale solo con --orchestrator'] };
    request.orchestratorRoot = resolve(orchestratorRoot);
  }
  // L'orchestrator che passa le consegne è la conversazione che chiede: il
  // suo sessionId viene dall'ambiente, mai da un argomento, così una
  // conversazione marca solo sé stessa. Senza, il deck rifiuterebbe.
  if (kind === 'orchestrator') {
    const from = orchestratorSessionOf(env);
    if (!from) return { usage: ['kind orchestrator: serve CLAUDE_CODE_SESSION_ID, il sessionId dell’orchestrator che passa le consegne'] };
    request.from = from;
  }
  return { request, root };
}

/** Il `sessionId` della conversazione che chiama, se l'ambiente ne
 *  porta uno intero e ben formato; altrimenti `null`. */
export function orchestratorSessionOf(env: Readonly<Record<string, string | undefined>>): string | null {
  const sid = normalizeSession(env.CLAUDE_CODE_SESSION_ID);
  return sid !== null && sid.length === 36 ? sid : null;
}

/** L'avviso quando la richiesta dichiarava l'orchestrator e la risposta non
 *  lo riporta: il deck acceso è più vecchio e l'ha ignorato, la tab è aperta
 *  senza `LOOM_ORCHESTRATOR`. `null` se non c'è niente da dire. Una risposta con
 *  `orchestrator: null` viene da un deck che lo conosce e l'ha scartato di proposito
 *  (kind `orchestrator`): nessun avviso. */
export function orchestratorWarning(request: SpawnRequest, reply: Record<string, unknown>): string | null {
  if (!request.orchestrator || 'orchestrator' in reply) return null;
  return '⚠ LOOM_ORCHESTRATOR non impostata: il deck acceso è più vecchio, riavvialo';
}

export async function runClient(argv: readonly string[], io: ClientIo): Promise<number> {
  const args = parseClientArgs(argv, io.env);
  if ('help' in args) {
    io.stdout(`${CLIENT_USAGE}\n`);
    return 0;
  }
  if ('usage' in args) {
    for (const line of args.usage) io.stderr(`loom-deck-spawn: ${line}\n`);
    io.stderr(`${CLIENT_USAGE}\n`);
    return 2;
  }
  const root = args.root ?? findProjectRoot(io.cwd) ?? io.cwd;
  const ep = endpointFor(root, io.platform, io.env);
  const outcome = await exchange<SpawnReply>(ep, args.request, io.timeoutMs ?? REPLY_TIMEOUT_MS);

  if ('unreachable' in outcome) {
    io.stderr(
      `loom-deck-spawn: nessun deck in ascolto per ${root} (${ep.address}, ${outcome.unreachable}).\n` +
        `Apri il deck del progetto, o aggiornalo: l'endpoint c'è da loom-deck ${ENDPOINT_SINCE}.\n`,
    );
    return 3;
  }
  if ('failed' in outcome) {
    io.stderr(`loom-deck-spawn: ${outcome.failed}\n`);
    return 1;
  }
  const r = outcome.reply;
  if (!r.ok) {
    if (r.queued) {
      io.stdout(`${queuedLines(r.queued, root, io.now?.() ?? Date.now(), r.reason).join('\n')}\n`);
      return 4;
    }
    io.stderr(`loom-deck-spawn: il deck ha rifiutato: ${r.reason}\n`);
    return 1;
  }
  const lines = [
    r.inert
      ? `⚠ spawn inerte: il deck gira con LOOM_DECK_NO_SPAWN, nessuna tab aperta (${root})`
      : `✔ tab aperta dal deck di ${root}`,
    // La tab è aperta senza sapere se la finestra attiva era del
    // progetto: la conversazione lo deve poter dire all'utente.
    ...(r.warning ? [`⚠ ${r.warning}`] : []),
    // Uscita 0 lo stesso: la tab a questo punto esiste già.
    ...nonNull(orchestratorWarning(args.request, r)),
    `sessionId: ${r.sessionId}`,
    `task:      ${r.task} · ${r.kind} · ${modelLabel(r)}`,
    `prompt:    ${r.prompt || '(nessuno)'}`,
  ];
  if (r.orchestrator) lines.push(`orchestrator:     ${r.orchestrator} (LOOM_ORCHESTRATOR)`);
  if (r.handoff) lines.push(`consegne:  ${r.handoff} marcata origin orchestrator, chiudibile dal successore`);
  if (r.title !== null) lines.push(`titolo:    ${r.title}`);
  if (r.inTab !== null) lines.push(`in-tab:    ${r.inTab}`);
  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}

function nonNull(line: string | null): string[] {
  return line === null ? [] : [line];
}

/**
 * Lo stdout di una richiesta in coda (uscita `4`). Le righe col nome
 * in testa sono quelle di una tab aperta, così chi legge le cerca allo stesso
 * modo; manca `titolo:`, e c'è `scade:`.
 *
 * La prima riga porta il motivo che manda il deck, senza il suo
 * `in coda: ` in testa: la finestra in focus di un altro progetto e lo schermo
 * bloccato sono due attese diverse, e chi ha chiesto le deve poter dire
 * all'utente. La testa `⏳ in coda sul deck di <root>: ` resta fissa, ed è
 * quella che si cerca.
 *
 * L'ora di scadenza in ISO 8601 con lo scarto del fuso locale, più i minuti
 * che mancano: chi ha chiesto — un orchestrator — la confronta con l'ora di adesso,
 * e passata quell'ora senza l'evento `🆕 nuova sessione` dà la richiesta per
 * morta. Nessun evento arriva alla scadenza, perché il client è già uscito.
 */
export function queuedLines(q: QueuedSpawn, root: string, nowMs: number, reason: string): string[] {
  const at = new Date(q.expiresAt);
  const minutes = Math.max(0, Math.round((at.getTime() - nowMs) / 60_000));
  const lines = [
    `⏳ in coda sul deck di ${root}: ${reason.replace(/^in coda: /, '')}`,
    `sessionId: ${q.sessionId}`,
    `task:      ${q.task} · ${q.kind} · ${modelLabel(q)}`,
    `prompt:    ${q.prompt || '(nessuno)'}`,
  ];
  if (q.orchestrator) lines.push(`orchestrator:     ${q.orchestrator} (LOOM_ORCHESTRATOR)`);
  lines.push(`scade:     ${localIso(at)} (fra ${minutes} min)`);
  return lines;
}

export function localIso(d: Date): string {
  const two = (n: number) => String(Math.abs(n)).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return (
    `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` +
    `T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}` +
    `${sign}${two(Math.trunc(off / 60))}:${two(off % 60)}`
  );
}
