// Dalla RICHIESTA allo spawn: una richiesta arrivata sull'endpoint
// diventa la stessa chiamata che parte dal tasto del deck.
//
// Il percorso è quello di `spawnForTask` (`actions.ts`), non una sua copia: la
// conversazione aperta così deve essere indistinguibile da una aperta a mano —
// binding nel sidecar scritto prima della tab, `--session-id` pinnato, titolo,
// modello con l'override di progetto. Qui sta solo ciò che il tasto non ha
// bisogno di fare, perché il deck lo sa già per costruzione quando c'è un umano
// davanti: che la task esista, che i DLV del perimetro eseguibile siano aperti, quale
// azione di catalogo corrisponde al kind.
//
// Nessuno stato React e nessuna rete: le dipendenze arrivano come funzioni
// (`SpawnRequestDeps`), così il test esegue il percorso intero con un
// `deck-run` vero e un terminale finto.
import type { ChildProcess } from 'node:child_process';
import { dlvPrompt, parseDeliverables } from './deliverables.js';
import { INTAB_MARKER, TITLE_MARKER, type Spawned } from './spawn.js';
import { specializeRecap, type ModelKind, type PromptKind } from './spawn-catalog.js';
import type { ResolvedSpawn } from './spawn-config.js';
import {
  CHANNEL_REFUSALS,
  kindRefusal,
  type ChannelRefusals,
  type RequestChannel,
  type SpawnReply,
  type SpawnRequest,
} from './spawn-endpoint.js';
import { memberOrchestrator } from './tab-args.js';
import type { PerimeterRoot } from './perimeter-root.js';
import { PROJECT_SEPARATOR, taskIsCustom, taskIsPerimeter } from './tasks.js';
import type { QueueCause } from './spawn-queue.js';
import type { WindowCheck } from './window-check.js';

/** Quanto il deck aspetta l'annuncio di `deck-run` prima di rispondere con un
 *  errore. `deck-run` compone in millisecondi; il margine copre l'avvio di node
 *  su una macchina carica, non uno spawn che può legittimamente durare. */
export const ANNOUNCE_TIMEOUT_MS = 15_000;

/** Ciò che serve a risolvere una richiesta in un'azione di catalogo: la task, il
 *  suo file, la terna dell'azione. Lo usano l'endpoint e `loom-deck-headless`,
 *  che apre lo stesso turno senza una tab. */
export interface SpawnPlanDeps {
  /** La task ha una riga in `tasks.md`. */
  taskExists: (id: string) => boolean;
  /** Il testo del task file, o `null` se non si trova. */
  taskText: (id: string) => string | null;
  /** La terna dell'azione di catalogo sulla task (default ← override). */
  defaults: (kind: PromptKind, taskId: string) => ResolvedSpawn;
  /** Il progetto nella root di un perimetro di un altro repo
   *  (`orchestratorRoot`), o `null` se la root non è un progetto loom-works.
   *  Assente = una richiesta con `orchestratorRoot` si rifiuta. */
  perimeterAt?: (root: string) => PerimeterRoot | null;
}

export interface SpawnRequestDeps extends SpawnPlanDeps {
  /** Il motivo per cui lo spawn è spento su questa piattaforma, o `null`. */
  spawnOff: () => string | null;
  /** Lo spawn del tasto: sidecar, poi `deck-run`. `null` se rifiutato.
   *  `orchestrator` è l'orchestrator che chiede, già verificato, o `null`.
   *  `sessionId` è quello già annunciato da una richiesta in coda;
   *  assente = lo sceglie lo spawn. */
  spawn: (
    id: string,
    model: ModelKind,
    note: string,
    prompt: string,
    orchestrator: OrchestratorOrigin | null,
    sessionId?: string,
  ) => { sessionId: string; spawned: Spawned } | null;
  /** La finestra in focus è del progetto? Assente = nessun controllo,
   *  dove la piattaforma non ce l'ha (`windowCheck` in `platform.ts`). Gira
   *  dopo le verifiche della richiesta e prima dello spawn: un `no` non apre
   *  la tab e non scrive il binding nel sidecar, che scrive `spawn`. */
  windowCheck?: () => Promise<WindowCheck>;
  /** Scrive la marca `origin: orchestrator` sull'orchestrator che passa le consegne,
   *  dopo lo spawn vero del successore. Assente = nessuna marca. */
  markHandoff?: (sessionId: string) => void;
  /** La coda degli spawn (`spawn-queue.ts`): sul `no` del controllo la
   *  richiesta va in coda invece di essere rifiutata, e anche a schermo bloccato,
   *  con la causa `locked`. Assente = rifiuto. */
  queue?: { enqueue: (req: SpawnRequest, plan: OkPlan, cause?: QueueCause) => Promise<SpawnReply> };
  announceTimeoutMs?: number;
}

