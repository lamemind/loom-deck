// Il TURNO HEADLESS: una conversazione su una task che si apre e si porta
// avanti senza nessuna tab. Ogni turno è un processo `claude -p` che finisce da
// solo; il turno dopo è un processo nuovo con `--resume` sullo stesso
// transcript. Nessuna tab vuol dire nessun focus spostato e nessuna tastiera
// portata via all'utente che scrive altrove.
//
// Il comando sta nel pacchetto del deck e non nel plugin:
// catalogo delle azioni, modello, override di progetto, titolo e scrittura del
// sidecar restano una copia sola. Serve il deck installato, non acceso: niente
// endpoint, niente TUI.
//
// La conversazione è la stessa di una tab. Stessa terna di catalogo
// (`planSpawnRequest`, come l'endpoint), stesso titolo, permission mode,
// modello e `LOOM_TASK` (`composeTab`, come `deck-run`), stesso binding nel
// sidecar scritto PRIMA del processo. Quello che cambia è chi la esegue —
// un `claude -p` staccato, in una sessione propria, con l'output su file —
// e l'ambiente, ripulito di ciò che la tab non avrebbe (`HEADLESS_DROP_ENV`).
//
// L'I/O verso l'esterno (lancio, liveness, registro dei vivi) passa da
// `HeadlessIo`, così il test esegue apertura e risposta su un progetto finto
// con un `claude` finto. Il disco del progetto no: si legge e si scrive davvero,
// su cartelle temporanee.
import { readFileSync } from 'node:fs';
import { configFilePath } from './config.js';
import { planSpawnRequest, resolveOrchestrator, type OrchestratorOrigin } from './endpoint-spawn.js';
import { claudeEnv } from './git-bash.js';
import { firstSetting, isModelName, readSetting, type ModelSetting, type PartialSetting } from './activity-models.js';
import {
  classifyTurn,
  dropHeadlessState,
  errPath,
  headlessIds,
  headlessTouchedMs,
  outPath,
  parseTurnOutput,
  readState,
  readText,
  separateRetriedDenials,
  STATE_PROMPT_MAX,
  writeState,
  type HeadlessState,
  type Outcome,
} from './headless-state.js';
import type { SessionProcess } from './live-sessions.js';
import { loadSpawnCatalog, PROMPT_CATALOG, type CatalogEntry } from './prompt-catalog.js';
import { transcriptIds, transcriptSetting, transcriptText } from './sessions.js';
import { loadSpawnOverrides, resolveSpawnId, taskHoles } from './spawn-config.js';
import { normalizeSession, type SpawnRequest } from './spawn-endpoint.js';
import { orchestratorSessionOf } from './spawn-client.js';
import { deckArgs, resumeArgs } from './spawn.js';
import { bindSession, dropEnv, INHERITED_SESSION_ENV, type SessionBinding } from './session-env.js';
import { isHelpRequest, isUsageError, parseTabArgs } from './tab-args.js';
import { composeTab, permissionMode, type TabPlan } from './tab-compose.js';
import { appendNote, appendOrchestrator, appendSessionMeta, appendTaskBinding, loadSessionIndex } from './task-index.js';
import { perimeterRootAt, taskLookupAt } from './perimeter-root.js';
import { resolveTasksHome } from './tasks.js';

/**
 * Tutto ciò che il turno NON eredita da chi lo lancia.
 *
 *  - le variabili della conversazione che lancia (`INHERITED_SESSION_ENV`, la
 *    lista che il deck toglie a ogni `claude` che lancia): una headless la
 *    lancia di norma un orchestrator, cioè una conversazione;
 *  - `PTYXIS_PROFILE`: con il profilo, gli hook di stato del turno cambiano lo
 *    stato del PROGETTO in compass — `done` accende badge e suono, `end` lo
 *    riporta a `idle` cancellando l'`ask` di una tab vera. Una
 *    headless non ha una tab a cui badge e «Vai» possano portare;
 *  - `LOOM_TASK`: il binding di sessione di chi lancia. Il turno porta il
 *    proprio, o nessuno su una conversazione senza task;
 *  - `PROJECT_ROOT`: batte la cartella nella ricerca della root degli script del
 *    plugin, e un turno lanciato su un altro progetto scriverebbe in quello di
 *    chi lancia.
 */
export const HEADLESS_DROP_ENV: readonly string[] = [
  ...INHERITED_SESSION_ENV,
  'PTYXIS_PROFILE',
  'LOOM_TASK',
  'PROJECT_ROOT',
];

