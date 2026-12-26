import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sanitize } from './width.js';

// SIDECAR sessionId ↔ taskId + sessionId ↔ origine del fork.
//
// Lo store JSONL di CC NON registra LOOM_TASK/taskId: la classificazione
// spot vs scoped non può derivare dal transcript. La verità è QUESTO indice,
// che il deck popola allo spawn — quando pinna `--session-id <uuid>` il
// sessionId è già noto, quindi il binding è deterministico.
//
// Lo spawn è il momento in cui il binding NASCE, non l'unico in cui si
// scrive: `taskId` è a tutti gli effetti un campo MUTABILE, come
// `pinned` e `note`, riassegnabile a posteriori dal deck. Il caso è quello di
// una conversazione aperta nuda per esplorare, che solo dopo si rivela lavoro
// di una task. L'append-only +
// last-wins per campo regge la riassegnazione esattamente come regge un re-pin,
// e la CANCELLAZIONE (torna spot) è la stringa vuota, gemella di `note:''`.
//
// Il sidecar ospita anche il LINEAGE del fork, per la stessa ragione:
// `--fork-session` produce un transcript che è una COPIA VERBATIM dell'origine
// (stessi uuid dei messaggi) e NON contiene da nessuna parte il sessionId di
// provenienza (verificato empiricamente). `parentUuid` incatena i messaggi
// dentro un transcript, non le sessioni fra loro: nel fork vale `null` esatto
// come nell'origine. Senza un record nostro, un fork è indistinguibile da una
// sessione qualunque — e siccome eredita il titolo, comparirebbe come riga
// gemella dell'originale.
//
// Store: project-local `<root>/.claude/loom/session-tasks.jsonl`,
// JSONL append-only. Append (non read-modify-write) = concurrency-safe fra
// spawn concorrenti; last-wins in lettura copre eventuali re-pin.
//
// Il record ha i campi OPZIONALI e indipendenti: un fork di sessione spot porta
// `forkOf` senza `taskId`, un normale spawn scoped l'inverso, un fork di sessione
// scoped entrambi. I lettori filtrano per campo → un record col solo
// `taskId` resta valido, nessuna migrazione.
//
// Il pin di una conversazione è un altro campo indipendente (`pinned`),
// stessa forma: keyed su sessionId, machine-local, scrittura immediata. È un
// campo MUTABILE (pin↔unpin nel tempo, non un fatto scritto una volta allo
// spawn): l'append-only + last-wins lo
// regge — l'unpin è un append `{sessionId, pinned:false}` che vince sull'ultimo
// `pinned:true`. Ogni toggle aggiunge una riga (churn trascurabile, azione umana).
//
// La NOTA (`note`) è un campo mutabile gemello di `pinned`: testo
// libero scritto dall'umano per dire cosa è quella conversazione, quando il
// titolo derivato non basta. Vive qui e non nel transcript per la stessa ragione
// del binding task: lo store di CC è di CC, non abbiamo un posto dove scrivere
// dentro un suo file. La cancellazione è un append di stringa VUOTA (`note:''`),
// non un record di tipo diverso — last-wins la fa vincere sull'ultima nota, come
// `pinned:false` vince sull'ultimo `pinned:true`.
//
// `title` e `model` sono campi DERIVATI del record: non li
// decide un umano né lo spawn, sono una COPIA di un dato che vive nel transcript
// di Claude Code e che il deck ha già in mano a ogni tick. Esistono perché
// compass non può leggere un transcript — gira dentro il processo di
// gnome-shell, e una lettura sincrona di qualche megabyte blocca il compositore,
// cioè l'intero desktop. Il sidecar è invece un file piccolo che compass già
// apre, quindi il dato deve arrivargli per questa via.
//
// Ne discende la forma: chi POSSIEDE il dato riempie i buchi quando passa (vedi
// `sidecarGaps` in `session-meta.ts`), invece di scriverlo al momento
// dell'azione umana — compass pinna da sé, dalla modale sulla conversazione in
// focus, e il titolo non lo conosce. Il campo è quindi EVENTUALMENTE
// CONSISTENTE: esiste una finestra in cui manca (chi legge deve avere un
// fallback), e invecchia se il possessore non gira — chi rinomina una
// conversazione cambia il titolo nel transcript, non qui.
//
// `live` è un campo DERIVATO che serve al deck stesso:
// marca l'ULTIMO INSIEME VIVO delle conversazioni del progetto, quello che il
// bottone `restore N sessions` riapre quando il deck riparte senza vive. Sta
// qui e non in un file dedicato perché il dato è per-conversazione e il sidecar
// ne ha già la grammatica; non sta in `.claude/loom-works.json` perché un id di
// conversazione vale solo sulla macchina che ha il transcript, e quel file è
// committato. Lo scrive la convergenza di `live-marks.ts`, mai un gesto umano.
//
// `origin` dice da dove è nata la conversazione. Il valore `endpoint` marca la
// conversazione aperta da una richiesta `spawn` sull'endpoint
// del deck: un'altra conversazione la può far
// chiudere col verbo `close`, mentre le conversazioni aperte a mano restano dell'umano.
// La marca segue il `sessionId`, non il processo: una conversazione ripresa dal
// deck resta chiudibile, una passata da un `/clear` (stesso processo,
// `sessionId` nuovo) o un fork no.
//
// Il valore `orchestrator` marca l'orchestrator che passa le
// consegne a un orchestrator nuovo. La scrive il deck dentro lo spawn del
// successore, sul `sessionId` di chi lo chiede (`from` della richiesta), e mai
// altrove: una conversazione aperta a mano diventa chiudibile da un'altra solo
// se è un orchestrator che ha passato le consegne davvero — il consenso l'utente lo
// ha dato lanciandola —, e una conversazione può marcare solo sé stessa.
//
// `orchestrator` and `orchestratorSession` say which orchestrator manages the
// conversation now: its perimeter, and the `sessionId` of the conversation that acts as
// orchestrator. The spawn of an orchestrator writes them (`--orchestrator`), and so does
// every headless reply of one, so a successor takes its place. The last record that names
// `orchestratorSession` wins. cockpit reads the field to show who manages a conversation,
// and writes it EMPTY when the user answers there: the conversation is of the user from
// then on, and `replyHeadless` refuses an orchestrator. Nobody reads the fields to decide
// the environment of a process: `LOOM_ORCHESTRATOR` follows the request, so a conversation
// that the user resumes is born without it.
//
// cockpit appends to this file as well: for a new conversation, `taskId` for a task or
// `object` for another file, and `forkOf` for a fork; `object` also when the user resumes
// from a file a conversation that has neither `taskId` nor `object`; for a pin, `pinned`;
// and the empty `orchestratorSession` of the takeover. `object` is written by cockpit only.
// The deck neither writes nor reads it, and a writer of this file must not give the name
// another meaning.
//
// The preparation of a work package, in loom-architect, appends to this file too, because
// `--orchestrator` accepts only an epic or a custom list. For each preflight that it launches
// it writes `orchestratorSession` without `orchestrator`, and `preparation`. It writes
// `orchestratorSession` EMPTY on the preflights that a later preparation replaces, so here
// they count as taken by the user.
//
// The flow script of the orchestrator, in the loom-works plugin, writes `orchestratorSession`
// EMPTY too, on the conversation of a step that the orchestrator abandons. A change to the
// name or to the meaning of `orchestratorSession` must reach the loom-works plugin,
// loom-architect and cockpit as well.