/** The orchestrator that asks for a spawn: the id of its perimeter, which becomes
 *  `LOOM_ORCHESTRATOR`, and its `sessionId` when the client knows it. Both go into the
 *  sidecar (`appendOrchestrator`), where cockpit reads who manages the conversation. */
export interface OrchestratorOrigin {
  orchestrator: string;
  session?: string;
  /** La root del perimetro, per un orchestrator di un altro repo: accanto a
   *  `orchestrator`, che allora è `<id>·T<n>`. */
  root?: string;
}

/** Una richiesta risolta: il kind effettivo, la terna e il prompt col
 *  perimetro eseguibile, l'orchestrator da impostare, o il rifiuto col suo motivo. */
export type SpawnPlan =
  | {
      ok: true;
      kind: PromptKind;
      model: ModelKind;
      note: string;
      prompt: string;
      orchestrator: OrchestratorOrigin | null;
      /** L'orchestrator che passa le consegne, da marcare `origin: orchestrator`
       *  allo spawn del successore; solo col kind `orchestrator`. */
      handoff?: string;
    }
  | { ok: false; reason: string };

/** Un piano riuscito: ciò che la coda tiene fino allo spawn vero. */
export type OkPlan = Extract<SpawnPlan, { ok: true }>;

export async function handleSpawnRequest(req: SpawnRequest, deps: SpawnRequestDeps): Promise<SpawnReply> {
  const off = deps.spawnOff();
  if (off) return { ok: false, reason: off };
  const plan = planSpawnRequest(req, deps, 'endpoint');
  if (!plan.ok) return plan;

  // Dopo il piano: una richiesta sbagliata si rifiuta col suo motivo, che vale
  // in qualunque finestra, e il processo verso compass parte solo per uno
  // spawn che avverrebbe davvero.
  const check = deps.windowCheck ? await deps.windowCheck() : { ok: true as const };
  if ('refuse' in check) {
    // Il `no` mette in coda: la tab nasce al ritorno del focus, e la
    // risposta porta subito il `sessionId` che avrà la conversazione.
    if (deps.queue) return deps.queue.enqueue(req, plan);
    return { ok: false, reason: check.refuse };
  }
  // Schermo bloccato con compass abilitato: nessuna tab, che nascerebbe
  // nella finestra attiva mentre l'utente non c'è. Con la coda la richiesta
  // aspetta lo sblocco; senza, si rifiuta.
  if ('locked' in check) {
    if (deps.queue) return deps.queue.enqueue(req, plan, 'locked');
    return { ok: false, reason: check.locked };
  }
  return spawnPlanned(req, plan, deps, 'warning' in check ? check.warning : null);
}

/**
 * Lo spawn di una richiesta già pianificata: binding e tab via `deps.spawn`,
 * poi la risposta all'annuncio di `deck-run`.
 *
 * Un percorso solo per lo spawn immediato e per quello che esce dalla
 * coda al ritorno del focus: con `sessionId` la conversazione nasce col
 * `sessionId` che la risposta «in coda» ha già annunciato.
 */
