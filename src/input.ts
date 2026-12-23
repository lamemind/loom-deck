// Il DISPATCH dell'input: tastiera e mouse, un ramo per tasto, nessun corpo di
// azione.
//
// `frame` arriva come VALORE già calcolato, non come closure: il dispatch è un
// hook chiamato in testa al componente, quindi il chiamante calcola la
// geometria delle liste PRIMA della chiamata. Una geometria calcolata più in
// basso nel render non esisterebbe ancora quando il hook la riceve.
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { useApp, useInput, type Key } from 'ink';
import {
  hitRegion,
  isWheel,
  listHit,
  takeMouse,
  wheelDir,
  WHEEL_LINES,
  type MouseEvent,
  type Region,
} from './mouse.js';
import { HEADER_ROW, HINT_ROW, LAUNCH_ROW } from './frame.js';
import { moveSelection } from './session-list.js';
import { captures, scrolls, type CapturingMode, type ScrollingMode } from './input-modes.js';
import { META_ROWS, QUIT_WINDOW_MS, type Mode } from './model.js';
import {
  FIXED_TASK_SORT,
  isPrimaryTaskView,
  TASK_VIEWS,
  taskView,
  type SessionViewId,
  type TaskViewId,
} from './pane-views.js';
import { describeSort } from './view.js';
import type { Frame } from './frame.js';
import type { DeckLegend } from './combo-catalog.js';
import type { DeckActions } from './actions.js';
import type { DeckModel } from './deck-model.js';
import type { useAssignOverlay } from './overlays/assign.js';
import type { useComboOverlay } from './overlays/combo.js';
import type { useFinderOverlay } from './overlays/finder.js';
import { taskSheet, type useSheetOverlay } from './overlays/sheet.js';
import type { useSearchOverlay } from './overlays/search.js';
import type { useSpawnPage } from './overlays/spawn.js';
import type { useLaunchPage } from './overlays/launch.js';
import type { useGitlink } from './overlays/gitlink.js';
import type { usePurgeOverlay } from './overlays/purge.js';
import type { useDropOverlay } from './overlays/drop.js';
import type { useTextModals, useViewModals } from './overlays/modals.js';

// L'avviso della prima pressione di `^C`. La durata è INTERPOLATA dalla
// finestra, non ricopiata: un numero scritto a mano in un testo che promette un
// comportamento diventa falso il giorno che la costante cambia, e nessuno
// strumento lo segnala. Vive a livello di modulo perché ha due lettori — il ramo
// che la scrive e il timer che la ritira, e quest'ultimo deve riconoscerla.
export const QUIT_NOTE = `⚠ ^C di nuovo entro ${QUIT_WINDOW_MS / 1000}s per chiudere il deck`;

// Il `Key` che accompagna un tasto sintetizzato da un click: nessun
// modificatore, nessun tasto speciale. Deve elencare ogni campo, o i rami che
// leggono `key.ctrl` o `key.tab` riceverebbero `undefined` invece di `false` —
// equivalente nel test di verità, ma non nel tipo.
export const NO_MODIFIERS: Key = {
  upArrow: false,
  downArrow: false,
  leftArrow: false,
  rightArrow: false,
  pageDown: false,
  pageUp: false,
  return: false,
  escape: false,
  ctrl: false,
  shift: false,
  tab: false,
  backspace: false,
  delete: false,
  meta: false,
};

export type DeckOverlays = {
  assign: ReturnType<typeof useAssignOverlay>;
  combo: ReturnType<typeof useComboOverlay>;
  finder: ReturnType<typeof useFinderOverlay>;
  sheet: ReturnType<typeof useSheetOverlay>;
  search: ReturnType<typeof useSearchOverlay>;
  spawn: ReturnType<typeof useSpawnPage>;
  /** La pagina delle voci launch, e il motore che le lancia: le cifre
   *  della riga launch passano da qui, non dall'attuatore. */
  launch: ReturnType<typeof useLaunchPage>;
  /** Non è un modo: non compare in `MODE_KEYS` perché non cattura
   *  niente. Sta fra gli overlay per il solo `^U`. */
  gitlink: ReturnType<typeof useGitlink>;
  purge: ReturnType<typeof usePurgeOverlay>;
  drop: ReturnType<typeof useDropOverlay>;
  view: ReturnType<typeof useViewModals>;
  text: ReturnType<typeof useTextModals>;
};