export interface SessionRecord {
  sessionId: string;
  /** Task a cui la sessione è legata (assente = spot; stringa vuota =
   *  binding cancellato, la sessione torna spot). */
  taskId?: string;
  /** sessionId dell'origine, se questa sessione nasce da un fork. */
  forkOf?: string;
  /** What a conversation of cockpit is about when it is not a task: the path of a file from the
   *  root of the project, with `#R<n>` at the end for one requirement of the file, as in
   *  `architecture/requirements/cockpit.md#R20`. Written by cockpit only. */
  object?: string;
  /** Pin/unpin della conversazione. true = pinnata, false = spinnata. */
  pinned?: boolean;
  /** Nota umana sulla conversazione. Stringa vuota = nota cancellata. */
  note?: string;
  /** Conversazione PRIORITARIA: ogni suo cambio di stato notevole produce
   *  banner e ding per-conversazione. true = marcata, false = smarcata. */
  priority?: boolean;
  /** Titolo mostrabile della conversazione, per un lettore che non può
   *  aprire il transcript (compass). È il RESIDUO del titolo, non il titolo
   *  grezzo: vedi `sidecarTitle` in `session-meta.ts`. Stringa vuota =
   *  cancellazione, come `note`. */
  title?: string;
  /** Il modello con cui la conversazione ha risposto, come sta sul transcript:
   *  serve a chi la riprende da fuori dal deck e passa `--model` a `deck-run`. I
   *  record di una versione precedente contengono un alias. Stringa vuota =
   *  cancellazione. */
  model?: string;
  /** La conversazione sta nell'ultimo insieme vivo del progetto.
   *  true = entrata, false = uscita. Un insieme vivo VUOTO non scrive niente:
   *  è ciò che fa sopravvivere l'ultimo insieme alla chiusura del deck. */
  live?: boolean;
  /** Da dove è nata la conversazione: `endpoint` = da una richiesta
   *  `spawn` sull'endpoint del deck. Scritto una volta, allo spawn.
   *  `orchestrator` = un orchestrator che ha passato le consegne: scritto
   *  sull'orchestrator vecchio allo spawn del successore. */
  origin?: string;
  /** The perimeter of the orchestrator that has opened the conversation or answered it
   *  last. Written together with `orchestratorSession`. */
  orchestrator?: string;
  /** The `sessionId` of that orchestrator; absent when the client did not know it. Empty
   *  when the user has taken the conversation. */
  orchestratorSession?: string;
  /** La root del progetto del perimetro, per un orchestrator di un altro repo:
   *  accanto a `orchestrator`, che allora è `<id>·T<n>`. */
  orchestratorRoot?: string;
  /** The name of the work package whose preparation has launched the conversation. Written
   *  and read by loom-architect only, to find the preflights that a later preparation
   *  replaces. */
  preparation?: string;
}