export async function spawnPlanned(
  req: SpawnRequest,
  plan: OkPlan,
  deps: Pick<SpawnRequestDeps, 'spawn' | 'announceTimeoutMs' | 'markHandoff'>,
  warning: string | null = null,
  sessionId?: string,
): Promise<SpawnReply> {
  const { kind, model, note, prompt, orchestrator, handoff } = plan;
  const out = deps.spawn(req.task, model, note, prompt, orchestrator, sessionId);
  if (!out) return { ok: false, reason: 'spawn rifiutato dal deck' };
  const announced = await awaitAnnounce(out.spawned.child, deps.announceTimeoutMs ?? ANNOUNCE_TIMEOUT_MS);
  if ('error' in announced) return { ok: false, reason: announced.error };
  // La marca sull'orchestrator che passa le consegne, a successore annunciato:
  // esiste solo se un passaggio è partito davvero. Da una richiesta in coda si
  // scrive qui, allo spawn vero, come il binding.
  if (handoff && deps.markHandoff) deps.markHandoff(handoff);
  // `orchestrator` sempre nella risposta, anche `null`: è ciò che separa un
  // deck che lo conosce da uno più vecchio, che lo ignorerebbe in silenzio.
  const base = {
    ok: true as const,
    sessionId: out.sessionId,
    task: req.task,
    kind,
    model,
    prompt,
    orchestrator: orchestrator?.orchestrator ?? null,
    ...(handoff && deps.markHandoff ? { handoff } : {}),
    ...(warning ? { warning } : {}),
  };
  if ('inert' in announced) return { ...base, title: null, inTab: null, inert: true };
  return { ...base, title: announced.title, inTab: announced.inTab };
}

/**
 * La richiesta contro il progetto: il kind non è l'orchestrator, la task esiste, un
 * run non cade su una lista custom, il perimetro eseguibile è fatto di DLV aperti; poi l'azione di catalogo, la sua
 * terna e il prompt col perimetro eseguibile in coda.
 *
 * Separata dallo spawn perché la stessa richiesta apre anche un turno
 * headless (`loom-deck-headless open`): due copie di questi rifiuti
 * divergerebbero al primo ritocco, e il turno headless partirebbe dove la tab
 * è rifiutata.
 *
 * `refusals` è la tabella dei kind rifiutati per canale, `CHANNEL_REFUSALS` per
 * ogni chiamante del deck. Un parametro e non solo la costante perché un test
 * deve poter arrivare alle regole che stanno dietro un rifiuto — l'orchestrator
 * scartato sul kind `orchestrator` — senza dipendere dalla tabella del
 * momento.
 */
