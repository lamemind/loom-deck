// `loom-deck-headless`, la riga di comando del turno headless: tre
// sottocomandi, `open`, `reply`, `status`.
//
// Un comando a sé del pacchetto, accanto a `loom-deck-spawn` e
// `loom-deck-close`, e non un verbo dell'endpoint: un canale
// headless non deve dipendere dalla TUI accesa, né da un socket che un deck
// riavviato può lasciare orfano. Qui i sottocomandi sono ammessi: il comando è
// nuovo, e su un pacchetto che non lo ha risponde «command not found».
//
// Gli argomenti di `open` sono quelli di `loom-deck-spawn` (`parseClientArgs`):
// l'orchestrator sceglie fra tab e headless cambiando il comando, non la grammatica.
//
// La logica sta in `headless.ts`; qui argv, attesa e stampa. L'ingresso vero è
// `loom-deck-headless.ts`, così il test esegue il client intero con un I/O
// finto.
import { resolve } from 'node:path';
import {
  openHeadless,
  replyHeadless,
  resolveSession,
  turnOutcome,
  type HeadlessIo,
  type TurnReply,
} from './headless.js';
import { headlessIds, readState, type HeadlessState, type Outcome } from './headless-state.js';
import { EFFORT_LEVELS, isEffortLevel, isModelName, modelLabel, type PartialSetting } from './activity-models.js';
import { parseClientArgs } from './spawn-client.js';
import { normalizeSession, requestKinds } from './spawn-endpoint.js';
import { findProjectRoot } from './tab-launch.js';

export const HEADLESS_USAGE = `uso: loom-deck-headless open <TaskID> <kind> [perimetro eseguibile] [--model <modello>] [--effort <livello>] [--note <testo>] [--context <testo | ->] [--orchestrator <id del perimetro orchestrabile> [--orchestrator-root <dir>]] [--root <dir>]
     loom-deck-headless reply <sessionId> <messaggio… | -> [--model <modello>] [--effort <livello>] [--orchestrator <id del perimetro orchestrabile> [--orchestrator-root <dir>]] [--root <dir>]
     loom-deck-headless status <sessionId> [--wait <secondi>] [--json] [--root <dir>]

Un turno di conversazione su una task SENZA tab: un processo claude -p staccato,
che finisce da solo a turno chiuso. open e reply tornano subito; l'esito lo dice
status. Nessuna tab, nessun cambio di finestra o di focus.

  open     apre la conversazione con un'azione del catalogo del deck, con titolo,
           modello, effort e binding del tasto del deck (override di progetto compresi)
             <kind>       ${requestKinds('headless').filter((k) => k !== 'none').join(' | ')}
             [perimetro eseguibile]
                          solo con run: DLV come in run-task, 1,3-5
             --context    testo in coda al prompt dell'azione, dopo una riga
                          vuota: il passo lo riceve fra le sue Note utente.
                          - lo legge da stdin. --note invece va nel titolo
           su un progetto permissionMode manual rifiuta run e checkpoint
  reply    manda il messaggio a una conversazione ferma del progetto e ne avvia
           il turno dopo (--resume); - legge il messaggio da stdin. Rifiutata se
           la conversazione ha un processo vivo, in una tab o headless
  status   l'esito dell'ultimo turno headless — in corso · turno chiuso ·
           permesso negato · errore — col testo finale del turno, preceduto
           dalle risposte precedenti se un lavoro in background lo ha riaperto
             --wait <s>  aspetta la fine del turno fino a <s> secondi
             --json      lo stato e l'esito come JSON

  sessionId   intero, o prefisso di almeno 8 caratteri
  --model     un id completo, per esempio claude-opus-5-6, o un alias
  --effort    ${EFFORT_LEVELS.join(' | ')}
              (assenti: open usa i valori dell'azione, reply quelli con cui la
              conversazione ha risposto)
  --orchestrator
              l'orchestrator che apre o risponde, con l'id del suo perimetro orchestrabile
              (T<numero>, epica o lista custom): il turno nasce con LOOM_ORCHESTRATOR.
              Vale per QUEL turno: un orchestrator lo dichiara a ogni reply.
              open e reply registrano nel sidecar la conversazione che li lancia
              (CLAUDE_CODE_SESSION_ID), e cockpit mostra chi gestisce quella aperta.
              reply rifiuta una conversazione passata all'utente, cioè una in cui
              l'utente ha scritto da cockpit
  --orchestrator-root
              la root del progetto del perimetro, quando il membro sta in un altro
              repo: il perimetro si verifica nella sua lista task, e il turno nasce
              con LOOM_ORCHESTRATOR=<id>·T<numero>, l'id del progetto del perimetro
  --root      root del progetto (assente = risalita fino a .claude/loom-works.json)

Un turno in corso si ferma con kill <pid>: il pid lo stampa status.

Uscite  open, reply  0 turno avviato · 1 rifiuto · 2 errore d'uso
        status       0 turno chiuso · 1 errore · 2 errore d'uso o sessione
                     ignota · 3 in corso · 4 permesso negato`;