export const ORIGIN_ENDPOINT = 'endpoint';

/** Il valore di `origin` di un orchestrator che ha passato le consegne. */
export const ORIGIN_ORCHESTRATOR = 'orchestrator';

export function taskIndexPath(projectRoot: string): string {
  return join(projectRoot, '.claude', 'loom', 'session-tasks.jsonl');
}

export function appendSessionRecord(projectRoot: string, rec: SessionRecord): void {
  const path = taskIndexPath(projectRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify({ ...rec, ts: new Date().toISOString() }) + '\n');
}

/**
 * Lega una sessione a una task. Vale sia alla nascita (spawn) sia dopo:
 * un secondo record con un `taskId` diverso RIASSEGNA la conversazione, e
 * `taskId` VUOTO la stacca (torna spot), come `note:''` cancella la nota.
 */
export function appendTaskBinding(projectRoot: string, sessionId: string, taskId: string): void {
  appendSessionRecord(projectRoot, { sessionId, taskId });
}

/** Pin/unpin (toggle): append immediato, il reader risolve last-wins. */
export function appendPin(projectRoot: string, sessionId: string, pinned: boolean): void {
  appendSessionRecord(projectRoot, { sessionId, pinned });
}

/** Scrive (o cancella, con `note` vuota) la nota di una conversazione. */
export function appendNote(projectRoot: string, sessionId: string, note: string): void {
  appendSessionRecord(projectRoot, { sessionId, note });
}

/**
 * Marca/smarca la conversazione come prioritaria: stessa forma di
 * `appendPin`.
 *
 * Il campo lo leggono TRE attori a rilascio indipendente — il deck, compass e
 * l'hook `announce-state.sh` del plugin. Il nome, una volta scritto nei file
 * degli utenti, non si rinomina senza migrazione: è un contratto fra tre repo,
 * non un dettaglio interno di questo modulo.
 */
export function appendPriority(projectRoot: string, sessionId: string, priority: boolean): void {
  appendSessionRecord(projectRoot, { sessionId, priority });
}

