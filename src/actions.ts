// L'ATTUATORE del deck: ciò che parte da una selezione e finisce fuori dal
// processo — una tab spawnata, un record nel sidecar, una riga riscritta su
// disco, un commit.
//
// `spawn.ts` è la fase «effetti esterni» ed è PURA: compone argv, lancia,
// restituisce il figlio, e il suo test non conosce React. Portarci dentro
// `setNote` e la selezione metterebbe React nella fase più a monte e
// ucciderebbe quel test. Gli overlay non possono ospitarli: un hook di overlay
// non esce dal deck, chiama un callback. Resta lo scalino in mezzo, ed è questo
// file: sa cosa è selezionato e cosa deve partire, non sa come si compone un
// argv né cosa c'è a schermo.
//
// Le stringhe di `setNote` di questo file sono ASSERITE dai gate
// `test/modes-smoke*.test.ts` (`terminale su`, `deck-run`): si copiano
// verbatim, non si migliorano di passaggio.
import { useRef } from 'react';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { conversationCwd } from './project-path.js';
import { loadTasks, type Task } from './tasks.js';
import type { CatalogEntry } from './prompt-catalog.js';
import {
  appendNote,
  appendOrigin,
  appendPin,
  appendPriority,
  appendOrchestrator,
  appendSessionRecord,
  appendTaskBinding,
} from './task-index.js';
import type { OrchestratorOrigin } from './endpoint-spawn.js';
import { neighborId } from './session-list.js';
import { cut, cutMiddle, sanitize } from './width.js';
import { idList } from './ui/modals.js';
import { dropSessionFiles, sessionArtifacts } from './session-drop.js';
import { dropHeadlessState } from './headless-state.js';
import type { DropDraft } from './model.js';
import { initialDetail, writeTaskEdit, PRI_GLYPH, PRI_LABEL } from './task-edit.js';
import { priName, progName } from './view.js';
import { saveView, viewFilePath } from './view-store.js';
import {
  commitTaskEdit,
  onInTabCommand,
  spawnClaudeEmpty,
  spawnCreateTask,
  spawnDeck,
  spawnDeckFork,
  spawnDeckResume,
  spawnTerminal,
  terminalName,
  CLAUDE_CMD,
  DECK_RUN,
  type Spawned,
} from './spawn.js';
import { firstSetting, type ModelSetting } from './activity-models.js';
import { specializeRecap, type PromptKind, type SpawnActionId } from './spawn-catalog.js';
import { withNextRun } from './deliverables.js';
import { answeredSetting } from './sessions.js';
import { loadTaskFileText } from './tasks.js';
import { resolveSpawnId, taskHoles as taskHolesOf, type ResolvedSpawn, type SpawnOverrides } from './spawn-config.js';
import { useTaskOps } from './task-ops.js';
import { enterSession, focusSession } from './focus-session.js';
import { refuse } from './platform.js';
import type { DeckModel } from './deck-model.js';

/**
 * L'attesa massima di un passo del restore prima di passare al
 * successivo. Un `deck-run` esce appena `ptyxis --tab` ha consegnato la tab
 * all'istanza già aperta, cioè ben sotto questa soglia: il timeout esiste per il
 * figlio che non esce mai, non per scandire la serie.
 */
const RESTORE_STEP_TIMEOUT_MS = 3_000;

