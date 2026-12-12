import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sanitize } from './width.js';

/**
 * Forma di un ID task: `T` + numero. FONTE UNICA del gate — `parseTasks` lo usa
 * per scartare header/separatore della tabella, `task-edit` per non riscrivere
 * per sbaglio quelle stesse righe. Tenerlo in un posto solo evita che i due gate
 * divergano (uno accetterebbe righe che l'altro rifiuta).
 */
export const TASK_ID_RE = /^T\d+$/;

export interface Task {
  id: string;
  pri: string;
  prog: string;
  desc: string;
  /** `desc` NON sanificata — la forma esatta che sta su tasks.md.
   *  Serve al modale edit: pre-riempire il campo titolo con la versione
   *  sanificata e poi riscriverla su disco sostituirebbe i glifi discordi
   *  (`✔` → `✅`, `❤` → `·`) anche quando l'utente non ha toccato il campo. */
  rawDesc: string;
}

// `fields` è un dizionario grezzo dei bullet `- **Campo**: valore` così che
// un consumer possa leggere chiavi nuove senza toccare il parser.
export interface TaskDetail {
  id: string;
  title: string;
  fields: Record<string, string>;
  description: string;
}

/** La lista delle task e la cartella dei task file di un progetto. `listRel` è
 *  il path della lista relativo alla root, con `/`, nella forma che git accetta
 *  come pathspec anche su Windows. */
export interface TasksHome {
  tasksPath: string;
  tasksDir: string;
  listRel: string;
}

/**
 * La sede delle task, letta a cascata: `tasks/`, con la lista
 * `tasks/0-tasks.md`, quando quel file esiste; altrimenti `docs/tasks.md`, con i
 * task file in `docs/tasks/`. È la regola di `_lw_tasks_dir_of` nel plugin
 * (`scripts/utils/lib-projects.sh`): una cartella `tasks/` senza la lista non
 * basta, perché può essere una cartella di codice del progetto.
 *
 * Il chiamante la risolve una volta e passa i due path insieme: una lista e una
 * cartella risolte in due momenti diversi possono cadere in due sedi, se le
 * task vengono spostate fra le due letture.
 */
export function resolveTasksHome(root: string): TasksHome {
  if (existsSync(join(root, 'tasks', '0-tasks.md'))) {
    return { tasksPath: join(root, 'tasks', '0-tasks.md'), tasksDir: join(root, 'tasks'), listRel: 'tasks/0-tasks.md' };
  }
  return { tasksPath: join(root, 'docs', 'tasks.md'), tasksDir: join(root, 'docs', 'tasks'), listRel: 'docs/tasks.md' };
}

/** Posizione delle celle dentro `line.split('|')`, presa dall'header. */
export interface TaskColumns {
  pri: number;
  prog: number;
  /** Prima cella della descrizione — le successive vanno rijoinate, può contenere `|`. */
  desc: number;
}

/**
 * Indici di colonna della Tasks Overview letti dall'HEADER, non cablati.
 *
 * Cablarli lega il parser al NUMERO di colonne invece che al loro nome: toglierne
 * una fa scivolare tutto di uno e il deck legge la cella sbagliata **senza
 * sollevare un errore** — la descrizione finisce dove si cerca il glifo di
 * progresso, e `updateTasksMdRow` riscrive quella posizione su disco. È la stessa
 * trappola già nota sull'indice di RIGA (selezione keyed su id, mai su posizione),
 * applicata all'indice di colonna.
 *
 * Solo `pri` e `prog` si cercano per nome; la descrizione è per costruzione la
 * colonna successiva a Prog, quindi rinominarla non rompe il parse. `null` = la
 * riga non è l'header — l'header delle Cross Deps (`| Task | Parent | …`) cade qui.
 */
export function headerColumns(line: string): TaskColumns | null {
  const t = line.trim();
  if (!t.startsWith('|')) return null;
  const cells = t.split('|').map((c) => c.trim().toLowerCase());
  if (cells[1] !== 'id') return null;
  const pri = cells.indexOf('pri');
  const prog = cells.indexOf('prog');
  if (pri < 0 || prog < 0) return null;
  return { pri, prog, desc: prog + 1 };
}

/** Una riga task dentro la Tasks Overview, con le colonne del SUO header. */
export interface OverviewRow {
  /** Indice della riga nel file — serve a chi la riscrive. */
  index: number;
  line: string;
  id: string;
  cols: TaskColumns;
}