/** L'ambiente del turno: quello di chi lancia, meno `HEADLESS_DROP_ENV`, più
 *  `LOOM_TASK` sul ramo bound e `LOOM_ORCHESTRATOR` quando il comando dichiara
 *  l'orchestrator. Su Windows anche il bash di Git (`claudeEnv`), come ogni
 *  `claude` che il deck lancia. */
export function headlessEnv(
  env: Readonly<Record<string, string | undefined>>,
  binding: SessionBinding,
  platform: NodeJS.Platform,
  bash?: () => string | null,
): NodeJS.ProcessEnv {
  const out = bindSession(dropEnv(env, HEADLESS_DROP_ENV), binding) as NodeJS.ProcessEnv;
  return claudeEnv(platform, out, bash) ?? out;
}

/**
 * L'argv di un turno, dopo il nome del comando.
 *
 *  - `-p` e `--output-format json`: un turno, poi il processo finisce e scrive
 *    l'evento `result` su stdout, che il lanciatore ha rediretto su file;
 *  - `--permission-prompts none`: nessuno risponde a un prompt
 *    di permesso, e ciò che chiederebbe è negato e finisce nell'esito
 *    (`permission_denials`) invece di lasciare il processo appeso;
 *  - i flag della tab (`composeTab`), senza il prompt;
 *  - `--` e il testo: un testo che comincia con `-` sarebbe letto come
 *    un'opzione ignota, e il turno non partirebbe.
 */
export function headlessArgs(tabArgs: readonly string[], text: string): string[] {
  return ['-p', '--output-format', 'json', '--permission-prompts', 'none', ...tabArgs, '--', text];
}

export interface LaunchOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  outFile: string;
  errFile: string;
}

export interface HeadlessIo {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  /** Il lanciatore di `claude` (`claudeLauncher`). */
  claude: { cmd: string; prefix: string[] };
  now: () => Date;
  newId: () => string;
  /** Lancia il processo staccato, stdout e stderr sui due file; il pid, o il
   *  motivo per cui non è partito. */
  launch: (cmd: string, args: string[], opts: LaunchOptions) => Promise<{ pid: number } | { error: string }>;
  /** L'ora di avvio del processo (`/proc/<pid>/stat`), `''` dove non si legge. */
  procStartOf: (pid: number) => string;
  /** Il processo è ancora quello partito a `procStart`, e non è finito. */
  running: (pid: number, procStart: string) => boolean;
  /** I processi vivi della conversazione, di qualunque forma (registro). */
  processes: (sessionId: string) => SessionProcess[];
}

export type TurnReply = { ok: true; state: HeadlessState; warnings: string[] } | { ok: false; reason: string };

/** Quanto può restare uno stato senza pid prima di dirlo un lanciatore
 *  interrotto: il pid si scrive nei millisecondi dopo lo spawn. */
export const PENDING_MAX_MS = 60_000;

/** Quanto restano su disco i tre file di un turno finito. */
export const HEADLESS_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Il margine prima di togliere i file di un turno finito il cui
 * transcript non c'è. Un turno che fallisce prima del primo record (un CLI che
 * rifiuta gli argomenti) non lascia nessun transcript, e il suo esito è proprio
 * lo stderr da leggere con `status`: senza margine, l'`open` di un altro turno
 * lanciato subito dopo lo cancellerebbe prima che l'orchestrator lo legga.
 */
export const HEADLESS_ORPHAN_GRACE_MS = 10 * 60 * 1000;

/**
 * Le conversazioni headless del progetto i cui file di stato vanno
 * tolti: turno finito da più di `HEADLESS_KEEP_MS`, oppure finito e senza più
 * transcript (cancellato dal deck, o a mano).
 *
 * Un turno in corso non si tocca mai, nemmeno senza transcript: nei primi
 * istanti il transcript non esiste ancora. «In corso» è l'esito di `status`
 * (`turnOutcome`), compreso il turno in avvio senza pid. Uno stato illeggibile
 * resta: non si sa di che turno sia, e toglierlo non è la decisione di chi pulisce.
 */
export function staleHeadless(
  root: string,
  io: Pick<HeadlessIo, 'running' | 'now'>,
  transcripts: ReadonlySet<string>,
): string[] {
  const now = io.now().getTime();
  const stale: string[] = [];
  for (const id of headlessIds(root)) {
    const st = readState(root, id);
    if (!st) continue;
    if (turnOutcome(root, st, io).cls === 'in corso') continue;
    const age = now - headlessTouchedMs(root, id);
    if (age >= HEADLESS_KEEP_MS || (!transcripts.has(id) && age >= HEADLESS_ORPHAN_GRACE_MS)) stale.push(id);
  }
  return stale;
}