/** Tetto di `--wait`: oltre l'ora è un errore di battitura. */
export const WAIT_MAX_S = 3600;

export const STATUS_EXIT: Readonly<Record<Outcome['cls'], number>> = {
  'turno chiuso': 0,
  errore: 1,
  'in corso': 3,
  'permesso negato': 4,
};

export interface HeadlessClientIo {
  cwd: string;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  readStdin: () => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  headless: HeadlessIo;
  /** Ogni quanto `status --wait` rilegge l'esito. */
  pollMs?: number;
}

type Common = { root: string | null; chosenSetting: PartialSetting; orchestrator?: string; orchestratorRoot?: string };
type Parsed =
  | { help: true }
  | { usage: string[] }
  | { cmd: 'open'; args: string[]; context?: string }
  | ({ cmd: 'reply'; session: string; words: string[] } & Common)
  | { cmd: 'status'; session: string; wait: number; json: boolean; root: string | null };

/** Le opzioni di `parseClientArgs` che prendono un valore: il valore passa
 *  intatto anche quando è a sua volta una parola come `--context`. */
const CLIENT_VALUE_OPTIONS = new Set(['--model', '--effort', '--note', '--orchestrator', '--root']);

/**
 * L'argv di `open`: `--context` qui, il resto a `parseClientArgs`.
 *
 * `--context` è di `loom-deck-headless` soltanto: `parseClientArgs` è anche il
 * parser di `loom-deck-spawn`, dove il prompt lo compone il deck e un testo
 * libero non ha dove andare. Il valore è il testo, o `-` per leggerlo da stdin.
 */
function parseOpenArgs(rest: readonly string[]): Parsed {
  const args: string[] = [];
  let context: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (CLIENT_VALUE_OPTIONS.has(a)) {
      args.push(a);
      if (i + 1 < rest.length) args.push(rest[++i]!);
      continue;
    }
    if (a !== '--context') {
      args.push(a);
      continue;
    }
    const v = rest[i + 1];
    if (v === undefined) return { usage: ['--context senza valore (il testo, o - per leggerlo da stdin)'] };
    if (context !== undefined) return { usage: ['--context ripetuto: il contesto è uno solo'] };
    context = v;
    i++;
  }
  return { cmd: 'open', args, ...(context !== undefined ? { context } : {}) };
}

/** L'argv di `reply` e `status`. Quello di `open` lo legge `parseOpenArgs`,
 *  poi `parseClientArgs`. */