/**
 * Scrive i campi DERIVATI (`title`, `model`) di una conversazione.
 *
 * I due vanno in UN record e non in due, anche se il lettore risolve last-wins
 * per campo e due append darebbero lo stesso esito finale: due record lasciano
 * un istante in cui su disco lo stato è a metà, e in quel mezzo ci sta il
 * lettore di compass — che mostrerebbe il titolo nuovo e riprenderebbe col
 * modello vecchio. È la stessa regola di `writeSessionMarks` lato compass.
 *
 * Il record porta SOLO i campi passati: uno che portasse anche l'altro col
 * valore che aveva prima lo riscriverebbe, e il last-wins trasformerebbe quella
 * riscrittura in una sovrascrittura di ciò che un altro scrittore ha messo nel
 * frattempo. Un insieme vuoto non scrive niente, invece di appendere un record
 * col solo `sessionId` che nessun lettore userebbe.
 */
export function appendSessionMeta(
  projectRoot: string,
  sessionId: string,
  fields: { title?: string; model?: string },
): void {
  const rec: SessionRecord = { sessionId };
  if (fields.title !== undefined) rec.title = fields.title;
  if (fields.model !== undefined) rec.model = fields.model;
  if (rec.title === undefined && rec.model === undefined) return;
  appendSessionRecord(projectRoot, rec);
}

/**
 * Entrata (`true`) o uscita (`false`) di una conversazione dall'insieme
 * vivo: stessa forma di `appendPin`. Il nome del campo è un contratto di
 * formato come `priority`: i lettori esterni (compass, `announce-state.sh`) lo
 * ignorano perché leggono i campi per nome, e rinominarlo dopo vorrebbe una
 * migrazione dei file già scritti.
 */
export function appendLive(projectRoot: string, sessionId: string, live: boolean): void {
  appendSessionRecord(projectRoot, { sessionId, live });
}

/**
 * Marca l'origine di una conversazione. Allo spawn dall'endpoint si
 * appende subito dopo il binding della task e prima della tab:
 * una richiesta `close` che arrivasse appena aperta la tab trova la marca già
 * su disco. Il nome del campo è un contratto di formato come `live`.
 */
export function appendOrigin(projectRoot: string, sessionId: string, origin: string): void {
  appendSessionRecord(projectRoot, { sessionId, origin });
}

/**
 * The orchestrator that manages the conversation: its perimeter and, when known, its
 * `sessionId`, in ONE record (`appendSessionMeta` explains why two fields written together
 * do not go in two lines). A spawn appends it beside the binding of the task, before the
 * tab; a headless reply appends it before the process. cockpit reads the names of the
 * fields, which are a contract of format like `origin`.
 */
export function appendOrchestrator(
  projectRoot: string,
  sessionId: string,
  orchestrator: string,
  orchestratorSession?: string,
  orchestratorRoot?: string,
): void {
  appendSessionRecord(projectRoot, {
    sessionId,
    orchestrator,
    ...(orchestratorSession ? { orchestratorSession } : {}),
    ...(orchestratorRoot ? { orchestratorRoot } : {}),
  });
}