export function useDeckInput({
  tasksDir,
  mode,
  setMode,
  setNote,
  model,
  actions,
  overlays,
  frame,
  launchRegions,
  indicatorRegions,
  comboLegend,
}: {
  tasksDir: string;
  mode: Mode;
  setMode: (m: Mode) => void;
  /** Il setter vero, non ristretto: il ramo del quit ritira la propria nota solo
   *  se è ancora la propria, e per saperlo deve leggere il valore precedente. */
  setNote: Dispatch<SetStateAction<string>>;
  model: DeckModel;
  actions: DeckActions;
  overlays: DeckOverlays;
  frame: Frame;
  /** Le colonne cliccabili della riga launch (`launchRow` in `frame.ts`). */
  launchRegions: Region[];
  /** Le colonne cliccabili degli indicatori sulla riga legenda
   *  (`indicatorRow` in `frame.ts`). Le loro chiavi portano il prefisso `^`. */
  indicatorRegions: Region[];
  /** Le tre liste che `H` mostra nel modale (`deckLegend` in
   *  `combo-catalog.ts`). */
  comboLegend: DeckLegend;
}) {
  // Uscita a doppio `^C`. Il timer È lo stato dell'armamento: finché il
  // handle esiste la finestra è aperta, e non serve un secondo stato da tenere
  // in fase con lui. In un `useRef` e non in `useState` perché il ramo di uscita
  // lo legge NELLO STESSO tasto in cui potrebbe averlo scritto — un valore di
  // stato React arriverebbe al render dopo, cioè troppo tardi per decidere.
  const { exit } = useApp();
  const quitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Il timer pendente è un handle vivo del loop di Node: lasciarlo appeso allo
  // smontaggio terrebbe il processo in piedi fino allo scadere della finestra,
  // con lo schermo già restituito al terminale.
  useEffect(
    () => () => {
      if (quitTimer.current) clearTimeout(quitTimer.current);
    },
    [],
  );

  // Il dispatch consulta il CATALOGO (`input-modes.ts`), non l'ordine di una
  // catena di `if`. `MODE_KEYS` è il custode di compilazione: essendo un
  // `Record` su `CapturingMode`, un modo nuovo senza handler non compila.
  // Ogni voce viene da un overlay, mai da una funzione dichiarata qui: è ciò che
  // `test/input-wiring.test.ts` verifica, perché il solo `Record` non lo impedisce.
  const MODE_KEYS: Record<CapturingMode, (input: string, key: Key) => void> = {
    detail: overlays.sheet.onKey,
    spawn: overlays.spawn.onKey,
    launch: overlays.launch.onKey,
    reader: overlays.search.onReaderKey,
    search: overlays.search.onSearchKey,
    assign: overlays.assign.onKey,
    finder: overlays.finder.onKey,
    combo: overlays.combo.onKey,
    create: overlays.text.onCreateKey,
    note: overlays.text.onNoteKey,
    sort: overlays.view.onSortKey,
    filter: overlays.view.onFilterKey,
    edit: overlays.text.onEditKey,
    purge: overlays.purge.onKey,
    drop: overlays.drop.onKey,
  };

  // La ROTELLA, per i soli modi che scorrono un contenuto
  // lungo (`SCROLLING_MODES`). Stessa forma di `MODE_KEYS`: un `Record` sul
  // catalogo, quindi un modo dichiarato scorrevole senza uno scroll da chiamare
  // non compila. Il delta è in righe, col segno del verso.
  const MODE_WHEEL: Record<ScrollingMode, (delta: number) => void> = {
    detail: overlays.sheet.scroll,
    reader: overlays.search.scrollReader,
    combo: overlays.combo.scroll,
    launch: overlays.launch.scroll,
  };

  /**
   * `^C`: la prima pressione ARMA, la seconda entro la finestra chiude.
   *
   * Ink chiude il processo da sé su `^C` (`exitOnCtrlC`, di default vero) PRIMA
   * che il tasto raggiunga `useInput`. Spegnere quell'opzione è la condizione
   * perché il ramo esista — ma spegnerla e basta lascerebbe il deck senza
   * NESSUNA uscita da tastiera: il ramo qui sotto è ciò che restituisce quella
   * via, e i due cambi non si possono separare.
   *
   * La prima pressione RIPORTA IN `normal` quando si è dentro un modo
   * capturing. L'avviso vive nella riga di stato, e le tre schermate
   * sostitutive (detail, ricerca, reader) prendono l'intero frame senza
   * renderizzarla: armare restando lì dentro darebbe un deck che sembra
   * ignorare il tasto e che alla pressione successiva sparisce senza aver mai
   * avvertito. Chiudere lo strato è anche coerente con `esc` — `^C` dice
   * «voglio uscire», e il primo passo fuori è la lista.
   */
  function onQuitKey() {
    if (quitTimer.current) {
      clearTimeout(quitTimer.current);
      quitTimer.current = null;
      exit();
      return;
    }
    if (captures(mode)) setMode('normal');
    setNote(QUIT_NOTE);
    quitTimer.current = setTimeout(() => {
      quitTimer.current = null;
      // Solo se l'avviso è ANCORA il proprio: nella finestra una qualunque altra
      // azione può aver scritto in riga di stato, e cancellare quella nota
      // significherebbe far sparire il feedback di un'azione che non c'entra.
      setNote((n) => (n === QUIT_NOTE ? '' : n));
    }, QUIT_WINDOW_MS);
  }

  function onMouse(ev: MouseEvent) {
    // Un click produce due eventi (pressione e rilascio): agire su entrambi
    // spawnerebbe due volte. La rotella arriva come sola pressione, quindi il
    // filtro su `press` la lascia passare e non la dedoppia.
    if (!ev.press) return;
    if (isWheel(ev.button)) {
      // La rotella NON rientra dalla porta della tastiera come il click: nel
      // detail `↑↓` muovono il fuoco fra i campi, non il testo, e il
      // tasto che scorre — `PgUp`/`PgDn` — ha la granularità sbagliata per una
      // tacca. Va quindi allo scroll del modo, in righe. Fuori dai modi
      // scorrevoli è inerte: nelle liste la rotella non muove mai la
      // selezione, e una tacca mentre il deck è sulla lista non deve
      // fare niente.
      if (scrolls(mode)) MODE_WHEEL[mode](wheelDir(ev.button) * WHEEL_LINES);
      return;
    }
    // Il bottone si legge sui due bit bassi, perché gli alti portano i
    // modificatori (shift/meta/ctrl).
    if ((ev.button & 3) !== 0) return;
    // Le superfici esistono solo nella lista: un modo capturing prende il
    // frame intero e a quella riga c'è dell'altro.
    if (mode !== 'normal') return;
    if (ev.row === LAUNCH_ROW) {
      const hit = hitRegion(launchRegions, ev.col);
      // Il click NON chiama l'azione: rientra dalla porta della tastiera col
      // tasto che la superficie annuncia. Un ramo nuovo su `t`/`c`/cifre nasce
      // così già cliccabile, e non esiste un secondo posto in cui il click possa
      // dire una cosa diversa dal tasto che gli sta scritto sopra.
      if (hit) onKey(hit, NO_MODIFIERS);
      return;
    }
    if (ev.row === HINT_ROW) {
      // Stessa porta, con i modificatori: gli indicatori rappresentano
      // combo `ctrl`, e una chiave nuda le farebbe cadere nel ramo delle lettere.
      const hit = hitRegion(indicatorRegions, ev.col);
      if (hit) onKey(hit.slice(1), { ...NO_MODIFIERS, ctrl: true });
      return;
    }
    if (ev.row === HEADER_ROW) {
      // Il bottone di restore, stessa porta degli indicatori: la sua
      // chiave è la combo `^t`, e il click la preme invece di chiamare l'azione.
      const hit = hitRegion(frame.headerRegions, ev.col);
      if (hit) onKey(hit.slice(1), { ...NO_MODIFIERS, ctrl: true });
      return;
    }
    onListClick(ev);
  }

  /**
   * Click su un elemento di lista = SOLO FUOCO: il pane
   * prende il focus e la selezione va sull'elemento, nessuna azione parte. Qui
   * il click non sintetizza un tasto, perché nessun tasto nomina una riga o una
   * vista — `↑↓` e `tab` sono relativi — e chiama i setter che la tastiera
   * usa a sua volta. Un click sulla vista già attiva si limita al focus.
   *
   * ECCEZIONE: la riga già selezionata col pane già a fuoco. Lì un tasto che
   * la nomina ESISTE — `⏎`, che agisce proprio su «la riga selezionata» — e il
   * click lo sintetizza, come le superfici della riga launch: due click sulla
   * stessa riga aprono il detail della task o fanno il resume della
   * conversazione, e ogni caso limite (pin stale, nessuna sessione) resta per
   * costruzione quello del tasto. Le righe meta ne sono fuori: `⏎` su di loro
   * non fa nulla, e un click che lo sintetizzasse produrrebbe solo la nota di
   * scarto di `selectedTaskOr`.
   */
  function onListClick(ev: MouseEvent) {
    if (!frame.listGeometry) return;
    const hit = listHit(ev, frame.listGeometry);
    if (!hit) return;
    if (hit.target === 'view') {
      model.setFocus(hit.pane);
      if (hit.pane === 'tasks') model.selectTaskView(hit.key as TaskViewId);
      else model.selectSessionView(hit.key as SessionViewId);
      return;
    }
    if (hit.pane === 'tasks') {
      // Le due righe meta hanno indice fisso; le task riportano l'indice di
      // finestra a quello della lista completa, su cui è keyata la selezione.
      const index = hit.index < META_ROWS ? hit.index : frame.taskWin.start + hit.index;
      if (model.focus === 'tasks' && index === model.selIndex && index >= META_ROWS) {
        onKey('', { ...NO_MODIFIERS, return: true });
        return;
      }
      model.setFocus('tasks');
      model.selectTaskRow(index);
    } else {
      const row = frame.windowRows[hit.index];
      if (!row) return;
      if (model.focus === 'sessions' && row.sessionId === model.selSessionId) {
        onKey('', { ...NO_MODIFIERS, return: true });
        return;
      }
      model.setFocus('sessions');
      model.setSelSessionId(row.sessionId);
    }
  }

  function onKey(input: string, key: Key) {
    // `^C` sta SOPRA il dispatch dei modi, unico tasto a scavalcarlo.
    // Ogni altra combo `ctrl` è un acceleratore, e un acceleratore dentro un
    // modo capturing dev'essere inerte (`input-modes.ts`); questo non è un
    // acceleratore ma la via d'uscita dal processo, e una via d'uscita che
    // funziona solo nella lista non è una via d'uscita. Non è
    // quindi una deroga di `CTRL_DEROGATIONS` — quelle vivono DENTRO un modo e
    // le gestisce il modo, questa li precede tutti.
    if (key.ctrl && input === 'c') {
      onQuitKey();
      return;
    }

    // Un modo capturing consuma TUTTO — acceleratori globali compresi — e le
    // deroghe se le gestisce da sé (`CTRL_DEROGATIONS`). Da qui in giù si è
    // quindi in `normal`, l'unico modo che cede ai `key.ctrl`.
    if (captures(mode)) {
      MODE_KEYS[mode](input, key);
      return;
    }

    // Il ramo CTRL sta PRIMA di quelli su lettera nuda e li chiude
    // tutti. `CTRL+F` e `f` nudo arrivano con lo STESSO `input` ('f'),
    // distinguibili solo da `key.ctrl`: senza questa precedenza `CTRL+F`
    // cadrebbe nel ramo fork e spawnerebbe una sessione invece di aprire la
    // ricerca. Non è un caso isolato della `f` — `^T` aprirebbe un terminale, e
    // ogni lettera legata a un'azione ha la sua combo omonima. Chiudere qui
    // l'intera classe è più solido che ricordarsi un `!key.ctrl` su ognuno dei
    // rami, oggi e a ogni tasto aggiunto domani.
    if (key.ctrl) {
      if (input === 'f') {
        setNote('');
        setMode('search');
      } else if (input === 'k') {
        actions.spawnTaskSession('recap', '^K');
      } else if (input === 'p') {
        actions.spawnTaskSession('preflight', '^P');
      } else if (input === 'r') {
        actions.spawnTaskSession('run', '^R');
      } else if (input === 'u') {
        // `^U` (update del gitlink) bumpa i submodule idonei. Non c'è nessuna
        // schermata da aprire: la misura gira da sé a ogni
        // `GITLINK_SCAN_INTERVAL_MS` e l'unico gesto è l'azione. Nessuna conferma,
        // perché il commit è locale e reversibile.
        //
        // `^U` svuota un campo dentro i modi capturing, ma quelli consumano
        // l'input per intero e non vedono mai questo ramo — stesso doppio
        // significato per contesto già in esercizio su `^F`.
        overlays.gitlink.bump();
      } else if (input === 's') {
        // `^S` apre la pagina delle azioni di spawn. Le
        // schermate sostitutive si aprono tutte con `CTRL` più lettera, e `s`
        // sta per «spawn»; `^A`, che sarebbe l'altra mnemonica, è già
        // inizio-riga dentro ogni campo di testo del deck.
        //
        // Che `^S` arrivi al deck nonostante il flow-control XON/XOFF lo dice una
        // MISURA, non un'opinione: il gate pty di `test/modes-smoke.test.ts` manda
        // `^S` al deck vero dentro un pseudo-terminale e pretende che la pagina si
        // apra, quindi se il byte non arrivasse il test fallirebbe invece di lasciare
        // il dubbio.
        overlays.spawn.openPage();
      } else if (input === 'l') {
        // `^L` apre la pagina delle voci launch, tutte, con esito e
        // attributi. `CTRL` più lettera come le altre schermate sostitutive;
        // `l` sta per launch (e per il log che la pagina apre con la `l` nuda).
        // Libera nel dispatch e non bruciata in ASCII (`ink-input.md`: bruciate
        // `^I ^H ^M ^J ^[`), misurata dal gate pty di `modes-smoke.test.ts`.
        overlays.launch.openPage();
      } else if (input === 't') {
        // `^T` riapre le conversazioni dell'ultimo insieme
        // vivo. La `t` nuda apre un terminale: stesso schema «una lettera, due
        // bersagli» di `^F`/`f`, che il ramo `ctrl` anteposto rende sicuro.
        actions.restoreSessions();
      }
      return;
    }

    if (key.tab) {
      // `tab` cicla la VISTA del pane a fuoco, `←→` spostano il focus fra i due
      // pane: il criterio dell'assegnazione è spaziale. Una freccia orizzontale
      // porta con sé una direzione e i pane sono affiancati (task a sinistra,
      // sessioni a destra), quindi il tasto NOMINA il pane invece di limitarsi
      // a scambiarlo; un catalogo ciclico non ha un verso da rispettare, e un
      // tasto solo gli basta. `shift+tab` (backtab, `[Z`) scorre a rovescio — il
      // verso che un tasto singolo non esprime sta nel modificatore, e su cinque
      // voci risparmia quattro pressioni.
      model.cycleView(key.shift ? -1 : 1);
    } else if (key.leftArrow || key.rightArrow) {
      // Binding ASSOLUTO, non toggle: `←` porta sempre sul pane SINISTRO e `→`
      // sempre sul destro, quindi ripremere lo stesso tasto non riporta
      // indietro. È ciò che lo rende spaziale — la direzione indica una
      // destinazione, e con due colonne un toggle sarebbe indistinguibile solo
      // per caso.
      model.setFocus(key.leftArrow ? 'tasks' : 'sessions');
    } else if (key.upArrow) {
      if (model.focus === 'tasks') model.moveTaskSel(-1);
      else model.setSelSessionId((id) => moveSelection(model.sessionRows, id, -1));
    } else if (key.downArrow) {
      if (model.focus === 'tasks') model.moveTaskSel(1);
      else model.setSelSessionId((id) => moveSelection(model.sessionRows, id, 1));
    } else if (key.return) {
      if (model.focus === 'tasks') {
        // ⏎ apre il DETAIL: il tasto più battuto non è il posto dove inchiodare una
        // scelta di prompt — le shortcut CTRL restano per chi sa già cosa vuole, `⏎`
        // apre il ventaglio. Lo spawn a mani nude è `open`, cioè `⏎ ⏎`.
        const task = actions.selectedTaskOr('⏎', 'aprire');
        if (task) overlays.sheet.open(taskSheet(tasksDir, task, model.detail?.title));
      } else {
        // ⏎ su una sessione = resume in nuova tab. Il binding si rilegge
        // dal sidecar (non dal padre selezionato): vale anche per le spot.
        // Solo se NON è viva: su una viva compass porta davanti la sua
        // tab, e nessun `deck-run` parte (`openSession`, la stessa azione del
        // `⏎` nella ricerca).
        const s = model.selSessionObj;
        if (!s) {
          setNote(
            model.selSessionId
              ? 'pin stale: transcript non più presente'
              : 'nessuna sessione da riprendere',
          );
        } else {
          actions.openSession(s.sessionId, model.resumeSetting);
        }
      }
    } else if (key.delete) {
      // `CANC` non esiste come tasto distinto in Ink: `\x7f`
      // (Backspace) e `\x1b[3~` (Canc) collassano entrambi su `key.delete` con
      // `input` azzerato, quindi a valle non resta niente da cui distinguerli.
      // Il binding vale per entrambi e si accetta come tale: in `normal` non
      // c'è nessun campo di testo da cui Backspace possa rubare un significato,
      // e ogni modo che ne ha uno è capturing e non vede questo ramo. Il modale
      // di conferma è la rete contro chi usa Backspace come «indietro».
      //
      // Il bersaglio lo decide il FOCUS, come per `⏎`: sul pane sessioni il
      // tasto elimina la conversazione selezionata (transcript su disco),
      // altrove pota una task via skill. Due overlay e non uno perché i due
      // effetti non hanno niente in comune oltre al tasto.
      if (model.focus === 'sessions') overlays.drop.open();
      else overlays.purge.open();
    } else if (input === 'C') {
      overlays.text.openCreate();
    } else if (input === 'E') {
      // L'edit ha senso solo su una task reale: le righe meta non ne sono.
      if (!model.selTask) setNote('E → nessuna task selezionata');
      else overlays.text.openEdit(model.selTask);
    } else if (input === 'S') {
      // La chain configurabile ordina solo la prima vista: le altre
      // stanno per id↓ e la ignorano. Editarla da lì sposterebbe righe che non
      // si stanno guardando, quindi `S` è inerte come `F` e lo DICE.
      if (!isPrimaryTaskView(model.taskViewId)) {
        setNote(
          `S → sort: solo sulla vista ${TASK_VIEWS[0]!.label(model.taskCounts)} (ora: ${taskView(
            model.taskViewId,
          ).label(model.taskCounts)}, ${describeSort(FIXED_TASK_SORT)})`,
        );
      } else {
        overlays.view.openSort();
      }
    } else if (input === 'F') {
      // I filtri valgono SOLO sulla vista principale: su `nascoste`
      // riapplicarli non ha senso (quella vista È il loro complemento), su
      // `archiviabili` non li si vuole (è cieca ai filtri per decisione). Stessa
      // forma dell'inerzia di ^K/^P/^R dentro il detail, ma keyed sulla vista
      // invece che sul modo — e come là, l'inerzia lo DICE invece di non fare
      // niente in silenzio.
      if (model.taskViewId !== 'tasks') {
        setNote(
          `F → filtri: solo sulla vista ${TASK_VIEWS[0]!.label(model.taskCounts)} (ora: ${taskView(
            model.taskViewId,
          ).label(model.taskCounts)})`,
        );
      } else {
        overlays.view.openFilter();
      }
    } else if (input === 'f') {
      // Fork della sessione selezionata. Minuscola come `t`/`c`:
      // azione immediata, nessun modale — la `F` maiuscola resta ai filtri.
      actions.forkSession();
    } else if (input === 'p') {
      actions.togglePin();
    } else if (input === 'a') {
      // Marca prioritaria, gemella di `p`. Minuscola perché è
      // un'azione immediata, e `a` per «allarme» (il glifo di riga è 🚨): la
      // `A` maiuscola resta al modale di assegnazione, come `f`/`F` e `c`/`C`.
      actions.togglePriority();
    } else if (input === 'm') {
      // Bersaglio deciso dal focus E dalla selezione: con
      // una riga sessioni selezionata (stale compresa) scorre il modello
      // di resume/fork di quella riga; altrove (focus task, pane sessioni
      // senza selezione) scorre il modello della sessione nuda.
      if (model.focus === 'sessions' && model.selSessionId) {
        actions.cycleResumeModel();
      } else {
        actions.cycleBareModel();
      }
    } else if (input === 'N') {
      // Nota sulla conversazione selezionata. MAIUSCOLA perché apre un
      // modale: nel deck le minuscole sono azioni immediate (`f` fork, `p` pin,
      // `t` term, `c` claude) e le maiuscole aprono un box (`C` create, `E`
      // edit, `S` sort, `F` filtri). Vincolo di focus identico a `p`: vale anche
      // su una pinnata STALE, perché annotare «questa non c'è più, era X» è
      // proprio il caso in cui una nota serve.
      if (model.focus !== 'sessions') {
        setNote('N → titolo: seleziona una sessione (→ per il pane)');
      } else if (!model.selSessionId) {
        setNote('N → nessuna sessione da annotare');
      } else {
        overlays.text.openNote(model.selSessionId);
      }
    } else if (input === 'A') {
      // Assegna la conversazione selezionata a una task. MAIUSCOLA perché
      // apre un modale, e il modale è obbligatorio: il pane
      // task non può fare da picker, perché spostare la selezione lì cambia il
      // parent e la sessione da assegnare sparisce dalla lista sotto le mani.
      // Vincolo di focus identico a `p`/`N`, e vale anche su una pinnata STALE:
      // il binding è nostro, il transcript è di CC — riassegnare una
      // conversazione il cui transcript non c'è più resta legittimo.
      if (model.focus !== 'sessions') {
        setNote('A → assegna: seleziona una sessione (→ per il pane)');
      } else if (!model.selSessionId) {
        setNote('A → nessuna sessione da assegnare');
      } else {
        overlays.assign.open(model.selSessionId, model.bindings.get(model.selSessionId));
      }
    } else if (input === 'T') {
      // Il finder delle task: trovarne una per numero o per titolo fra
      // TUTTE le righe di tasks.md, viste e filtri ignorati. MAIUSCOLA perché
      // apre una schermata, `A` è il precedente esatto; `^T`
      // è il restore delle conversazioni. Non legge la selezione del
      // pane task, come `^F`.
      overlays.finder.open();
    } else if (input === 'H') {
      // Il modale delle combo. MAIUSCOLA perché apre una schermata,
      // e non agisce su una selezione.
      overlays.combo.open(comboLegend);
    } else if (input === 't') {
      actions.openTerminal();
    } else if (input === 'c') {
      // Minuscola = azione immediata, gemella di `t`: entrambe
      // aprono una surface del cappello senza passare da un modale. `C` (create
      // task) resta distinta — stessa lettera, ma la maiuscola è per i modali.
      actions.openClaude();
    } else if (input === 'w') {
      actions.saveCurrentView();
    } else if (input && /^[0-9]$/.test(input)) {
      // `0` entra nello spazio delle cifre: dieci slot, e la mappa
      // cifra → voce la tiene `assignDigits` (le pinnate sulla loro cifra).
      overlays.launch.runDigit(input);
    }
    // Nessun tasto NUDO di uscita: `q` resta libera per un binding futuro, e
    // `esc` in modalità normale è inerte — dentro un overlay continua a
    // chiuderlo, perché quel ramo esce prima di qui. L'unica uscita da tastiera
    // è `^C` battuto due volte (in testa a questo handler); resta poi la
    // chiusura della tab Ptyxis che ospita il processo.
  }

  /**
   * Il MOUSE precede tutto, in ogni modo del deck.
   *
   * Il filtro è incondizionato — anche dentro un campo di testo, anche in un
   * modo che non ha nessuna superficie cliccabile — e non è una precauzione:
   * `useInput` riceve le sequenze SGR come testo (`mouse.ts`, fatto ①), quindi
   * senza filtro un click battuto mentre è aperto il campo del titolo ci
   * scriverebbe dentro `[<0;5;3M`. Un listener raw su stdin non risolverebbe:
   * riceve gli stessi chunk in broadcast e non li sottrae a `useInput`.
   *
   * Il chunk MISTO — un tasto e un click nella stessa scrittura, che arriva
   * come una sola chiamata — si separa a mano: gli eventi vanno al mouse, il
   * testo residuo prosegue verso la tastiera. Solo un chunk di solo mouse
   * chiude qui.
   */
  useInput((raw, key) => {
    const { text, events } = takeMouse(raw);
    for (const ev of events) onMouse(ev);
    if (events.length > 0 && !text) return;
    onKey(text, key);
  });
}