export function planSpawnRequest(
  req: SpawnRequest,
  deps: SpawnPlanDeps,
  channel: RequestChannel,
  refusals: ChannelRefusals = CHANNEL_REFUSALS,
): SpawnPlan {
  // Un kind che il canale non accetta (l'orchestrator, sul turno headless):
  // `PROMPT_KINDS` è la lista di `deck-run`, e la richiesta valida sulla stessa
  // lista. La regola sta in `kindRefusal`, che fa anche l'elenco dell'help dei
  // client. Prima della task: il motivo non dipende dalla task chiesta.
  const refused = kindRefusal(req.kind, channel, refusals);
  if (refused) return { ok: false, reason: refused };
  if (!deps.taskExists(req.task)) return { ok: false, reason: `${req.task} non è nella lista task del progetto` };
  const text = deps.taskText(req.task);
  // Prima del resto della task chiesta: un orchestrator che non è un
  // perimetro orchestrabile è un errore di chi chiama, qualunque sia il membro.
  let identity: { orchestrator: string; root?: string } | null = null;
  if (req.orchestrator) {
    const resolved = resolveOrchestrator(req.orchestrator, req.orchestratorRoot, deps);
    if ('reason' in resolved) return { ok: false, reason: resolved.reason };
    identity = resolved;
  }

  // Una lista custom non ha lavoro proprio: il run si rifiuta qui, senza
  // aprire una tab che `run-task` chiuderebbe con lo stesso rifiuto un turno di
  // modello dopo. Prima del perimetro eseguibile, perché il motivo vero è questo e
  // non i DLV che il file potrebbe portare.
  if (req.kind === 'run' && taskIsCustom(req.task, text)) {
    return { ok: false, reason: `${req.task} è una lista custom: il lavoro sta nei membri, niente run` };
  }

  // L'orchestrator che una richiesta apre è il successore di un passaggio di
  // consegne: un perimetro orchestrabile, come dal detail, e la richiesta porta chi passa le
  // consegne. Senza `from` l'orchestrator vecchio resterebbe non chiudibile dal
  // nuovo, e il passaggio a metà.
  if (req.kind === 'orchestrator') {
    if (!taskIsPerimeter(req.task, text)) return { ok: false, reason: `orchestrator ${req.task}: non è un'epica né una lista custom` };
    if (channel === 'endpoint' && !req.from) {
      return {
        ok: false,
        reason: 'orchestrator: la richiesta non porta il sessionId di chi passa le consegne (from), serve loom-deck-spawn dalla conversazione dell’orchestrator',
      };
    }
  }

  if (req.scope) {
    const bad = scopeProblem(req.task, text, req.scope);
    if (bad) return { ok: false, reason: bad };
  }

  // `recap` → la sotto-skill giusta, come fa il detail, dal task file già letto.
  // Senza task file resta `recap`, che il catalogo dati manda al recap della task.
  // Una lista custom va a `recap-epic` come un'epica: è il recap del perimetro orchestrabile.
  const kind = text === null ? req.kind : specializeRecap(req.kind, taskIsPerimeter(req.task, text));
  const d = deps.defaults(kind, req.task);
  // Il perimetro eseguibile in coda al prompt dell'azione `run` GIÀ RISOLTO, nella forma
  // del modo DLV del detail: un override di progetto sul prompt di `run` vale
  // anche qui.
  const prompt = req.scope ? dlvPrompt(d.prompt, req.scope) : (d.prompt ?? '');
  const model = req.model ?? d.model;
  const note = req.note ?? d.title ?? '';
  // Una conversazione che è a sua volta un orchestrator non riceve
  // l'orchestrator che la chiede. Qui e non solo in `composeTab`: dal deck il prompt
  // arriva a `deck-run` come testo letterale, e la composizione non vede il
  // kind. Vale anche sull'endpoint, per il successore di un passaggio di consegne.
  const orchestratorId = identity ? memberOrchestrator(kind, identity.orchestrator) : '';
  const orchestrator: OrchestratorOrigin | null = orchestratorId
    ? {
        orchestrator: orchestratorId,
        ...(req.orchestratorSession ? { session: req.orchestratorSession } : {}),
        ...(identity?.root ? { root: identity.root } : {}),
      }
    : null;
  return { ok: true, kind, model, note, prompt, orchestrator, ...(kind === 'orchestrator' && req.from ? { handoff: req.from } : {}) };
}

/**
 * Il motivo per cui `orchestrator` non può dichiararsi orchestrator di una
 * conversazione del progetto, o `null`. Un orchestrator è un perimetro orchestrabile: un'epica
 * o una lista custom con la sua riga in `tasks.md`. Una dichiarazione sbagliata darebbe
 * alla conversazione una riga dell'organigramma che nomina un orchestrator che non
 * c'è, e le negherebbe `AskUserQuestion` per niente.
 *
 * La usano l'apertura di una conversazione (`planSpawnRequest`, tab e
 * headless) e la risposta a una headless (`replyHeadless`), che dichiara
 * l'orchestrator a ogni turno.
 */
export function orchestratorRefusal(orchestrator: string, deps: Pick<SpawnPlanDeps, 'taskExists' | 'taskText'>): string | null {
  if (!deps.taskExists(orchestrator)) return `orchestrator ${orchestrator}: non è nella lista task del progetto`;
  if (!taskIsPerimeter(orchestrator, deps.taskText(orchestrator))) return `orchestrator ${orchestrator}: non è un'epica né una lista custom`;
  return null;
}

/**
 * L'identità che la conversazione riceve, o il motivo del rifiuto. Senza
 * `orchestratorRoot`, o con la root di questo stesso progetto, l'orchestrator è
 * `T<n>` e si verifica nella lista task del progetto. Con la root di un altro
 * progetto si verifica nella lista task di quella root, e l'identità diventa
 * `<id>·T<n>` con l'`id` di quel progetto: nel repo del membro un `T276` nudo
 * nominerebbe la T276 di questo progetto, che è un'altra task.
 */