export interface SessionIndex {
  /** sessionId → taskId (solo le scoped). */
  bindings: Map<string, string>;
  /** sessionId → sessionId d'origine (solo i fork). */
  forkOf: Map<string, string>;
  /** sessionId → rango di pin (posizione nel file dell'ultimo record
   *  `pinned:true`). Solo le pinnate correnti (un `pinned:false` finale toglie
   *  la chiave). Rango crescente = pinnata più di recente → la vista `📌`
   *  ordina `desc` (ultima in cima). */
  pinned: Map<string, number>;
  /** sessionId → nota corrente. Solo le note NON vuote: una `note:''`
   *  finale toglie la chiave, così chi legge non deve distinguere «assente» da
   *  «cancellata» (sono la stessa cosa a schermo). */
  notes: Map<string, string>;
  /** Le conversazioni marcate prioritarie, come INSIEME e non come mappa:
   *  a differenza del pin non c'è un rango da conservare — nessuna vista ordina
   *  per marca — quindi un valore associato sarebbe un campo che nessuno legge. */
  priority: Set<string>;
  /** sessionId → titolo scritto nel sidecar. Solo i NON vuoti, come
   *  `notes`: la stringa vuota è la cancellazione e toglie la chiave. Serve al
   *  deck per sapere quali buchi riempire, non per rendere la lista — lì il
   *  titolo lo ha già dalla `Session`, che è la fonte. */
  titles: Map<string, string>;
  /** sessionId → modello scritto nel sidecar, stessa regola. */
  models: Map<string, string>;
  /** sessionId → rango di ENTRATA nell'insieme vivo (posizione nel file
   *  dell'ultimo record `live:true`), stessa forma di `pinned`. Solo le marcate
   *  correnti: un `live:false` finale toglie la chiave. Il rango crescente è
   *  l'ordine in cui il restore riapre le tab, dalla più vecchia.
   *  Si chiama `liveMarks` e non `live` perché nel deck `live` è già il
   *  registro dei processi vivi (`live-sessions.ts`): la marca è un'altra cosa,
   *  l'insieme com'era l'ultima volta che non era vuoto. */
  liveMarks: Map<string, number>;
  /** Le conversazioni nate da una richiesta `spawn` sull'endpoint del
   *  deck (`origin: endpoint`, last-wins): il verbo `close` le chiude. */
  endpointBorn: Set<string>;
  /** Gli orchestrator che hanno passato le consegne (`origin: orchestrator`,
   *  last-wins): chiudibili dal verbo `close` come le nate dall'endpoint. */
  orchestratorHanded: Set<string>;
  /** The conversations that the user has taken from their orchestrator: the last record
   *  that names `orchestratorSession` has it empty. */
  takenByUser: Set<string>;
}