/**
 * Le righe task della Tasks Overview: FONTE UNICA del confine della tabella,
 * condivisa da `parseTasks` (lettura) e `updateTasksMdRow` (scrittura su disco),
 * come `TASK_ID_RE` e `headerColumns` — due confini scritti in due posti
 * divergerebbero, e quello dello scrittore è quello che fa danno.
 *
 * La tabella apre all'header (`headerColumns`) e chiude alla PRIMA riga che non
 * inizia con `|`; un secondo header ne riapre una, con le proprie colonne. Il
 * confine serve perché la prima cella `^T\d+$` non basta a riconoscere una riga
 * task: le righe della tabella cross-deps dell'Execution Plan
 * (`| T07 | — | ✔️T08 |`) hanno la stessa forma appena perdono il 🔒 davanti
 * all'id, e senza confine diventavano task doppie con Pri = cella Parent e
 * Prog = cella Cross Deps.
 *
 * Il titolo `## Tasks Overview` non entra nel criterio: il gate è l'header, così
 * il deck non dipende dal nome della sezione. Il prezzo: una riga vuota o un
 * commento DENTRO la tabella la chiude, e le righe sotto spariscono dal deck
 * senza errore.
 */
export function overviewRows(lines: readonly string[]): OverviewRow[] {
  const rows: OverviewRow[] = [];
  let cols: TaskColumns | null = null;
  lines.forEach((line, index) => {
    const header = headerColumns(line);
    if (header) {
      cols = header;
      return;
    }
    if (!cols) return;
    const t = line.trim();
    if (!t.startsWith('|')) {
      cols = null;
      return;
    }
    // cells[0] = '' (prima del primo |): l'id è la seconda cella. Header e
    // separatore non matchano `^T\d+$` → scartati.
    const id = (t.split('|')[1] ?? '').trim();
    if (TASK_ID_RE.test(id)) rows.push({ index, line, id, cols });
  });
  return rows;
}

// Estrae le righe `| Tnn | Pri | Prog | Task |` della Tasks Overview — il
// confine della tabella sta in `overviewRows`.
//
// Le righe si parsano solo DOPO aver incontrato l'header: senza indici derivati
// non si tira a indovinare, la lista resta vuota. Un fallimento visibile invece
// di una cella letta al posto sbagliato.
export function parseTasks(content: string): Task[] {
  const tasks: Task[] = [];
  for (const { line, id, cols } of overviewRows(content.split('\n'))) {
    // cells[0] = '' (prima del primo |), cells[last] = '' (dopo l'ultimo |)
    const cells = line.trim().split('|').map((c) => c.trim());
    const pri = cells[cols.pri] ?? '';
    const prog = cells[cols.prog] ?? '';
    // desc = colonna finale; join per resistere a eventuali `|` nella descrizione.
    const desc = cells.slice(cols.desc, -1).join('|').trim();
    // Sanificazione AL CONFINE: tutto ciò che entra da tasks.md è testo
    // arbitrario e può contenere glifi che Ink e il terminale misurano in modo
    // diverso (vedi `width.ts`). Farlo qui invece che a ogni sito di render è
    // ciò che impedisce di dimenticarne uno.
    //
    // `pri` e `prog` sono l'eccezione: NON si sanificano qui perché sono chiavi
    // SEMANTICHE, non testo — `isDone()` e le lookup di `view.ts` confrontano
    // il glifo, e `task-edit` lo riscrive in tasks.md. Sanificarli qui
    // renderebbe `✔` un `✅` anche su disco, cambiando il formato di famiglia.
    // La sanificazione di quei due avviene al display (`displayProg`).
    tasks.push({ id, pri, prog, desc: sanitize(desc), rawDesc: desc });
  }
  return tasks;
}

export function loadTasks(path: string): Task[] {
  return parseTasks(readFileSync(path, 'utf8'));
}