export function parseHeadlessArgs(argv: readonly string[]): Parsed {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === '-h' || cmd === '--help') return { help: true };
  if (cmd === 'open') return parseOpenArgs(rest);
  if (cmd !== 'reply' && cmd !== 'status') return { usage: [`sottocomando ignoto: '${cmd}' (usa open | reply | status)`] };

  const positional: string[] = [];
  let root: string | null = null;
  const chosenSetting: PartialSetting = {};
  let orchestrator: string | undefined;
  let orchestratorRoot: string | undefined;
  let wait = 0;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '-h' || a === '--help') return { help: true };
    if (a === '--') {
      positional.push(...rest.slice(i + 1));
      break;
    }
    if (a === '--root' || a === '--model' || a === '--effort' || a === '--orchestrator' || a === '--orchestrator-root' || (cmd === 'status' && a === '--wait')) {
      const v = rest[i + 1];
      if (v === undefined) return { usage: [`${a} senza valore`] };
      i++;
      if (a === '--root') root = v;
      else if (a === '--orchestrator') {
        if (cmd !== 'reply') return { usage: ['--orchestrator vale con open e reply'] };
        if (!/^T\d+$/.test(v)) return { usage: [`--orchestrator: perimetro orchestrabile non valido: '${v}' (forma T<numero>)`] };
        orchestrator = v;
      } else if (a === '--orchestrator-root') {
        if (cmd !== 'reply') return { usage: ['--orchestrator-root vale con open e reply'] };
        orchestratorRoot = resolve(v);
      } else if (a === '--model') {
        if (cmd !== 'reply') return { usage: ['--model vale con open e reply'] };
        if (!isModelName(v)) return { usage: [`modello non valido: '${v}'`] };
        chosenSetting.model = v;
      } else if (a === '--effort') {
        if (cmd !== 'reply') return { usage: ['--effort vale con open e reply'] };
        if (!isEffortLevel(v)) return { usage: [`effort non valido: '${v}' (usa ${EFFORT_LEVELS.join('|')})`] };
        chosenSetting.effort = v;
      } else {
        if (!/^\d+$/.test(v) || Number(v) > WAIT_MAX_S) return { usage: [`--wait: secondi interi fra 0 e ${WAIT_MAX_S}`] };
        wait = Number(v);
      }
      continue;
    }
    if (cmd === 'status' && a === '--json') {
      json = true;
      continue;
    }
    if (a.startsWith('--')) return { usage: [`opzione ignota: ${a}`] };
    positional.push(a);
  }
  const [session, ...words] = positional;
  if (!session) return { usage: [`${cmd}: serve il sessionId`] };
  if (normalizeSession(session) === null) {
    return { usage: [`sessionId non valido: '${session}' (intero, o prefisso di almeno 8 caratteri esadecimali)`] };
  }
  if (cmd === 'status') {
    if (words.length) return { usage: [`argomenti in più: ${words.join(' ')}`] };
    return { cmd, session, wait, json, root };
  }
  if (!words.length) return { usage: ['reply: serve il messaggio (- per leggerlo da stdin)'] };
  if (orchestratorRoot && !orchestrator) return { usage: ['--orchestrator-root vale solo con --orchestrator'] };
  return {
    cmd,
    session,
    words,
    root,
    chosenSetting,
    ...(orchestrator ? { orchestrator } : {}),
    ...(orchestratorRoot ? { orchestratorRoot } : {}),
  };
}

export async function runHeadlessClient(argv: readonly string[], io: HeadlessClientIo): Promise<number> {
  const p = parseHeadlessArgs(argv);
  if ('help' in p) {
    io.stdout(`${HEADLESS_USAGE}\n`);
    return 0;
  }
  if ('usage' in p) return usage(io, p.usage);

  if (p.cmd === 'open') {
    const a = parseClientArgs(p.args, io.headless.env);
    if ('help' in a) {
      io.stdout(`${HEADLESS_USAGE}\n`);
      return 0;
    }
    if ('usage' in a) return usage(io, a.usage);
    let context: string | undefined;
    if (p.context !== undefined) {
      context = p.context === '-' ? await io.readStdin() : p.context;
      // Un contesto chiesto e vuoto è un guasto di chi compone la riga (un
      // heredoc vuoto, una variabile non espansa): il passo partirebbe senza
      // l'istruzione che chi lancia crede di avergli dato.
      if (!context.trim()) return usage(io, ['--context: testo vuoto']);
    }
    return reportStart(io, await openHeadless(a.request, rootOf(a.root, io), io.headless, context), 'open');
  }

  const root = rootOf(p.root, io);
  if (p.cmd === 'reply') {
    const message = p.words.length === 1 && p.words[0] === '-' ? await io.readStdin() : p.words.join(' ');
    return reportStart(
      io,
      await replyHeadless(p.session, message, root, io.headless, p.chosenSetting, p.orchestrator, p.orchestratorRoot),
      'reply',
    );
  }

  const prefix = normalizeSession(p.session)!;
  const found = resolveSession(p.session, headlessIds(root, prefix));
  if ('error' in found) {
    io.stderr(`loom-deck-headless: ${found.error.replace('nessuna conversazione', 'nessun turno headless di')}\n`);
    return 2;
  }
  const deadline = io.headless.now().getTime() + p.wait * 1000;
  for (;;) {
    const st = readState(root, found.sessionId);
    if (!st) {
      io.stderr(`loom-deck-headless: stato di ${found.sessionId.slice(0, 8)} illeggibile\n`);
      return 2;
    }
    const outcome = turnOutcome(root, st, io.headless);
    if (outcome.cls !== 'in corso' || io.headless.now().getTime() >= deadline) {
      io.stdout(p.json ? `${JSON.stringify({ state: st, outcome }, null, 2)}\n` : statusText(st, outcome, io.headless.now()));
      return STATUS_EXIT[outcome.cls];
    }
    await io.sleep(Math.min(io.pollMs ?? 1000, Math.max(0, deadline - io.headless.now().getTime())));
  }
}