// Una sola lettura del JSONL per tutte le mappe: il deck poll-a l'indice a
// ogni tick, leggere il file più volte moltiplicherebbe l'I/O per nulla.
// Last-wins per campo (un re-pin dello stesso sessionId sovrascrive), e i
// campi sono indipendenti — un record di solo `forkOf` non cancella un binding
// task scritto prima per lo stesso sessionId.
export function loadSessionIndex(projectRoot: string): SessionIndex {
  const bindings = new Map<string, string>();
  const forkOf = new Map<string, string>();
  const pinned = new Map<string, number>();
  const notes = new Map<string, string>();
  const priority = new Set<string>();
  const titles = new Map<string, string>();
  const models = new Map<string, string>();
  const liveMarks = new Map<string, number>();
  const endpointBorn = new Set<string>();
  const orchestratorHanded = new Set<string>();
  const takenByUser = new Set<string>();
  let content: string;
  try {
    content = readFileSync(taskIndexPath(projectRoot), 'utf8');
  } catch {
    return { bindings, forkOf, pinned, notes, priority, titles, models, liveMarks, endpointBorn, orchestratorHanded, takenByUser };
  }
  let order = 0; // posizione crescente dei record pinned → rango di pin
  let liveOrder = 0; // idem per i record live:true → rango di entrata
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const d = JSON.parse(line) as {
        sessionId?: unknown;
        taskId?: unknown;
        forkOf?: unknown;
        pinned?: unknown;
        note?: unknown;
        priority?: unknown;
        title?: unknown;
        model?: unknown;
        live?: unknown;
        origin?: unknown;
        orchestratorSession?: unknown;
      };
      if (typeof d.sessionId !== 'string') continue;
      // Last-wins con la stringa vuota come CANCELLAZIONE: `taskId:''`
      // toglie la chiave, così chi legge non deve distinguere «mai legata» da
      // «staccata» (sono la stessa cosa: spot). Il `typeof` esclude i record
      // senza il campo, che non devono toccare un binding scritto prima.
      if (typeof d.taskId === 'string') {
        if (d.taskId) bindings.set(d.sessionId, d.taskId);
        else bindings.delete(d.sessionId);
      }
      if (typeof d.forkOf === 'string') forkOf.set(d.sessionId, d.forkOf);
      // last-wins per campo: un `pinned:false` finale rimuove il pin, un
      // `pinned:true` (ri)assegna il rango con la posizione corrente nel file.
      if (typeof d.pinned === 'boolean') {
        if (d.pinned) pinned.set(d.sessionId, order++);
        else pinned.delete(d.sessionId);
      }
      // Stesso last-wins: la stringa vuota è la CANCELLAZIONE, non una
      // nota vuota da mostrare. Il `typeof` esclude i record senza il campo, che
      // non devono toccare una nota scritta da un record precedente.
      if (typeof d.note === 'string') {
        // Sanificata in lettura, non solo alla digitazione: `sanitizeTyped`
        // toglie i byte di controllo ma non ripara la larghezza, e il file è
        // editabile a mano — una nota con un `✅` finirebbe nel frame larga il
        // doppio di quanto Ink ha contato. Il round-trip (edit di una nota già
        // sanificata → riscrittura del sostituto) è il prezzo accettato: a
        // schermo il glifo originale non era comunque disegnabile.
        if (d.note) notes.set(d.sessionId, sanitize(d.note));
        else notes.delete(d.sessionId);
      }
      // Stesso last-wins per campo: `false` è una smarcatura esplicita e
      // toglie la chiave, il record che non nomina il campo non la tocca. Il
      // `typeof` è quindi obbligatorio anche qui: un test di verità confonderebbe
      // «smarcata» con «mai marcata», e la prima deve poter cancellare la seconda.
      if (typeof d.priority === 'boolean') {
        if (d.priority) priority.add(d.sessionId);
        else priority.delete(d.sessionId);
      }
      // Stesso last-wins per campo di `note`, con una differenza che
      // conta: NESSUNA sanificazione in lettura. `note` la paga perché il deck
      // la mette nel frame e il file è editabile a mano; qui il valore non
      // entra nel frame (il deck il titolo lo ha dalla `Session`) e chi lo
      // rende — compass, sotto Pango — non fa contabilità di colonne.
      //
      // Sanificare qui avrebbe un costo suo: il deck decide se riempire il
      // buco CONFRONTANDO il valore letto con quello derivato, e un valore
      // riscritto in lettura non combacerebbe mai col derivato — un append a
      // ogni tick del poll, per sempre, senza nessun errore a dirlo.
      if (typeof d.title === 'string') {
        if (d.title) titles.set(d.sessionId, d.title);
        else titles.delete(d.sessionId);
      }
      if (typeof d.model === 'string') {
        if (d.model) models.set(d.sessionId, d.model);
        else models.delete(d.sessionId);
      }
      // Stesso last-wins di `pinned`, rango compreso. Un `live:true` su
      // una conversazione già marcata RIASSEGNA il rango: la convergenza non lo
      // scrive mai (appende solo i buchi), quindi succede solo con due deck
      // sullo stesso progetto, e l'effetto è spostarla in coda al restore.
      if (typeof d.live === 'boolean') {
        if (d.live) liveMarks.set(d.sessionId, liveOrder++);
        else liveMarks.delete(d.sessionId);
      }
      // Last-wins come gli altri campi: un `origin` diverso da
      // `endpoint` scritto dopo toglie la marca. `origin` è un valore solo: il
      // successore nato dall'endpoint che a sua volta passa le consegne esce da
      // `endpointBorn` ed entra in `orchestratorHanded`, e resta chiudibile.
      if (typeof d.origin === 'string') {
        if (d.origin === ORIGIN_ENDPOINT) endpointBorn.add(d.sessionId);
        else endpointBorn.delete(d.sessionId);
        if (d.origin === ORIGIN_ORCHESTRATOR) orchestratorHanded.add(d.sessionId);
        else orchestratorHanded.delete(d.sessionId);
      }
      if (typeof d.orchestratorSession === 'string') {
        if (d.orchestratorSession) takenByUser.delete(d.sessionId);
        else takenByUser.add(d.sessionId);
      }
    } catch {
      // riga corrotta → skip
    }
  }
  return { bindings, forkOf, pinned, notes, priority, titles, models, liveMarks, endpointBorn, orchestratorHanded, takenByUser };
}