/**
 * Lo SLUG di una task: il nome del suo file senza l'id e coi trattini
 * sciolti in spazi, cioè il buco `{slug}` dei template di titolo.
 *
 * Viene dal NOME del file e non dalla descrizione in `tasks.md` per una ragione
 * di alfabeto: il nome è già dentro quello di `saneNote` per costruzione —
 * minuscolo, separato da trattini, senza punteggiatura — mentre la descrizione
 * porta apostrofi e `/`, che la riduzione toglie senza sostituto saldando le
 * parole (`l'epica/doc` → `lepicadoc`).
 *
 * Stringa VUOTA quando il task file non si trova: chi interpola tratta un buco
 * senza valore come «nessun titolo», invece di comporre un prefisso uguale per
 * ogni task.
 */
export function taskSlug(tasksDir: string, id: string): string {
  const path = findTaskFile(tasksDir, id);
  if (!path) return '';
  return basename(path, '.md').slice(id.length + 1).replace(/-/g, ' ');
}

// Il dash dopo l'ID disambigua i prefissi: `T2-` non matcha `T20-…`.
export function findTaskFile(dir: string, id: string): string | null {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  const prefix = `${id}-`;
  const match = entries
    .filter((f) => f.startsWith(prefix) && f.endsWith('.md'))
    .sort()[0];
  return match ? join(dir, match) : null;
}

// Estrae title (H1, `Task:` prefix strippato), bullet header e blocco
// `## Description`. First-match-wins per chiave: se un campo compare due volte
// (es. una riga Progress `yyyy-MM-dd` residuo template nel body) vince la
// prima — quella dell'header. La description si ferma al successivo `## `.
export function parseTaskDetail(id: string, content: string): TaskDetail {
  let title = '';
  const fields: Record<string, string> = {};
  const descLines: string[] = [];
  let inDesc = false;

  for (const line of content.split('\n')) {
    if (!title && line.startsWith('# ')) {
      // Il cappello `Task:` del template va via: il titolo mostrato è la
      // descrizione, non la categoria (già data dall'id).
      title = line.replace(/^#\s+/, '').replace(/^Task:\s*/, '').trim();
      continue;
    }
    if (line.startsWith('## ')) {
      inDesc = /^##\s+Description\b/.test(line);
      continue;
    }
    if (inDesc) {
      descLines.push(line);
      continue;
    }
    const f = line.match(/^-\s*\*\*(.+?)\*\*:\s*(.*)$/);
    if (f) {
      const key = f[1].trim();
      if (!(key in fields)) fields[key] = f[2].trim();
    }
  }

  // Stessa normalizzazione dell'overview: il task file è testo libero, e la
  // descrizione finisce nel pannello dettaglio dove un glifo mal misurato
  // allarga la riga oltre il bordo del pane.
  const normFields: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) normFields[k] = sanitize(v);
  return {
    id,
    title: sanitize(title),
    fields: normFields,
    description: sanitize(descLines.join('\n').trim()),
  };
}

/**
 * La task è un cappello (epica)?
 *
 * Il marker è `Size: Epic`, e sta sul CAPPELLO perché la parentela la dichiara
 * la figlia (`**Parent Task**`): un padre non sa di averne senza scandagliare
 * tutti gli altri task file, cosa che il deck non può fare nel loop di poll.
 *
 * Legge dal testo INTEGRALE del task file, l'unico posto dove il `Size` esiste:
 * in `tasks.md` quella colonna non c'è, quindi la lista non può rispondere e la
 * domanda ha senso solo dove il file è già stato aperto (il detail).
 *
 * Il valore si legge con `taskSizeWord`, la prima parola del campo: `Size: Epic
 * (cappello)` è un cappello, come per `taskIsCustom`, `taskSize` e il plugin.
 *
 * Testo assente (`null`, task file non ancora letto) → `false`: la mancanza di
 * prova non è prova di cappello, e degradare sul caso comune è l'esito benigno.
 */
export function taskIsEpic(id: string, text: string | null): boolean {
  return taskSizeWord(id, text) === 'epic';
}

/**
 * La PRIMA PAROLA del campo `Size`, minuscola — `''` se il campo manca, è vuoto
 * o il testo non c'è.
 *
 * Grammatica unica del deck per il `Size`, la stessa di `lw_task_members` nel
 * plugin, che definisce il formato: `Size: Custom (membri)` è una lista custom,
 * `Size: Epic (cappello)` un'epica, `Size: l (grande)` una L. Una coda dopo la
 * parola è prosa dell'umano. Quattro lettori con due grammatiche (l'uguaglianza
 * intera per l'epica, la prima parola per gli altri) davano un cappello per il
 * plugin che il deck non riconosceva.
 *
 * Riusa `parseTaskDetail` invece di una regex propria: la grammatica dei bullet
 * header (`- **Campo**: valore`) è già scritta lì, e una seconda copia
 * divergerebbe al primo campo che cambia forma. Confronto case-insensitive — il
 * valore lo scrive un umano nel file, non uno script.
 */
