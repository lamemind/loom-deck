// Lo `sheet` è la task FOTOGRAFATA all'apertura — id, titolo e testo integrale
// del task file — e non una vista sulla selezione corrente: l'overlay copre la
// lista, quindi l'oggetto dell'azione deve restare quello che si è scelto anche
// se un tick del poll spostasse la selezione sotto.
//
// Si chiama `sheet` e non `detail` perché in `Deck` `detail` è già il
// `TaskDetail` del blocco preview sotto i pane: due cose vicine con lo stesso
// nome sono una trappola di lettura.
//
// Lo spawn della sessione dalla barra azioni NON sta qui: arriva come callback
// `onAction`, per lo stesso confine di `useSearchOverlay`.
import { useEffect, useMemo, useState } from 'react';
import type { Key } from 'ink';
import {
  DETAIL_FIELD_ROWS,
  DLV_STATUS_ROWS,
  detailCapacity,
  dlvListRows,
  pageStep,
} from '../viewport.js';
import { wrapWithOffsets } from '../width.js';
import { scanText, topForOffset, type Occurrence } from '../text-search.js';
import { parseMarkdown } from '../markdown.js';
import { cpLen, insertAt, isDone, removeAt } from '../layout.js';
import { sanitizeTyped } from '../glyphs.js';
import {
  DETAIL_ACTIONS,
  actionHotkeys,
  detailActions,
  specializeRecap,
  type DetailAction,
  type PromptKind,
  type SpawnActionId,
} from '../spawn-catalog.js';
import { loadTaskFileText, taskShape, type Task } from '../tasks.js';
import { fieldsKey, type FieldSpec, type FieldsCursor, type FieldsIO } from '../fields.js';
import { useDlvMode } from './dlv-mode.js';
import type { ResolvedSpawn } from '../spawn-config.js';
import { withNextRun } from '../deliverables.js';
import { FALLBACK_SETTING, familyIndex, MODEL_FAMILIES, modelOfButton, type ModelSetting } from '../activity-models.js';
import type { Mode } from '../model.js';

export interface Sheet {
  id: string;
  title: string;
  text: string | null;
  /** La task è ✔️ in `tasks.md`: il modo DLV resta leggibile ma spento.
   *  Facoltativo perché è un dato della LISTA, e il detail si può aprire anche
   *  su una task che la lista non ha ancora riletto. */
  done?: boolean;
}

/**
 * Lo `Sheet` di una task, composto in un posto solo: `⏎` sul pane task e
 * `⏎` nel finder aprono lo stesso detail, e due composizioni scritte a mano
 * divergerebbero alla prima modifica (un titolo preso da una fonte diversa, una
 * `done` dimenticata su un lato).
 *
 * `detailTitle` è l'H1 del task file quando il chiamante l'ha già letto: è la
 * forma lunga, mentre la riga di `tasks.md` è troncata a 64 colonne. Assente,
 * il detail non resta senza intestazione — prende la riga di `tasks.md`.
 */
export function taskSheet(tasksDir: string, task: Task, detailTitle: string | undefined): Sheet {
  return {
    id: task.id,
    title: detailTitle || task.desc,
    text: loadTaskFileText(tasksDir, task.id),
    // La Prog della lista, non il campo del task file: è la fonte che il
    // resto del deck legge come «chiusa».
    done: isDone(task.prog),
  };
}

export interface FindState {
  q: string;
  caret: number;
  open: boolean;
}

export interface SheetOverlayDeps {
  rows: number;
  columns: number;
  setMode: (m: Mode) => void;
  setNote: (s: string) => void;
  /**
   * La terna di DEFAULT di un'azione su questa task: default del deck ←
   * override di progetto, coi buchi già riempiti. Arriva come funzione e non
   * come mappa perché dipende dalla task aperta (`{TASK}`, `{slug}`), che il
   * detail conosce e l'attuatore no.
   */
  defaults: (id: SpawnActionId, taskId: string) => ResolvedSpawn;
  /** Spawn dall'area di compilazione: effetto esterno, non nostro. Il `prompt`
   *  è il TESTO che parte davvero — dopo una modifica a mano nessun kind lo
   *  descrive più, quindi il kind non serve più a valle. */
  onAction: (
    taskId: string,
    modelSetting: ModelSetting,
    spawnNote: string,
    prompt: string,
    priority: boolean,
  ) => void;
}