export function useDeckActions({
  cwd,
  tasksPath,
  tasksDir,
  columns,
  model,
  overrides,
  catalog,
  setNote,
}: {
  cwd: string;
  tasksPath: string;
  tasksDir: string;
  columns: number;
  model: DeckModel;
  /** Gli override di spawn del progetto e il catalogo dati dei prompt: i
   *  due gradini del default di ogni azione. Scendono qui come VALORI e non si
   *  rileggono da disco a ogni spawn — la pagina che li scrive vive nello stesso
   *  processo, e il suo saver ricarica. */
  overrides: SpawnOverrides;
  catalog: Map<string, CatalogEntry>;
  setNote: (s: string) => void;
}) {
  // La riga di stato di OGNI spawn di sessione Claude: il comando esatto, come
  // lo si scriverebbe in bash, invece di una parafrasi.
  //
  // Non è un di più sulla nota descrittiva, la sostituisce: task, sessionId,
  // prompt-kind, modello e nota del titolo sono già tutti argomenti del comando,
  // quindi elencarli a parole li direbbe una seconda volta in una grafia che non
  // si può ricopiare in un terminale. Ciò che va perso è il tasto premuto
  // (`^K`, `⏎`, `f`), che è ciò che l'utente ha appena fatto e non ciò che il
  // deck ha fatto per lui.
  //
  // Il taglio è al MEZZO (`cutMiddle`, non `cut`): in un comando di spawn è la
  // coda a distinguere un'invocazione dall'altra, e un taglio dalla coda la
  // butterebbe via per intero. Si taglia QUI, alla composizione, e non al
  // render: la riga di stato porta anche messaggi normali, dove è la testa a
  // contare. Ne discende che un resize successivo non ricalcola l'elisione — la
  // nota è transitoria e `wrap="truncate-end"` resta come rete.
  function noteCommand(cmd: string) {
    // 4 = bordo + padding della cornice esterna, 2 = il prompt `$ `. Sbagliare
    // il budget non produce un errore visibile: la `truncate-end` di Ink taglia
    // il resto dalla CODA, e il comando esce col mezzo eliso E la fine persa —
    // cioè con entrambi i pezzi che l'elisione al mezzo voleva salvare.
    setNote(`$ ${cutMiddle(cmd, Math.max(8, columns - 6))}`);
  }

  // Le due note di uno spawn, in quest'ordine: il comando di `deck-run` subito,
  // e appena arriva l'annuncio quello della sessione `claude` che gira DENTRO
  // la tab — che è ciò che si vuole vedere davvero (`deck-run` è l'involucro,
  // l'invocazione vera la compone lui).
  //
  // La prima non è un ripiego di stile: è l'unica che esiste quando l'annuncio
  // non arriva (spawn inerte nei test, argomenti rifiutati, `deck-run` morto
  // prima dell'exec), ed è anche il comando da ripetere a mano per vedere
  // l'errore. Il salto fra le due dura i millisecondi che `deck-run` impiega a
  // comporre.
  const spawnSeq = useRef(0);
  function noteSpawn(spawned: Spawned) {
    noteCommand(spawned.cmd);
    const mine = ++spawnSeq.current;
    onInTabCommand(spawned.child, (inTab) => {
      // Due spawn ravvicinati: gli annunci sono asincroni e possono tornare
      // fuori ordine, e senza guardia il più vecchio scriverebbe sopra il più
      // recente — la riga di stato mostrerebbe un comando che non è l'ultimo
      // partito.
      if (spawnSeq.current === mine) noteCommand(inTab);
    });
  }

  /**
   * La TERNA di un'azione: default del deck ← override di progetto, coi
   * buchi già riempiti.
   */
  function spawnDefaults(
    id: SpawnActionId,
    holes: Readonly<Record<string, string>> = {},
  ): ResolvedSpawn {
    return resolveSpawnId(id, overrides, catalog, holes);
  }

  function taskHoles(id: string): Record<string, string> {
    return taskHolesOf(tasksDir, id);
  }

  /** La terna di un'azione SU UNA TASK, per chi ha in mano l'id e non i buchi:
   *  il detail. Derivare i buchi dal chiamante sarebbe la seconda copia della
   *  regola, e diverge il giorno che un template ne guadagna uno terzo. */
  function spawnTaskDefaults(id: SpawnActionId, taskId: string): ResolvedSpawn {
    return spawnDefaults(id, taskHoles(taskId));
  }

  // La guardia di un'azione sulla task selezionata, con tre chiamanti: gli
  // acceleratori della lista, l'apertura del detail e `CANC` sulle task. Le tre
  // uscite sono le stesse (pane sbagliato, riga meta, task sparita), e duplicarle
  // vorrebbe dire tenerne allineati i messaggi a mano. `verb` è l'unica cosa che
  // cambia fra gli usi.
  function selectedTaskOr(keyLabel: string, verb: string): Task | null {
    if (model.focus !== 'tasks') {
      setNote(`${keyLabel} → ${verb}: seleziona una task (← per il pane)`);
      return null;
    }
    // La guardia è "non è una task", non "è spot": le righe meta sono due
    // e nessuna delle due ha una task da aprire. Il messaggio dice quale delle
    // due, perché il motivo è diverso (vista di sola lettura vs sessioni libere).
    if (model.isAll || model.isSpot) {
      setNote(
        model.isAll
          ? `tutte: vista di sola lettura, nessuna task da ${verb}`
          : `spot: sessioni libere, nessuna task da ${verb}`,
      );
      return null;
    }
    return model.selTask;
  }

  // Lo spawn vero, su una task GIÀ risolta. Separato dalla guardia perché il
  // detail passa l'id fotografato all'apertura e non la selezione corrente: la
  // lista lì sotto non è più a schermo, quindi non è più la fonte dell'oggetto.
  // `spawnNote` arriva dal campo titolo del detail, dal titolo risolto
  // dell'azione di catalogo o dalla richiesta all'endpoint. Si scrive nel sidecar
  // PRIMA dello spawn, accanto al binding e per la stessa ragione: la
  // conversazione deve risultare figlia della task e portare la propria maniglia
  // appena il suo JSONL compare, o per il tempo di un tick la riga in lista
  // comparirebbe nuda. Due record separati sullo stesso `sessionId` sono la forma
  // normale di un file append-only last-wins, non una scrittura da fondere. Il
  // sidecar (`appendNote`, sotto) e il titolo tab (`--title-note`, dentro
  // `spawnDeck`) devono vedere lo STESSO valore, o le due superfici mostrano
  // nomi diversi per la stessa conversazione.
  // `prompt` è il testo LETTERALE: dal detail è quello del campo editabile,
  // quindi quello che l'utente legge è quello che parte; dagli acceleratori della
  // lista è il prompt risolto dal catalogo.
  // Restituisce il `sessionId` e il figlio, o `null` se la piattaforma
  // rifiuta: l'endpoint del deck risponde a chi ha chiesto lo spawn con l'uno e
  // l'annuncio dell'altro. I chiamanti da tasto ignorano il valore.
  // `origin` marca nel sidecar da dove è nata la conversazione; lo passa
  // solo l'endpoint (`endpoint`), e rende la conversazione chiudibile col verbo
  // `close`.
  // `orchestrator` la passa solo l'endpoint, quando la richiesta dichiara
  // l'orchestrator che la chiede: perimetro orchestrabile e sessione nel sidecar,
  // `--orchestrator` a `deck-run`, che esporta `LOOM_ORCHESTRATOR`.
  function spawnForTask(
    id: string,
    modelSetting: ModelSetting,
    spawnNote = '',
    prompt = '',
    priority = false,
    origin?: string,
    orchestrator?: OrchestratorOrigin | null,
    sessionId?: string,
  ): { sessionId: string; spawned: Spawned } | null {
    // Prima del sidecar: un binding scritto per una tab che non si apre
    // sarebbe una conversazione figlia della task che non esiste.
    if (refuse('spawn', '⏎', setNote)) return null;
    // Una richiesta uscita dalla coda arriva col `sessionId` che la
    // risposta «in coda» ha già annunciato: binding e tab lo usano tale e
    // quale, e chi ha chiesto riconosce la conversazione quando nasce.
    const sid = sessionId ?? randomUUID();
    const note = spawnNote;
    appendTaskBinding(cwd, sid, id);
    // Subito dopo il binding e prima della tab.
    if (origin) appendOrigin(cwd, sid, origin);
    // Accanto al binding e prima della tab, come `origin`.
    if (orchestrator) appendOrchestrator(cwd, sid, orchestrator.orchestrator, orchestrator.session, orchestrator.root);
    if (note) appendNote(cwd, sid, note);
    // La marca si appende NELLO STESSO momento del binding, prima che la
    // tab esista: il `sessionId` è già noto (lo pinna `deck-run`), quindi il primo
    // cambio di stato della conversazione trova la marca già su disco. Scriverla
    // dopo lo spawn sarebbe una corsa contro il primo `Stop`.
    //
    // Solo il ramo acceso scrive: un `priority:false` allo spawn di ogni sessione
    // riempirebbe il sidecar di smarcature di conversazioni mai marcate.
    if (priority) appendPriority(cwd, sid, true);
    const spawned = spawnDeck(id, cwd, sid, modelSetting, note, prompt, orchestrator?.orchestrator);
    spawned.child.on('error', () => setNote(`⚠ spawn ${id} fallito (${DECK_RUN})`));
    // Il modello resta SEMPRE visibile anche quando è il default, perché è un
    // argomento esplicito del comando: gli acceleratori della lista non
    // passano dal selettore del detail e usano il default dell'azione, quindi senza
    // vederlo l'utente crederebbe di aver ereditato la scelta dell'ultimo
    // detail aperto.
    noteSpawn(spawned);
    return { sessionId: sid, spawned };
  }

  // I tre acceleratori (^K/^P/^R) passano tutti di qui: fra loro cambia
  // solo il kind, tutto il resto è identico. Tre copie sarebbero
  // tre posti dove dimenticare il `child.on('error')`, e uno spawn fallito è
  // async: senza handler diventa uncaughtException e ucciderebbe il deck, che
  // invece deve restare vivo.
  function spawnTaskSession(kind: PromptKind, keyLabel: string) {
    if (refuse('spawn', keyLabel, setNote)) return;
    const task = selectedTaskOr(keyLabel, 'spawnare');
    if (!task) return;
    // Su una lista custom `run-task` rifiuta per costruzione: la nota lo
    // dice subito, senza una tab e un turno di modello per un rifiuto certo. La
    // lista delle task le conosce dallo stesso scan che le dà le epiche.
    if (kind === 'run' && model.taskRowData.customLists.has(task.id)) {
      setNote(`${keyLabel}: ${task.id} è una lista custom — niente run`);
      return;
    }
    // Stessa risoluzione del detail, sullo stesso id di catalogo: senza,
    // `^R` e l'azione `run` del detail partirebbero su due terne diverse per lo
    // stesso comando. `tasks.md` non porta il `Size`, ma lo scan delle epiche e
    // delle liste custom sa già quali righe sono perimetri orchestrabili, quindi
    // `^K` sceglie lo stesso recap del detail.
    const { epics, customLists } = model.taskRowData;
    const defaults = spawnTaskDefaults(specializeRecap(kind, epics.has(task.id) || customLists.has(task.id)), task.id);
    const d = kind === 'run' ? withNextRun(defaults, loadTaskFileText(tasksDir, task.id)) : defaults;
    spawnForTask(task.id, d.modelSetting, d.title ?? '', d.prompt ?? '');
  }

  /**
   * La cartella della tab di una ripresa o di un fork: la root su Linux,
   * la cwd registrata dalla conversazione su Windows (`conversationCwd`). Una
   * cartella che non esiste più ricade sulla root: lo spawn fallirebbe prima
   * ancora di aprire la tab.
   */
  function tabCwdOf(sessionId: string): string {
    const s = model.sessions.find((x) => x.sessionId === sessionId);
    if (!s) return cwd;
    const dir = conversationCwd(s.cwd, s.path, cwd);
    return dir === cwd || existsSync(dir) ? dir : cwd;
  }

  // Resume di una conversazione in una nuova tab. Unico punto dello spawn,
  // con due chiamanti: `openSession` (il `⏎` della lista sessioni e quello
  // sulla riga-sessione della ricerca) quando la conversazione NON è viva, e il
  // restore (`restoreSessions`).
  // Riprende SEMPRE, e non chiede se la conversazione è viva: quella
  // domanda è del chiamante, e i due chiamanti la pongono in modo diverso. Il
  // `⏎` la pone a ogni pressione (`openSession`); il restore l'ha già posta
  // per l'insieme intero, che `restoreSet` svuota appena una conversazione è
  // viva. Il ramo di focus resta fuori da qui anche per il contratto di
  // ritorno: il restore scandisce la serie sull'uscita del `deck-run` che
  // questa funzione restituisce, e un focus non ha nessun figlio da aspettare.
  // Il modello lo decide il CHIAMANTE, non questa funzione: la lista
  // principale passa il selettore della preview (`model.resumeSetting`), la
  // ricerca e il restore il modello ereditato dalla sessione senza superficie
  // di scelta. I chiamanti restano la stessa azione perché è
  // lo spawn a essere identico, non la sorgente del valore.
  function resumeSession(sessionId: string, modelSetting: ModelSetting): Spawned {
    const bound = model.bindings.get(sessionId) ?? null;
    const spawned = spawnDeckResume(
      bound,
      tabCwdOf(sessionId),
      sessionId,
      modelSetting,
      model.sessionNotes.get(sessionId),
    );
    spawned.child.on('error', () => setNote(`⚠ resume fallito (${DECK_RUN})`));
    noteSpawn(spawned);
    return spawned;
  }

  /**
   * `⏎` su una conversazione, dalla lista sessioni e dalla riga-sessione
   * della ricerca: la stessa azione dai due posti.
   *
   * Viva → compass porta davanti la sua tab, e nessun `deck-run` parte: un
   * secondo resume aprirebbe un secondo processo `claude` sullo stesso
   * transcript. Non viva → `resumeSession`. La scelta e il
   * canale vivono in `focus-session.ts`; qui si cablano coi valori del deck.
   *
   * Il nome della nota viene dal registro (`LiveSession.name`, il titolo della
   * tab); senza nome, il prefisso del `sessionId` come nelle altre note.
   */
  function openSession(sessionId: string, modelSetting: ModelSetting) {
    if (refuse('spawn', '⏎', setNote, 'resume')) return;
    // Il resume vuole sapere se la conversazione è viva, non solo poter
    // aprire una tab: senza liveness un `⏎` su una conversazione
    // aperta in un'altra tab avvierebbe un secondo `claude` sullo stesso
    // transcript. Spento finché la piattaforma non ha le sessioni vive.
    if (refuse('liveSessions', '⏎', setNote, 'resume')) return;
    enterSession(sessionId, {
      isLive: (id) => model.live.has(id),
      headlessPid: (id) => model.headless.get(id)?.pid ?? null,
      nameOf: (id) => model.live.get(id)?.name || model.headless.get(id)?.name || id.slice(0, 8),
      focus: focusSession,
      resume: (id) => resumeSession(id, modelSetting),
      note: setNote,
    });
  }

  /**
   * `^T` e il bottone in testata: riapre le conversazioni dell'ultimo
   * insieme vivo, una tab per conversazione, ognuna col proprio binding di
   * task, la propria nota e il modello con cui girava.
   *
   * Passa da `resumeSession` diretto, non da `openSession` come il `⏎`:
   * l'insieme è vuoto appena una conversazione è viva, quindi qui non c'è
   * nessuna viva da portare davanti. Come la ricerca non ha una superficie di
   * scelta del modello: lo eredita dalla conversazione
   * (`answeredSetting`).
   *
   * IN SERIE, e non tutte insieme: la tab successiva parte
   * quando il `deck-run` della precedente è uscito, così le tab si aprono
   * nell'ordine dell'insieme e la finestra riaperta ricalca da sinistra a
   * destra quella chiusa. Il timeout per passo tiene la serie in moto anche se
   * un figlio non esce mai — uno spawn inerte dei test, un `ptyxis` che resta
   * appeso: una tab fuori ordine è meglio di un restore che si ferma a metà.
   *
   * La tenuta (`holdLive`) va due volte: su tutte all'avvio, perché il bottone
   * sparisca subito e un secondo `^T` non riapra tutto di nuovo; su ognuna alla
   * partenza della sua tab, perché la scadenza si conti da lì. Nessuna
   * conferma: ricostruisce uno stato che l'utente aveva, ed è reversibile
   * chiudendo le tab.
   */
  function restoreSessions() {
    // La guardia delle sessioni vive PRIMA di quella dello spawn: l'insieme da
    // riaprire è l'ultimo insieme vivo, e senza liveness sarebbe vuoto —
    // «nessuna conversazione da riaprire» direbbe uno stato dove manca una
    // funzione.
    if (refuse('liveSessions', '^T', setNote, 'restore delle conversazioni')) return;
    if (refuse('spawn', '^T', setNote, 'restore delle conversazioni')) return;
    const list = model.restorable;
    if (list.length === 0) {
      setNote(model.restoring ? '^T → restore già in corso' : '^T → nessuna conversazione da riaprire');
      return;
    }
    model.holdLive(list.map((s) => s.sessionId));
    const step = (i: number) => {
      if (i >= list.length) {
        // L'ultimo annuncio in-tab arriva asincrono e scriverebbe sopra il
        // riepilogo: avanzare la sequenza lo rende vecchio prima che arrivi.
        spawnSeq.current++;
        setNote(`↻ restore: ${list.length} ${list.length === 1 ? 'conversazione riaperta' : 'conversazioni riaperte'}`);
        return;
      }
      const s = list[i]!;
      model.holdLive([s.sessionId]);
      const { child } = resumeSession(s.sessionId, firstSetting(answeredSetting(s), catalog.get('bare')?.modelSetting));
      let done = false;
      const next = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        step(i + 1);
      };
      // `unref`: il timer non deve tenere vivo il processo se il deck esce a
      // metà serie — lo schermo sarebbe già restituito al terminale.
      const timer = setTimeout(next, RESTORE_STEP_TIMEOUT_MS);
      timer.unref();
      child.once('exit', next);
      child.once('error', next);
    };
    step(0);
  }

  /** `m` col bersaglio RESUME: `input.ts` instrada qui solo
   *  quando il focus è sulle sessioni E una riga è selezionata, quindi il
   *  solo caso residuo è il pin STALE — l'id c'è ma il transcript no, quindi
   *  non c'è un bottone da cambiare: resta sul selettore di resume con la
   *  propria nota, invece di spostare di soppiatto il selettore della nuda
   *  mentre il caret è su una riga sessione.
   *
   *  La nota sul SUCCESSO nomina bersaglio e valore (`m → resume: opus`),
   *  perché i due selettori possono stare a schermo insieme. */
  function cycleResumeModel() {
    if (!model.selSessionObj) {
      setNote('m → pin stale: nessun modello da cambiare');
      return;
    }
    const next = model.cycleResumeModel();
    setNote(`m → resume: ${next.model}`);
  }

  /** `m` col bersaglio NUDA (`c`): il selettore che governa sta sempre
   *  a schermo sulla riga launch, quindi il tasto non è mai inerte qui. */
  function cycleBareModel() {
    const next = model.cycleBareModel();
    setNote(`m → nuda: ${next.model}`);
  }

  // Scrive il sidecar e ricarica subito, senza attendere il tick del poll
  // (stesso feedback immediato del pin).
  //
  // Il campo VUOTO non è un annullamento: è la CANCELLAZIONE della nota. Sono
  // due intenzioni diverse e hanno due tasti diversi — `esc` lascia tutto com'è,
  // `⏎` su campo svuotato toglie la nota. Trattare il vuoto come un no-op (come
  // fa `createTask`, dove però una task senza titolo non esiste) renderebbe
  // impossibile disannotare una conversazione se non con un editor sul JSONL.
  function writeNote(sid: string, text: string) {
    appendNote(cwd, sid, text);
    model.reloadSessions();
    setNote(
      text
        ? `✎ titolo su ${sid.slice(0, 8)}: "${cut(text, 40)}"`
        : `✎ titolo rimosso da ${sid.slice(0, 8)}`,
    );
  }




  // Il binding retroattivo governa il FUTURO della conversazione, non il suo
  // passato: il titolo della tab è stato deciso allo spawn da `claude --name` e
  // vive nel transcript, la `LOOM_TASK` di un processo già partito non si
  // reinietta. Cambia cosa fa il prossimo `⏎ resume`, che rilegge il binding dal
  // sidecar. La nota lo dice: senza, la promessa implicita è «ho spostato la
  // conversazione» e il titolo che non cambia sembra un bug.
  //
  // Dove atterra la selezione: il pane task non si muove, quindi la
  // sessione appena assegnata esce dal gruppo contestuale → si scende alla riga
  // SUCCESSIVA, catturata PRIMA della riscrittura (dopo, la riga non c'è più).
  // Due eccezioni in cui invece resta dov'è, perché non sparisce affatto: una
  // pinnata (esente dal contesto) e un'assegnazione al parent già selezionato.
  function assignSession(sid: string, target: string | null) {
    const stays = model.pinned.has(sid) || target === model.selectedTaskId;
    const next = stays ? sid : neighborId(model.sessionRows, sid);
    appendTaskBinding(cwd, sid, target ?? '');
    model.reloadSessions();
    model.setSelSessionId(next);
    setNote(
      target
        ? `A ${sid.slice(0, 8)} → ${target} · vale dal prossimo ⏎ resume (titolo tab invariato)`
        : `A ${sid.slice(0, 8)} → spot · binding rimosso`,
    );
  }

  // Il fork vive solo sul pane sessioni: ha per oggetto una conversazione, e
  // senza focus lì non ce n'è una selezionata su cui agire.
  function forkSession() {
    if (refuse('spawn', 'f', setNote, 'fork')) return;
    if (model.focus !== 'sessions') {
      setNote('f → fork: seleziona una sessione (→ per il pane)');
      return;
    }
    const s = model.selSessionObj;
    if (!s) {
      setNote(
        model.selSessionId
          ? 'f → pin stale: niente da forkare'
          : 'f → nessuna sessione da forkare',
      );
      return;
    }
    // L'id del ramo nasce qui, prima dello spawn: pinnandolo posso scrivere
    // subito binding e lineage. Il binding task si eredita dall'origine (un ramo
    // appartiene alla stessa task), il lineage registra la provenienza che il
    // transcript non porta.
    const newId = randomUUID();
    const bound = model.bindings.get(s.sessionId) ?? null;
    appendSessionRecord(cwd, {
      sessionId: newId,
      ...(bound ? { taskId: bound } : {}),
      forkOf: s.sessionId,
    });
    // Il fork è l'altra continuità che condivide la stessa riga
    // selezionata: porta via lo stesso `model.resumeSetting` del resume, non un
    // default fisso.
    const spawned = spawnDeckFork(bound, tabCwdOf(s.sessionId), s.sessionId, newId, model.resumeSetting);
    spawned.child.on('error', () => setNote(`⚠ fork fallito (${DECK_RUN})`));
    noteSpawn(spawned);
  }

  // Vale anche su una pinnata STALE (l'unico modo di spinnarla).
  function togglePin() {
    if (model.focus !== 'sessions') {
      setNote('p → pin: seleziona una sessione (→ per il pane)');
      return;
    }
    const sid = model.selSessionId;
    if (!sid) {
      setNote('p → nessuna sessione da pinnare');
      return;
    }
    const isPinned = model.pinned.has(sid);
    // Il caret si sposta solo quando la riga ESCE dalla lista, e
    // succede nella sola vista `📌` (spinnare toglie la riga dall'insieme che
    // la vista mostra). Altrove pin e unpin non riordinano niente: la riga è
    // in lista perché è figlia del parent, e ci resta al suo posto. Il vicino
    // va calcolato PRIMA di riscrivere il sidecar, quando la riga c'è ancora.
    const landing =
      isPinned && model.sessionViewId === 'pinned' ? neighborId(model.sessionRows, sid) : null;
    appendPin(cwd, sid, !isPinned);
    model.reloadSessions();
    if (landing) model.setSelSessionId(landing);
    setNote(`${isPinned ? 'unpin' : '📌 pin'} ${sid.slice(0, 8)}`);
  }

  /**
   * `a`: marca/smarca la conversazione selezionata come PRIORITARIA.
   *
   * Gemella di `togglePin` nella forma (azione immediata, scrive il sidecar,
   * ricarica subito) ma non nell'effetto: la marca non sposta e non filtra
   * niente, quindi non c'è nessun vicino su cui atterrare — la riga resta dov'è
   * e cambia solo il glifo.
   *
   * Vale anche su una pinnata STALE: il transcript non c'è più, ma la marca è un
   * attributo del `sessionId` e non del transcript, e l'unico posto da cui
   * toglierla resta quella riga.
   */
  function togglePriority() {
    if (model.focus !== 'sessions') {
      setNote('a → priorità: seleziona una sessione (→ per il pane)');
      return;
    }
    const sid = model.selSessionId;
    if (!sid) {
      setNote('a → nessuna sessione da marcare');
      return;
    }
    const on = model.sessionPriority.has(sid);
    appendPriority(cwd, sid, !on);
    model.reloadSessions();
    setNote(`${on ? 'priorità via' : '🚨 prioritaria'} ${sid.slice(0, 8)}`);
  }

  /**
   * La bozza di conferma per `CANC` sul pane sessioni, o `null` se non c'è
   * niente da confermare (la nota dice perché). Quattro rifiuti, in ordine:
   * nessuna riga selezionata; riga stale (il transcript non c'è già più — da
   * lì si esce spinnando, non eliminando); conversazione VIVA — un processo
   * `claude` ci sta scrivendo, e togliergli il file da sotto lascia un
   * processo che continua a scrivere su un inode sganciato, invisibile a tutti;
   * turno headless in corso, per la stessa ragione.
   */
  function dropDraftFor(): DropDraft | null {
    if (model.focus !== 'sessions') {
      setNote('CANC → eliminare: seleziona una conversazione (→ per il pane)');
      return null;
    }
    // Il rifiuto della VIVA qui sotto legge `model.live`, e dove la
    // liveness manca la mappa è sempre vuota: il rifiuto non scatterebbe mai, e
    // `CANC` toglierebbe il transcript a una conversazione aperta. Spento finché
    // la liveness non c'è, non degradato a «nessuna è viva».
    if (refuse('liveSessions', 'CANC', setNote, 'eliminazione delle conversazioni')) return null;
    const sid = model.selSessionId;
    if (!sid) {
      setNote('CANC → nessuna conversazione da eliminare');
      return null;
    }
    const s = model.selSessionObj;
    if (!s) {
      setNote(`CANC → ${sid.slice(0, 8)}: transcript già assente (p per spinnare)`);
      return null;
    }
    const alive = model.live.get(sid);
    if (alive) {
      setNote(`CANC → ${sid.slice(0, 8)} è viva (pid ${alive.pid}): chiudila prima`);
      return null;
    }
    // La stessa guardia per un turno headless in corso: il processo
    // `claude -p` sta scrivendo il transcript, e toglierglielo da sotto è lo
    // stesso inode sganciato della viva.
    const turn = model.headless.get(sid);
    if (turn) {
      setNote(`CANC → ${sid.slice(0, 8)}: turno headless in corso (pid ${turn.pid}), aspetta che finisca`);
      return null;
    }
    return { sessionId: sid, title: s.title, path: s.path, hasFolder: sessionArtifacts(s.path).length > 1 };
  }

  /**
   * L'eliminazione confermata. Il vicino si calcola PRIMA di toccare il disco,
   * come nel pin: dopo la riga non c'è più e non ha vicini. Se la conversazione
   * era pinnata si spinna nello stesso gesto — altrimenti il sidecar la terrebbe
   * in lista come pinnata stale, cioè una riga che dice «c'era» di una cosa
   * appena eliminata apposta.
   */
  function dropSession(draft: DropDraft) {
    // La stessa guardia della bozza: chi arrivasse qui senza passare da lei non
    // deve trovare un `rmSync` sguarnito.
    if (refuse('liveSessions', 'CANC', setNote, 'eliminazione delle conversazioni')) return;
    const short = draft.sessionId.slice(0, 8);
    const landing = neighborId(model.sessionRows, draft.sessionId);
    try {
      dropSessionFiles(draft.path);
    } catch (e) {
      setNote(`⚠ ${short}: eliminazione fallita: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    // I file di stato di `loom-deck-headless` vanno col transcript:
    // senza, `status` descriverebbe una conversazione che non c'è più. Dopo il
    // transcript e fuori dal suo try: il transcript è già andato, e un file di
    // stato rimasto lo toglie il prossimo `open`.
    try {
      dropHeadlessState(cwd, draft.sessionId);
    } catch {
      // resta per la pulizia del prossimo `loom-deck-headless open`
    }
    if (model.pinned.has(draft.sessionId)) appendPin(cwd, draft.sessionId, false);
    model.reloadSessions();
    if (landing) model.setSelSessionId(landing);
    setNote(`✔ eliminata ${short} «${cut(draft.title, 40)}»`);
  }

  /** `t` — terminale a project root, con un titolo che il matcher di compass riconosce. */
  function openTerminal() {
    if (refuse('spawn', 't', setNote, 'terminale')) return;
    const title = model.identity ? `🖥️ ${model.identity.name} [term]` : null;
    const child = spawnTerminal(cwd, title);
    child.on('error', () => setNote(`⚠ t → ${terminalName()} non lanciabile`));
    setNote(`t → terminale su ${model.projectName}`);
  }

  /** `c` — sessione claude a mani nude, senza task e senza prompt. Il
   *  modello è quello del selettore proprio della nuda (`model.bareSetting`),
   *  passato SEMPRE nell'argv anche sul default. */
  function openClaude() {
    if (refuse('spawn', 'c', setNote, 'sessione claude')) return;
    const spawned = spawnClaudeEmpty(cwd, model.bareSetting);
    spawned.child.on('error', () => setNote(`⚠ c → spawn claude fallito (${DECK_RUN})`));
    noteSpawn(spawned);
  }

  // Salvataggio ESPLICITO: comporre una vista non tocca il disco, così
  // sperimentare non sporca lo stato persistito.
  function saveCurrentView() {
    try {
      saveView(cwd, model.view);
      setNote(`w → vista salvata (${viewFilePath(cwd)})`);
    } catch {
      setNote('⚠ salvataggio vista fallito');
    }
  }

  // Le voci launch (cifre, startup, scadenza, esito) partono da
  // `overlays/launch.ts`, che è l'unico a conoscere i record di esito e la
  // guardia. Un lancio da tasto e uno a scadenza passano dalla stessa funzione,
  // e un secondo attuatore qui divergerebbe al primo attributo.

  // Le operazioni sulla task list vivono in `task-ops.ts` e si ricompongono
  // qui, non nel chiamante: chi consuma gli attuatori ne vuole uno solo, e la
  // divisione fra spawn e task è di questo strato, non della schermata.
  // `selectedTaskOr` scende come argomento perché la guardia ha due chiamanti
  // su due lati della frattura — la dipendenza resta in un verso solo.
  const taskOps = useTaskOps({ cwd, tasksPath, tasksDir, model, setNote, selectedTaskOr });

  return {
    ...taskOps,
    selectedTaskOr,
    spawnDefaults,
    spawnTaskDefaults,
    spawnForTask,
    spawnTaskSession,
    resumeSession,
    openSession,
    restoreSessions,
    cycleResumeModel,
    cycleBareModel,
    writeNote,
    assignSession,
    forkSession,
    togglePin,
    togglePriority,
    dropDraftFor,
    dropSession,
    openTerminal,
    openClaude,
    saveCurrentView,
  };
}

export type DeckActions = ReturnType<typeof useDeckActions>;