/**
 * Toglie i file di stato dei turni finiti (`staleHeadless`); gli id
 * puliti. La chiama `openHeadless`: pulisce chi scrive, quindi funziona anche a
 * deck spento, e l'orchestrator che lancia turni la tiene in moto da solo. Un errore
 * qui non ferma mai l'apertura del turno: i file restano al giro dopo.
 */
export function pruneHeadless(root: string, io: Pick<HeadlessIo, 'running' | 'now'>): string[] {
  try {
    const stale = staleHeadless(root, io, new Set(transcriptIds(root)));
    for (const id of stale) dropHeadlessState(root, id);
    return stale;
  } catch {
    return [];
  }
}

interface ProjectContext {
  tasksPath: string;
  tasksDir: string;
  config: unknown;
  catalog: Map<string, CatalogEntry>;
  catalogPath: string;
  /** What the declaration and the user file have of not valid. */
  warnings: string[];
}

function projectContext(root: string, io: HeadlessIo): ProjectContext {
  const { tasksPath, tasksDir } = resolveTasksHome(root);
  const catalogPath = io.env.LOOM_DECK_PROMPT_CATALOG || PROMPT_CATALOG;
  let config: unknown = null;
  try {
    config = JSON.parse(readFileSync(configFilePath(root), 'utf8'));
  } catch {
    // senza file di progetto: titolo `cc`, permission mode `manual`
  }
  const { entries: catalog, warnings } = loadSpawnCatalog(catalogPath, io.env);
  return { tasksPath, tasksDir, config, catalog, catalogPath, warnings };
}

/** La composizione della tab sugli argomenti di `deck-run`, senza tab: titolo,
 *  flag di `claude` e avvisi. Nessun gemello nel titolo (`twinTitle`): il
 *  carattere serve a ritrovare una TAB per titolo, e qui non ce n'è una. */
function compose(args: string[], ctx: ProjectContext, io: HeadlessIo): TabPlan {
  const req = parseTabArgs(args);
  if (isUsageError(req)) throw new Error(`argomenti di composizione rifiutati: ${req.lines.join(' ')}`);
  // Gli argomenti li compone il deck (`deckArgs`, `resumeArgs`), e un testo
  // dell'utente ci entra solo come valore di `--prompt` o `--title-note`:
  // un `--help` nudo è un guasto della composizione, non una domanda.
  if (isHelpRequest(req)) throw new Error(`argomenti di composizione rifiutati: --help fra ${args.join(' ')}`);
  return composeTab(req, {
    env: io.env,
    config: ctx.config,
    catalog: ctx.catalog,
    catalogPath: ctx.catalogPath,
    platform: io.platform,
    liveRequestedNames: [],
  });
}

/**
 * Lo stato del turno PRIMA del processo, poi con il suo pid.
 *
 * Il primo scritto c'è perché fra il lancio e la scrittura del pid il file
 * d'esito è già stato troncato: chi legge in quel mezzo troverebbe lo stato del
 * turno precedente (processo finito) e nessun esito, cioè un falso «errore».
 * Uno stato senza pid si legge «in corso» (`turnOutcome`).
 */