// Le righe dell'area di compilazione del detail, nell'ordine in cui si
// leggono dall'alto. Gli indici sono nominati perché li usano insieme l'handler
// dei tasti e la resa, e un `2` nudo in due file diversi è la coordinata che
// scade appena una riga si sposta.
//
// `priority` sta in coda e non accanto al titolo: le prime quattro righe
// sono i parametri del COMANDO che parte, questa è un attributo della
// conversazione che nasce, e vive nel sidecar invece che nell'argv di deck-run.
export const DROW = { action: 0, prompt: 1, model: 2, title: 3, priority: 4 } as const;

/** Le due voci della riga priorità, nell'ordine degli indici. */
export const PRIORITY_CHOICES = ['no', '🚨 sì'] as const;

/**
 * Le righe dell'area di compilazione per una lista di azioni. Funzione
 * della lista e non costante: la riga azione conta le voci DELLA TASK aperta
 * (su una lista custom manca `run`), e le sue iniziali seguono la stessa lista — una
 * lettera che punta all'indice di un catalogo diverso selezionerebbe la voce
 * accanto.
 */
export function detailFields(actions: ReadonlyArray<DetailAction>): readonly FieldSpec[] {
  return [
    { kind: 'choice', count: actions.length, hotkeys: actionHotkeys(actions) },
    { kind: 'text' },
    { kind: 'choice', count: MODEL_FAMILIES.length },
    { kind: 'text' },
    { kind: 'choice', count: PRIORITY_CHOICES.length },
  ];
}