export function resolveOrchestrator(
  orchestrator: string,
  orchestratorRoot: string | undefined,
  deps: Pick<SpawnPlanDeps, 'taskExists' | 'taskText' | 'perimeterAt'>,
): { orchestrator: string; root?: string } | { reason: string } {
  if (orchestratorRoot) {
    if (!deps.perimeterAt) return { reason: '--orchestrator-root: questo canale non apre membri di altri repo' };
    const perimeter = deps.perimeterAt(orchestratorRoot);
    if (!perimeter) {
      return { reason: `--orchestrator-root ${orchestratorRoot}: nessun progetto loom-works con un id (.claude/loom-works.json)` };
    }
    if (!perimeter.own) {
      const bad = orchestratorRefusal(orchestrator, perimeter);
      if (bad) return { reason: `${bad.replace('del progetto', `di ${perimeter.projectId}`)} (${orchestratorRoot})` };
      return { orchestrator: `${perimeter.projectId}${PROJECT_SEPARATOR}${orchestrator}`, root: perimeter.root };
    }
  }
  const bad = orchestratorRefusal(orchestrator, deps);
  return bad ? { reason: bad } : { orchestrator };
}

/** Il perimetro eseguibile chiesto contro i DLV del task file: un numero fuori lista o un
 *  DLV già chiuso li rifiuterebbe `run-task` nella tab, dopo averla aperta. Il
 *  deck li rifiuta prima, con lo stesso criterio (`task-deliverables.sh`). */
function scopeProblem(task: string, text: string | null, scope: readonly number[]): string | null {
  if (text === null) return `task file di ${task} non trovato: perimetro eseguibile non verificabile`;
  const dlvs = parseDeliverables(text);
  if (dlvs.length === 0) return `${task} non ha DLV`;
  const missing = scope.filter((n) => n > dlvs.length);
  if (missing.length) return `DLV fuori range in ${task}: ${missing.join(',')} (ne ha ${dlvs.length})`;
  const done = scope.filter((n) => dlvs[n - 1]!.done);
  if (done.length) return `DLV già chiusi in ${task}: ${done.join(',')}`;
  return null;
}

type Announced = { title: string | null; inTab: string } | { inert: true } | { error: string };

/**
 * L'annuncio di `deck-run`: la riga del titolo e quella del comando in-tab.
 *
 * La risposta parte all'annuncio: `deck-run` lo scrive quando ha
 * composto la tab e sta per aprirla. Un `deck-run` che esce PRIMA di annunciare
 * ha rifiutato gli argomenti o non è partito, e la tab non c'è.
 *
 * Un figlio senza stdout è lo spawn inerte dei test (`LOOM_DECK_NO_SPAWN`): non
 * annuncerà mai niente, e aspettarlo vorrebbe dire rispondere col timeout.
 */
export function awaitAnnounce(child: ChildProcess, timeoutMs: number): Promise<Announced> {
  if (!child.stdout) return Promise.resolve({ inert: true });
  const stdout = child.stdout;
  return new Promise((resolve) => {
    let buf = '';
    let title: string | null = null;
    let settled = false;
    const settle = (a: Announced) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdout.off('data', onData);
      child.off('error', onError);
      child.off('close', onClose);
      resolve(a);
    };
    const onData = (chunk: Buffer) => {
      buf += chunk.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.startsWith(TITLE_MARKER)) title = line.slice(TITLE_MARKER.length);
        else if (line.startsWith(INTAB_MARKER)) return settle({ title, inTab: line.slice(INTAB_MARKER.length) });
      }
    };
    const onError = (e: NodeJS.ErrnoException) => settle({ error: `deck-run non lanciabile (${e.code ?? String(e)})` });
    // `close` e non `exit`: `close` arriva dopo l'ultimo `data` dello stdout,
    // mentre `exit` può precederlo — un annuncio scritto e poi un'uscita veloce
    // si leggerebbero come un'uscita senza annuncio.
    const onClose = (code: number | null) =>
      settle({ error: `deck-run uscito con ${code ?? 'segnale'} prima di aprire la tab` });
    const timer = setTimeout(() => settle({ error: `nessun annuncio da deck-run entro ${timeoutMs} ms` }), timeoutMs);
    stdout.on('data', onData);
    child.on('error', onError);
    child.on('close', onClose);
  });
}