async function launchTurn(
  root: string,
  io: HeadlessIo,
  base: Omit<HeadlessState, 'startedAt' | 'pid' | 'procStart' | 'launchError'>,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<HeadlessState> {
  const pending: HeadlessState = { ...base, startedAt: io.now().toISOString(), pid: null, procStart: '' };
  writeState(root, pending);
  const r = await io.launch(io.claude.cmd, [...io.claude.prefix, ...args], {
    cwd: root,
    env,
    outFile: outPath(root, base.sessionId),
    errFile: errPath(root, base.sessionId),
  });
  const st: HeadlessState =
    'pid' in r
      ? { ...pending, pid: r.pid, procStart: io.procStartOf(r.pid) }
      : { ...pending, launchError: r.error };
  writeState(root, st);
  return st;
}

/**
 * Il prompt del turno con il contesto di chi lancia in coda.
 *
 * Il prompt dell'azione è uno slash command (`/loom-works:preflight-task T9`):
 * tutto ciò che segue il nome del comando, righe a capo comprese, arriva alla
 * skill come argomenti, e la skill lo legge nelle sue «Note utente». Il
 * contesto si accoda dopo una riga vuota, così resta un blocco a sé sotto l'id
 * della task. È il canale per un'istruzione al passo: `--note` scrive nel
 * titolo della conversazione, e il passo non la riceve mai.
 *
 * Un contesto vuoto o di soli spazi non cambia il prompt.
 */
export function withContext(prompt: string, context?: string): string {
  const text = context?.trim();
  return text ? `${prompt}\n\n${text}` : prompt;
}

function clip(text: string): string {
  const cps = [...text];
  return cps.length <= STATE_PROMPT_MAX ? text : `${cps.slice(0, STATE_PROMPT_MAX).join('')}…`;
}

/**
 * Apre una conversazione headless su una task: la stessa richiesta di
 * `loom-deck-spawn`, eseguita senza tab.
 *
 * I rifiuti, in ordine: un'azione senza prompt (`none`, o un override che lo
 * svuota) non ha un turno da eseguire; i rifiuti di `planSpawnRequest`
 * (l'orchestrator, task assente, run su una lista custom, perimetro eseguibile);
 * `run` e `checkpoint` su un progetto `manual` — un canale senza nessuno che guarda non allarga il
 * permesso che il progetto ha dichiarato, e in `manual` ogni comando di un run
 * sarebbe negato.
 *
 * `context` è il testo che chi lancia accoda al prompt dell'azione
 * (`withContext`), solo qui e non sull'endpoint: il prompt della tab lo compone
 * il deck dal catalogo, e una richiesta di spawn non porta testo libero.
 */
export async function openHeadless(
  req: SpawnRequest,
  root: string,
  io: HeadlessIo,
  context?: string,
): Promise<TurnReply> {
  if (req.kind === 'none') {
    return { ok: false, reason: 'kind none: un turno headless senza prompt non ha niente da eseguire' };
  }
  pruneHeadless(root, io);
  const ctx = projectContext(root, io);
  const { entries: overrides, warnings: overrideWarnings } = loadSpawnOverrides(root);
  const plan = planSpawnRequest(req, {
    ...taskLookup(ctx),
    defaults: (kind, id) => resolveSpawnId(kind, overrides, ctx.catalog, taskHoles(ctx.tasksDir, id)),
    perimeterAt: (perimeterRoot) => perimeterRootAt(perimeterRoot, root),
  }, 'headless');
  if (!plan.ok) return plan;
  if (!plan.prompt) return { ok: false, reason: `l'azione ${plan.kind} non ha prompt (override di progetto?)` };

  const mode = permissionMode({ env: io.env, config: ctx.config }, []);
  if (mode === 'manual' && (plan.kind === 'run' || plan.kind === 'checkpoint')) {
    return {
      ok: false,
      reason: `permissionMode manual: ${plan.kind} rifiutato in headless, nessuno approverebbe i permessi (apri la task in una tab)`,
    };
  }

  const reply = await openTaskTurn(
    {
      sessionId: io.newId(),
      task: req.task,
      kind: plan.kind,
      modelSetting: plan.modelSetting,
      note: plan.note,
      prompt: withContext(plan.prompt, context),
      orchestrator: plan.orchestrator,
    },
    root,
    io,
  );
  if (!reply.ok) return reply;
  const planWarnings = plan.warning ? [plan.warning] : [];
  return { ...reply, warnings: [...planWarnings, ...ctx.warnings, ...overrideWarnings, ...reply.warnings] };
}

/** Il primo turno di una conversazione nuova su una task, già deciso. */
interface TaskTurn {
  sessionId: string;
  task: string;
  kind: string;
  modelSetting: ModelSetting;
  note: string;
  prompt: string;
  orchestrator: OrchestratorOrigin | null;
}

/** Scrive il binding nel sidecar e lancia il turno. I rifiuti spettano a chi
 *  chiama. */
async function openTaskTurn(turn: TaskTurn, root: string, io: HeadlessIo): Promise<TurnReply> {
  const { sessionId, task, kind, modelSetting, note, prompt, orchestrator } = turn;
  const ctx = projectContext(root, io);
  const tab = compose(deckArgs(task, sessionId, modelSetting, note, '', orchestrator?.orchestrator), ctx, io);

  // Il binding prima del processo, con gli stessi campi del tasto del deck
  // (`spawnForTask`), più il modello: una risposta lo ritrova anche
  // prima che il transcript ne nomini uno. Il sidecar riceve anche l'orchestrator
  // che apre il turno, come in uno spawn dall'endpoint.
  appendTaskBinding(root, sessionId, task);
  if (orchestrator) appendOrchestrator(root, sessionId, orchestrator.orchestrator, orchestrator.session, orchestrator.root);
  if (note) appendNote(root, sessionId, note);
  appendSessionMeta(root, sessionId, { model: modelSetting.model });

  const state = await launchTurn(
    root,
    io,
    {
      sessionId,
      task,
      kind,
      ...modelSetting,
      title: tab.title,
      permissionMode: permissionMode({ env: io.env, config: ctx.config }, []),
      turn: 1,
      prompt: clip(prompt),
      ...orchestratorField(tab),
      ...(orchestrator?.root ? { orchestratorRoot: orchestrator.root } : {}),
    },
    headlessArgs(tab.claudeArgs, prompt),
    headlessEnv(io.env, { task, orchestrator: tab.sessionEnv.LOOM_ORCHESTRATOR ?? null }, io.platform),
  );
  if (state.launchError) return { ok: false, reason: state.launchError };
  return { ok: true, state, warnings: tab.warnings };
}

/** Le due letture della lista task che servono a un piano e a un orchestrator
 *  dichiarato: la riga in `tasks.md` e il task file. */
function taskLookup(ctx: ProjectContext) {
  return taskLookupAt(ctx.tasksPath, ctx.tasksDir);
}

/** L'orchestrator del turno nello stato su disco, come `LOOM_ORCHESTRATOR` l'ha
 *  ricevuto dalla composizione: assente se il turno non ne ha. */
function orchestratorField(tab: TabPlan): { orchestrator?: string } {
  return tab.sessionEnv.LOOM_ORCHESTRATOR ? { orchestrator: tab.sessionEnv.LOOM_ORCHESTRATOR } : {};
}

/** Un `sessionId` intero o un suo prefisso fra i candidati; il motivo del
 *  rifiuto se non ne indica esattamente uno. */
export function resolveSession(ref: string, candidates: readonly string[]): { sessionId: string } | { error: string } {
  const s = normalizeSession(ref);
  if (s === null) return { error: `sessione non valida: '${ref}' (sessionId, o prefisso di almeno 8 caratteri esadecimali)` };
  const hits = [...new Set(candidates.filter((c) => c.startsWith(s)))];
  if (hits.length === 1) return { sessionId: hits[0]! };
  if (hits.length === 0) return { error: `nessuna conversazione ${s} nel progetto` };
  return { error: `${s} indica ${hits.length} conversazioni: ${hits.map((h) => h.slice(0, 13)).join(', ')}` };
}

function describeProcess(p: SessionProcess): string {
  if (p.kind !== 'interactive') return `job ${p.kind}`;
  return p.entrypoint === 'sdk-cli' ? 'turno headless' : 'tab';
}

/**
 * Manda un messaggio a una conversazione ferma e ne avvia il turno successivo,
 * con `--resume`.
 *
 * La conversazione può essere nata headless o in una tab: basta che il progetto
 * ne abbia il transcript. Rifiutata se ha un processo vivo, di qualunque forma:
 * due processi sullo stesso transcript non devono esistere, e
 * una coda di messaggi non c'è.
 *
 * Task, nota, modello ed effort vengono da dove li prende il deck quando la
 * riprende in una tab: il binding e la nota dal sidecar, il modello e l'effort dal
 * transcript, poi dallo stato del turno precedente e dal sidecar, poi
 * dall'attività di una chat senza un'azione.
 *
 * `orchestrator` is the orchestrator that answers, which every turn declares
 * (`reply --orchestrator`): a turn is a new process, `SessionStart` fires at every
 * `--resume`, and without it the turn would have no `LOOM_ORCHESTRATOR`, so no line of
 * the organigram. It is not read from the sidecar, and the reply records it there before
 * the process starts, as `open` does: from then on cockpit shows the conversation under
 * the one that has answered. A conversation that the user has taken by answering in
 * cockpit refuses every orchestrator. With `orchestratorRoot` the orchestrator is of
 * another repo, and the turn receives the identity `<id>·T<n>`, as `open` gives it.
 */
export async function replyHeadless(
  ref: string,
  message: string,
  root: string,
  io: HeadlessIo,
  chosenSetting: PartialSetting = {},
  orchestrator?: string,
  orchestratorRoot?: string,
): Promise<TurnReply> {
  if (!message.trim()) return { ok: false, reason: 'messaggio vuoto' };
  const prefix = normalizeSession(ref) ?? '';
  const found = resolveSession(ref, [...transcriptIds(root, prefix), ...headlessIds(root, prefix)]);
  if ('error' in found) return { ok: false, reason: found.error };
  const { sessionId } = found;
  const short = sessionId.slice(0, 8);

  const live = io.processes(sessionId);
  if (live.length) {
    const p = live[0]!;
    return {
      ok: false,
      reason: `${short} ha un processo vivo (pid ${p.pid}, ${describeProcess(p)}): una risposta parte solo a conversazione ferma`,
    };
  }
  const prev = readState(root, sessionId);
  if (prev && turnOutcome(root, prev, io).cls === 'in corso') {
    return { ok: false, reason: `${short} ha un turno headless in corso (pid ${prev.pid ?? 'in avvio'})` };
  }

  const ctx = projectContext(root, io);
  let identity: { orchestrator: string; root?: string } | null = null;
  if (orchestrator) {
    const resolved = resolveOrchestrator(orchestrator, orchestratorRoot, {
      ...taskLookup(ctx),
      perimeterAt: (perimeterRoot) => perimeterRootAt(perimeterRoot, root),
    });
    if ('reason' in resolved) return { ok: false, reason: resolved.reason };
    identity = resolved;
  }
  const index = loadSessionIndex(root);
  const task = index.bindings.get(sessionId) || null;
  // `--orchestrator` vuole una task (`parseTabArgs`): una conversazione spot non è un
  // membro di nessun perimetro orchestrabile, e il rifiuto qui dice perché invece del guasto
  // della composizione.
  if (orchestrator && !task) return { ok: false, reason: `${short} non è legata a una task: --orchestrator vale solo su un membro` };
  if (orchestrator && index.takenByUser.has(sessionId)) {
    return { ok: false, reason: `${short} è passata all'utente, che vi ha scritto da cockpit: le risposte spettano a lui` };
  }
  const note = index.notes.get(sessionId);
  const sidecarModel = index.models.get(sessionId);
  const modelSetting = firstSetting(
    chosenSetting,
    transcriptSetting(root, sessionId),
    prev && readSetting(prev, sessionId, []),
    isModelName(sidecarModel) ? { model: sidecarModel } : null,
    ctx.catalog.get(prev?.kind ?? 'bare')?.modelSetting ?? ctx.catalog.get('bare')?.modelSetting,
  );

  const tab = compose(resumeArgs(task, sessionId, modelSetting, note, identity?.orchestrator), ctx, io);
  if (identity) {
    appendOrchestrator(root, sessionId, identity.orchestrator, orchestratorSessionOf(io.env) ?? undefined, identity.root);
  }
  const state = await launchTurn(
    root,
    io,
    {
      sessionId,
      task,
      kind: prev?.kind ?? 'reply',
      ...modelSetting,
      title: tab.title,
      permissionMode: permissionMode({ env: io.env, config: ctx.config }, []),
      turn: (prev?.turn ?? 0) + 1,
      prompt: clip(message),
      ...orchestratorField(tab),
      ...(identity?.root ? { orchestratorRoot: identity.root } : {}),
    },
    headlessArgs(tab.claudeArgs, message),
    headlessEnv(io.env, { task, orchestrator: tab.sessionEnv.LOOM_ORCHESTRATOR ?? null }, io.platform),
  );
  if (state.launchError) return { ok: false, reason: state.launchError };
  return { ok: true, state, warnings: [...ctx.warnings, ...tab.warnings] };
}

/**
 * L'esito dell'ultimo turno, dai file su disco e dalla liveness del processo.
 *
 * Uno stato senza pid è un turno in avvio (`launchTurn`): «in corso» finché è
 * giovane, un lanciatore interrotto quando non lo è più.
 */
export function turnOutcome(root: string, st: HeadlessState, io: Pick<HeadlessIo, 'running' | 'now'>): Outcome {
  if (st.pid === null && !st.launchError) {
    const age = io.now().getTime() - Date.parse(st.startedAt);
    if (age < PENDING_MAX_MS) return { cls: 'in corso', result: null, reason: 'in avvio' };
    return { cls: 'errore', result: null, reason: 'lanciatore interrotto prima di scrivere il pid del turno' };
  }
  const parsedResult = parseTurnOutput(readText(outPath(root, st.sessionId)));
  const result = parsedResult?.denials.length
    ? separateRetriedDenials(parsedResult, transcriptText(root, st.sessionId))
    : parsedResult;
  const running = st.pid !== null && io.running(st.pid, st.procStart);
  return classifyTurn(st, result, running, readText(errPath(root, st.sessionId)));
}