export function useSheetOverlay(deps: SheetOverlayDeps) {
  const { rows, columns, setMode, setNote, defaults, onAction } = deps;

  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [top, setTop] = useState(0);
  const [action, setAction] = useState(0);
  // Il modello con cui partirà la sessione. Stato del DETAIL e non del
  // deck: si azzera a ogni apertura come scroll e azione, quindi non esiste una
  // selezione invisibile che cambi il comportamento dei tasti della lista.
  const [modelSetting, setModelSetting] = useState<ModelSetting>(FALLBACK_SETTING);
  /** The model of the action, whose button keeps its version when the user comes back to it. */
  const [actionModel, setActionModel] = useState(FALLBACK_SETTING.model);
  // Il titolo con cui nascerà la conversazione (nel sidecar e in
  // `deck-run` il dato si chiama ancora `note`: il rename è di sola etichetta).
  // Si azzera a ogni apertura come scroll, azione e modello: un titolo armato
  // che sopravvive alla chiusura sarebbe uno stato invisibile che cambia il
  // titolo dello spawn successivo.
  const [spawnNote, setSpawnNote] = useState('');
  // Il prompt iniziale, EDITABILE. Quello che si legge nel campo è quello
  // che parte: non un'anteprima di qualcos'altro.
  const [prompt, setPrompt] = useState('');
  // La conversazione nasce già marcata prioritaria? Si azzera a ogni
  // apertura come gli altri campi: una marca armata che sopravvive alla chiusura
  // farebbe partire prioritaria la conversazione successiva, senza che nulla a
  // schermo lo dica.
  const [priority, setPriority] = useState(false);
  /** La task aperta è un perimetro orchestrabile (`Size: Epic` o `Size: Custom`)? Deciso UNA
   *  VOLTA all'apertura, dal testo che il detail ha già in mano: rifarlo a ogni
   *  cambio di azione riparserebbe l'intero task file per un campo dell'header. */
  const [perimeter, setPerimeter] = useState(false);
  /** Le azioni offerte sulla task aperta (`detailActions`), decise
   *  all'apertura insieme alla forma. `action` indicizza QUESTA lista. */
  const [actions, setActions] = useState<ReadonlyArray<DetailAction>>(DETAIL_ACTIONS);
  const [cursor, setCursor] = useState<FieldsCursor>({ row: DROW.action, caret: 0 });
  // Il secondo modo del detail: la lista dei DLV al posto dell'area di
  // compilazione, alternata da `tab`.
  const dlv = useDlvMode();

  // `open` distingue i due modi in cui la ricerca
  // si lascia: `esc` butta via ciò che il modale ha prodotto (`find` a null,
  // evidenziazione via), `⏎` lo congela e restituisce il controllo allo strato
  // sotto — campo chiuso, occorrenze ancora colorate, scroll dov'era. Senza il
  // flag i due gesti collasserebbero su uno solo.
  const [find, setFind] = useState<FindState | null>(null);
  const [occIdx, setOccIdx] = useState(0);

  // Cornici da scalare: box esterno (2 bordi + 2 padding) + box testo (2 bordi +
  // 2 padding) = 8. Sottostimare tronca un carattere, sovrastimare manda a capo
  // una riga che il budget d'altezza non ha contato.
  const width = Math.max(20, (columns || 80) - 8);
  // Il markdown si rende PRIMA del wrap, e il resto della catena lavora
  // sul testo reso: `**foo**` occupa 3 colonne rese e 7 grezze, quindi
  // wrappare sui marker manderebbe a capo su un conteggio che il terminale non
  // disegna. Memo separato dal wrap perché il parse dipende solo dal testo: un
  // resize ri-wrappa il testo, non lo ri-parsa.
  const doc = useMemo(() => (sheet?.text ? parseMarkdown(sheet.text) : null), [sheet]);
  // Le righe conservano i propri offset invece di essere appiattite a stringa:
  // è ciò che rende l'evidenziazione un'intersezione di intervalli invece di un
  // caso speciale per il match spezzato dall'a-capo. Gli offset indicizzano il
  // testo RESO, ed è l'unica coordinata coerente — il sorgente non è ciò che sta
  // a schermo.
  const lines = useMemo(() => (doc ? wrapWithOffsets(doc.text, width) : []), [doc, width]);
  // L'area sotto il testo cambia altezza col modo: cinque righe di campi,
  // oppure la lista DLV più la sua riga di stato. Il testo prende il resto.
  const searching = find?.open === true;
  const dlvRows = dlvListRows(rows, searching, dlv.dlvs.length);
  const capacity = detailCapacity(
    rows,
    searching,
    dlv.active ? dlvRows + DLV_STATUS_ROWS : DETAIL_FIELD_ROWS,
  );
  const maxTop = Math.max(0, lines.length - capacity);

  // Lo scan gira sulla STESSA stringa che si renderizza: cercare su un testo
  // diverso da quello a schermo darebbe offset che indicizzano un altro
  // documento, cioè un'evidenziazione spostata di N caratteri e nessun errore.
  //
  // Quella stringa è il testo RESO, non il sorgente: si cerca ciò che si vede.
  // Ne discende che `**` non è cercabile — è la conseguenza voluta, perché a
  // schermo non c'è.
  const findRes = useMemo(
    () => (find && doc ? scanText(doc.text, find.q) : { occ: [] as Occurrence[], error: '' }),
    [find?.q, doc],
  );
  // L'indice si clampa qui invece di essere corretto a ogni `setOccIdx`: la
  // lista si accorcia da sola mentre si digita, e un indice fuori range vivrebbe
  // per il tempo di un render.
  const occCur = findRes.occ.length > 0 ? Math.min(occIdx, findRes.occ.length - 1) : -1;

  // Salto all'occorrenza corrente, centrata. Non dipende da `top`, quindi non si
  // auto-rilancia; dipende da `lines` e `capacity`, quindi un resize ricalcola
  // la posizione senza toccare le occorrenze — che sono offset del testo reso e il
  // resize non le sposta.
  useEffect(() => {
    const o = occCur >= 0 ? findRes.occ[occCur] : undefined;
    if (!o) return;
    setTop(topForOffset(lines, o.start, capacity));
  }, [findRes, occCur, lines, capacity]);

  function open(next: Sheet) {
    // Calcolati qui e usati subito: `setPerimeter` e `setActions` non hanno
    // ancora aggiornato lo stato quando `setPrompt` gira, quindi i valori
    // locali sono gli unici leggibili ora.
    const shape = taskShape(next.id, next.text);
    const isPerimeter = shape !== 'task';
    const list = detailActions(shape);
    const kind = specializeRecap(list[0]!.kind, isPerimeter);
    setSheet(next);
    setTop(0);
    setAction(0);
    setPerimeter(isPerimeter);
    setActions(list);
    // I tre campi partono dalla terna dell'azione, risolta sul
    // catalogo e sugli override di progetto: su una task Epic la prima azione
    // specializza a `recap-epic`, che può portare valori diversi da `recap`.
    // Lo stesso su una lista custom: il suo recap è `recap-status-epic`.
    const d = launchDefaults(kind, next);
    selectActionSetting(d.modelSetting);
    setSpawnNote(d.title ?? '');
    setPrompt(d.prompt ?? '');
    setPriority(false);
    setCursor({ row: DROW.action, caret: 0 });
    setFind(null);
    setOccIdx(0);
    // Il modo DLV replica `run` con una selezione e `open` senza: le
    // terne gli arrivano già risolte, override di progetto compreso.
    dlv.open({
      id: next.id,
      text: next.text,
      done: next.done === true,
      run: defaults('run', next.id),
      open: defaults('none', next.id),
    });
    setNote('');
    setMode('detail');
  }

  /** What an action launches: `run` has the model and the effort of the next run of the Run Plan. */
  function launchDefaults(kind: SpawnActionId, { id, text }: Sheet): ResolvedSpawn {
    return kind === 'run' ? withNextRun(defaults(kind, id), text) : defaults(kind, id);
  }

  function selectActionSetting(setting: ModelSetting) {
    setModelSetting(setting);
    setActionModel(setting.model);
  }

  /** Cambia l'azione e RISCRIVE i tre campi col default del nuovo kind.
   *
   *  Nessuna preservazione delle scelte fatte a mano: col fuoco per riga un
   *  cambio di azione ACCIDENTALE non esiste — `←→` cambiano azione solo dalla
   *  riga azione — quindi la preservazione difenderebbe da nulla e costerebbe
   *  campi che non tornano più al default della nuova azione.
   *
   *  Da qui passa anche il TITOLO: il campo mostra quello che partirà, come il
   *  prompt e il modello. */
  function selectAction(index: number) {
    setAction(index);
    if (!sheet) return;
    const kind = specializeRecap(actions[index]!.kind, perimeter);
    const d = launchDefaults(kind, sheet);
    setPrompt(d.prompt ?? '');
    selectActionSetting(d.modelSetting);
    setSpawnNote(d.title ?? '');
  }

  // Il ponte fra le righe e gli stati. Le righe restano
  // TIPIZZATE dove vivono (`ModelSetting`, indice dell'azione) invece di finire in
  // un record generico: `fields.ts` governa la grammatica, non il modello dati.
  const fieldsIO: FieldsIO = {
    text: (row) => (row === DROW.prompt ? prompt : spawnNote),
    setText: (row, next) => (row === DROW.prompt ? setPrompt(next) : setSpawnNote(next)),
    choice: (row) =>
      row === DROW.action
        ? action
        : row === DROW.priority
          ? priority
            ? 1
            : 0
          : familyIndex(modelSetting.model),
    setChoice: (row, index) => {
      if (row === DROW.action) selectAction(index);
      else if (row === DROW.priority) setPriority(index === 1);
      else setModelSetting({ ...modelSetting, model: modelOfButton(index, actionModel) });
    },
  };

  function close() {
    setMode('normal');
    setSheet(null);
    setFind(null);
  }

  function scroll(delta: number) {
    setTop((t) => Math.max(0, Math.min(maxTop, t + delta)));
  }

  /** Modifica la query: l'insieme delle occorrenze cambia, quindi si riparte
   *  dalla prima. Il movimento del caret NON passa di qui — sposta il cursore,
   *  non i risultati. */
  function editFind(next: (f: FindState) => FindState) {
    setFind((f) => (f ? next(f) : f));
    setOccIdx(0);
  }

  function moveOcc(d: number) {
    const n = findRes.occ.length;
    if (n === 0) return;
    setOccIdx((i) => (Math.min(i, n - 1) + d + n) % n);
  }

  // Il campo di ricerca è un modale DENTRO il detail, e lo intercetta per
  // intero: mentre è aperto mangia ogni lettera nuda, `g`/`G` compresi.
  function onFindKey(input: string, key: Key) {
    if (key.escape) {
      // Annulla: butta via ciò che il modale ha prodotto. Lo scroll resta dove
      // la ricerca l'ha portato — riavvolgerlo sarebbe una terza semantica che
      // nessun tasto ha chiesto.
      setFind(null);
    } else if (key.return) {
      // Congela: campo chiuso, occorrenze ancora colorate, scroll intatto.
      setFind((f) => (f ? { ...f, open: false } : f));
    } else if (key.upArrow) {
      moveOcc(-1);
    } else if (key.downArrow) {
      moveOcc(1);
    } else if (key.leftArrow || key.rightArrow) {
      const d = key.leftArrow ? -1 : 1;
      setFind((f) => (f ? { ...f, caret: Math.max(0, Math.min(cpLen(f.q), f.caret + d)) } : f));
    } else if (key.backspace || key.delete) {
      editFind((f) =>
        f.caret > 0 ? { ...f, q: removeAt(f.q, f.caret - 1), caret: f.caret - 1 } : f,
      );
    } else if (key.ctrl) {
      // `^U` svuota, come il filtro del modale assegnazione; ogni altra combo
      // è no-op — `^F` incluso, siamo già dentro.
      if (input === 'u') editFind((f) => ({ ...f, q: '', caret: 0 }));
    } else if (input && !key.meta) {
      const ins = sanitizeTyped(input);
      editFind((f) => ({ ...f, q: insertAt(f.q, f.caret, ins), caret: f.caret + cpLen(ins) }));
    }
  }

  // Due zone (testo scrollabile + area di compilazione) e una posizione per
  // ognuna. Il modo cattura TUTTO, acceleratori `^K`/`^P`/`^R` compresi: chi è
  // già nel detail ha i bottoni. L'unica deroga è `^F`, che qui apre la ricerca
  // nel testo invece di quella sulle conversazioni.
  //
  // Le righe dei campi si scorrono con `↑↓`, che quindi NON scrollano il
  // testo: la lettura del task file resta su `PgUp`/`PgDn`, cioè una granularità
  // sola invece di due. È un costo reale su un task file lungo, ed è il prezzo di
  // avere `↑↓` nel loro significato di sempre (muovere il fuoco) su una schermata
  // che ospita insieme un documento e dei campi.
  function onKey(input: string, key: Key) {
    if (find?.open) {
      onFindKey(input, key);
      return;
    }

    if (key.ctrl && input === 'f') {
      // Deroga dichiarata (`CTRL_DEROGATIONS.detail`): fuori dal detail `^F` è
      // la ricerca conversazioni, qui la ricerca nel testo. La query sopravvive
      // a una chiusura con `⏎`, quindi riaprire riprende da dov'era.
      setFind((f) => (f ? { ...f, open: true } : { q: '', caret: 0, open: true }));
      return;
    }

    if (key.tab) {
      // `tab` alterna area di compilazione e lista DLV: `fieldsKey` non lo
      // consuma, e il `tab` che cicla le viste vive solo nella lista.
      dlv.toggle();
      return;
    }

    if (key.escape) {
      // Uno strato alla volta: se resta un'evidenziazione congelata, `esc`
      // smonta quella; il detail lo chiude il secondo.
      // Nessun reset di `sel`: la selezione della lista non è mai stata
      // toccata, quindi si ritrova esattamente dov'era.
      if (find) setFind(null);
      else close();
      return;
    }
    if (key.return && dlv.active) {
      // Nel modo DLV `⏎` lancia `run` col perimetro eseguibile scelto; senza
      // selezione apre la task a mani nude, come l'azione `open` dei campi.
      const launch = dlv.launch();
      if (!launch) return;
      if ('problem' in launch) {
        setNote(`⚠ ${launch.problem}`);
        return;
      }
      const id = sheet?.id;
      close();
      if (id) onAction(id, launch.modelSetting, launch.title, launch.prompt, false);
      return;
    }
    if (key.return) {
      // `⏎` esegue SEMPRE l'azione selezionata, da qualunque riga: i campi sono
      // di una riga sola, quindi nessuno di loro ha da farci un a-capo.
      // Il kind viaggia specializzato quanto il prompt che lo accompagna: se il
      // campo è stato svuotato a mano il testo non parte e resta lui a dire cosa
      // ricevera' la sessione, quindi i due non possono divergere.
      const id = sheet?.id;
      const note = spawnNote.trim();
      const text = prompt.trim();
      close();
      if (id) onAction(id, modelSetting, note, text, priority);
      return;
    }
    if (key.pageUp) {
      scroll(-pageStep(capacity));
      return;
    }
    if (key.pageDown) {
      scroll(pageStep(capacity));
      return;
    }

    if (dlv.active) {
      dlv.onKey(input, key);
      return;
    }

    // Tutto il resto è dell'area di compilazione. Ciò che non consuma resta
    // inerte — dentro un modo capturing è la scelta giusta: gli acceleratori
    // globali non devono riattivarsi, e su una riga a scelta una lettera che
    // non è la sua non deve finire in nessun campo.
    fieldsKey(input, key, detailFields(actions), cursor, setCursor, fieldsIO);
  }

  return {
    sheet,
    doc,
    top,
    action,
    actions,
    model: modelSetting.model,
    spawnNote,
    prompt,
    priority,
    cursor,
    find,
    lines,
    capacity,
    maxTop,
    findRes,
    occCur,
    dlv,
    dlvRows,
    open,
    onKey,
    scroll,
  };
}