function usage(io: HeadlessClientIo, lines: string[]): number {
  for (const line of lines) io.stderr(`loom-deck-headless: ${line}\n`);
  io.stderr(`${HEADLESS_USAGE}\n`);
  return 2;
}

function rootOf(root: string | null, io: HeadlessClientIo): string {
  return root ?? findProjectRoot(io.cwd) ?? io.cwd;
}

function reportStart(io: HeadlessClientIo, r: TurnReply, verb: 'open' | 'reply'): number {
  if (!r.ok) {
    io.stderr(`loom-deck-headless: ${verb} rifiutato: ${r.reason}\n`);
    return 1;
  }
  for (const w of r.warnings) io.stderr(`⚠ ${w}\n`);
  const st = r.state;
  io.stdout(
    [
      `✔ turno headless avviato (${verb === 'open' ? 'apertura' : `risposta, turno ${st.turn}`}) — nessuna tab`,
      `sessionId: ${st.sessionId}`,
      `task:      ${st.task ?? '(nessuna)'} · ${st.kind} · ${modelLabel(st)} · ${st.permissionMode}`,
      `titolo:    ${st.title}`,
      ...(st.orchestrator ? [`orchestrator:     ${st.orchestrator} (LOOM_ORCHESTRATOR)`] : []),
      `pid:       ${st.pid}`,
      `esito:     loom-deck-headless status ${st.sessionId.slice(0, 8)} [--wait <secondi>]`,
    ].join('\n') + '\n',
  );
  return 0;
}

function seconds(ms: number): string {
  return `${Math.round(ms / 1000)} s`;
}

export function statusText(st: HeadlessState, o: Outcome, now: Date): string {
  const lines = [
    `sessionId: ${st.sessionId}`,
    `task:      ${st.task ?? '(nessuna)'} · ${st.kind} · ${modelLabel(st)}`,
    `turno:     ${st.turn} · avviato ${st.startedAt} · pid ${st.pid ?? '-'}`,
  ];
  if (o.cls === 'in corso') {
    lines.push(`esito:     in corso · da ${seconds(now.getTime() - Date.parse(st.startedAt))}${o.reason ? ` (${o.reason})` : ''}`);
    return `${lines.join('\n')}\n`;
  }
  const took = o.result?.durationMs != null ? ` · ${seconds(o.result.durationMs)}` : '';
  lines.push(`esito:     ${o.cls}${took}`);
  if (o.cls === 'errore' && o.reason) lines.push(`motivo:    ${o.reason}`);
  if (o.result?.denials.length) {
    lines.push('permessi negati (riprendere in una tab per approvarli):');
    for (const d of o.result.denials) lines.push(`  - ${d.tool}: ${d.input}`);
  }
  if (o.result?.retriedDenials.length) {
    lines.push('rifiuti tecnici superati (la stessa chiamata è stata poi autorizzata):');
    for (const retriedDenial of o.result.retriedDenials) lines.push(`  - ${retriedDenial.tool}: ${retriedDenial.input}`);
  }
  if (o.result) {
    const earlierTexts = o.result.earlierTexts;
    if (earlierTexts.length) {
      lines.push('risposte precedenti al testo finale, dalla più vecchia:');
      earlierTexts.forEach((earlierText, textIndex) => {
        lines.push(`--- ${textIndex + 1}/${earlierTexts.length}`, earlierText);
      });
    }
    lines.push('testo finale:');
    lines.push(o.result.text || '(vuoto)');
  }
  return `${lines.join('\n')}\n`;
}