export function taskSizeWord(id: string, text: string | null): string {
  if (!text) return '';
  const size = parseTaskDetail(id, text).fields['Size'] ?? '';
  return /^\s*([A-Za-z]+)/.exec(size)?.[1]?.toLowerCase() ?? '';
}

/**
 * La task è una LISTA CUSTOM (`Size: Custom`)?
 *
 * Una lista custom è un perimetro orchestrabile: elenca nel proprio file, in
 * `## Membri`, task di epiche diverse o senza padre. Come l'epica non ha lavoro
 * eseguibile proprio; a differenza dell'epica i suoi membri non sono figlie, e
 * la sua Prog in `tasks.md` è il suo dato di chiusura.
 *
 * `Size: Mandate` è il nome di prima e vale uguale; lo riscrive
 * `prepare-perimeter` quando passa sul file.
 *
 * Grammatica del valore: la prima parola del campo (`taskSizeWord`), come la
 * legge `lw_task_members` nel plugin. Il plugin definisce il formato, e una
 * lista custom che `run-task` riconosce e il deck no riaprirebbe nel deck il run
 * che la skill rifiuta.
 *
 * Testo assente → `false`, per la stessa ragione di `taskIsEpic`.
 */
export function taskIsCustom(id: string, text: string | null): boolean {
  const size = taskSizeWord(id, text);
  return size === 'custom' || size === 'mandate';
}

/**
 * La task è un PERIMETRO ORCHESTRABILE, epica o lista custom: niente lavoro eseguibile
 * proprio, il lavoro sta nei membri.
 *
 * Predicato unico per chi tratta le due forme allo stesso modo — il recap
 * specializzato, l'azione di orchestrator. Chi le distingue (la coda della
 * riga, il run del detail) chiama `taskIsEpic` o `taskIsCustom`.
 */
export function taskIsPerimeter(id: string, text: string | null): boolean {
  return taskIsEpic(id, text) || taskIsCustom(id, text);
}

/** La forma di una task per chi ne compone le azioni: una task da
 *  eseguire, oppure una delle due forme di perimetro orchestrabile. */
export type TaskShape = 'task' | 'epic' | 'custom';

/**
 * La forma della task, letta una volta dal testo che il detail ha già
 * in mano: un parse solo del campo `Size` per entrambe le domande.
 */
export function taskShape(id: string, text: string | null): TaskShape {
  const size = taskSizeWord(id, text);
  if (size === 'custom' || size === 'mandate') return 'custom';
  if (size === 'epic') return 'epic';
  return 'task';
}

const MEMBERS_HEADING_RE = /^##\s+Membri\s*$/;
/** Heading di livello 1 o 2: chiude la sezione. `###` la divide in gruppi. */
const SECTION_END_RE = /^#{1,2}\s/;
/** Il separatore fra l'`id` di un progetto e l'id di una sua task, `antfarm·T15`. */
export const PROJECT_SEPARATOR = '·';

/** L'identità di un orchestrator: `T<n>` nel repo del perimetro, `<id>·T<n>` nel
 *  repo di un membro di un altro repo. */
export const ORCHESTRATOR_RE = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*·)?T\d+$/;

/** Primo riferimento a una task della riga che non sia la coda di una parola:
 *  `**T52**` e `` `T52` `` valgono, `XT52` no. Il gruppo 1 è l'`id` del
 *  progetto di un riferimento `<id>·T<n>`, una task di un altro repo. */
const TASK_REF_RE = /(?:^|[^A-Za-z0-9_])(?:([A-Za-z0-9][A-Za-z0-9._-]*)·)?(T\d+)(?!\d)/;

/**
 * L'id locale del primo riferimento a una task in `text`, o `null`.
 *
 * Un `<id>·T<n>` nomina la T<n> di un altro progetto (contratto in
 * `docs/perimeter-format.md` del plugin, §Task di un altro repo): letto come
 * la T<n> di questo progetto, metterebbe la figlia sotto il cappello sbagliato.
 * Vale come locale solo con l'`id` di questo progetto (`own`). In `T21·T22` la
 * parola prima del `·` è un id di task, e il riferimento è T21.
 */
export function localTaskRef(text: string, own = ''): string | null {
  const match = TASK_REF_RE.exec(text);
  if (!match) return null;
  const prefix = match[1];
  if (!prefix) return match[2]!;
  if (/^T\d+$/.test(prefix)) return prefix;
  return prefix === own ? match[2]! : null;
}

/**
 * I membri dichiarati in `## Membri` di una lista custom, nell'ordine del file.
 *
 * Copia della grammatica di `lw_task_members` (`scripts/utils/lib.sh` del
 * plugin, contratto in `docs/perimeter-format.md`), riga per riga: una riga per
 * membro a colonna zero che comincia con `- `, vale il primo `T<numero>`;
 * righe indentate, righe dentro un blocco ```` ``` ```` e prosa non contano;
 * la sezione chiude al prossimo `#` o `##`; un id ripetuto conta alla prima
 * riga; la lista custom che elenca sé stessa non conta.
 *
 * Parser TypeScript e non lo script del plugin: lo scan dei
 * task file ha già il testo in mano, uno spawn per lista custom a ogni rilettura
 * costerebbe un processo, e il deck gira fuori da Claude Code, senza
 * `CLAUDE_PLUGIN_ROOT`. La parità la tengono i test sui casi del contratto.
 *
 * Non distingue una lista custom da un'epica: chi chiama sa già cosa ha in mano. Un
 * membro senza task file resta nella lista — il lettore del plugin lo marca
 * `TASK_MEMBER_MISSING`, il deck lo scarta dove conta le righe di `tasks.md`.
 */
export function parseCustomMembers(id: string, text: string | null, own = ''): string[] {
  if (!text) return [];
  const members: string[] = [];
  let inSection = false;
  let inFence = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (MEMBERS_HEADING_RE.test(line)) {
      inSection = true;
      inFence = false;
      continue;
    }
    if (!inSection) continue;
    if (!inFence && SECTION_END_RE.test(line)) break;
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !/^-\s/.test(line)) continue;
    const member = localTaskRef(line, own);
    if (!member || member === id || members.includes(member)) continue;
    members.push(member);
  }
  return members;
}

/**
 * Il cappello dichiarato dalla FIGLIA via `**Parent Task**`, o `null` se il
 * campo è assente/vuoto — il caso comune del template, dove significa «nessun
 * cappello» e non un errore di lettura — o se nomina l'epica di un altro repo
 * (`loom-works·T276`): nel deck di questo progetto la figlia resta senza
 * cappello. Vale il primo riferimento del campo, con la maniglia dopo l'id
 * ignorata (`T142 (epica sistema documentale)`), come in `lw_task_children`.
 *
 * Riusa `parseTaskDetail` come `taskIsEpic`: una grammatica sola per i bullet
 * header. La validità del cappello (esiste ancora? è nella vista? non è un
 * ciclo?) non è compito di questa funzione — la giudica il grouping, che ha la
 * lista intera sotto gli occhi e questa non ce l'ha.
 */
export function taskEpicOf(id: string, text: string | null, own = ''): string | null {
  if (!text) return null;
  const field = parseTaskDetail(id, text).fields['Parent Task'] ?? '';
  return localTaskRef(field, own);
}

/**
 * Testo INTEGRALE del task file, per il detail.
 *
 * Distinto da `loadTaskDetail`, che estrae header e Description per il blocco
 * preview: qui si legge la task per intero — Acceptance, Deliverables,
 * Implementation Notes — e un parse che tenesse solo le sezioni note
 * nasconderebbe proprio ciò per cui si apre l'overlay.
 *
 * `sanitize` al confine come per il detail parsato: il task file è testo libero
 * e porta glifi che Ink e il terminale misurano diversamente. Non torna mai su
 * disco da qui, quindi la sostituzione non ha il rischio di `pri`/`prog`.
 */
export function loadTaskFileText(dir: string, id: string): string | null {
  const path = findTaskFile(dir, id);
  if (!path) return null;
  try {
    return sanitize(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function loadTaskDetail(dir: string, id: string): TaskDetail | null {
  const path = findTaskFile(dir, id);
  if (!path) return null;
  try {
    return parseTaskDetail(id, readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}
