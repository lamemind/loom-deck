// Glifi letterali del frame e formatter di display. Fase VISTA, ma senza JSX:
// tutto qui è puro e testabile, e nessun sito di render scrive un glifo nudo.
import { sanitize } from './width.js';
// Il catalogo dei modelli è DATO PURO (`spawn-catalog.ts`) e non importa
// nessuno: la fase vista può leggerlo senza ciclo.
import { MODELS, type ModelKind } from './spawn-catalog.js';

// Glifi LETTERALI del JSX. I dati passano dai loader, che sanificano al
// confine; questi no — quindi passano da `sanitize` una volta qui, così nessun
// sito di render scrive un glifo nudo. `↳ ○ ▸ ⏎ · − ↑ ↓` sono già concordi e
// restano intatti; `▶` e `⚠` sono discordi e vengono sostituiti (`width.ts`).
export const CARET = sanitize('▶ ');
export const CARET_OFF = '  ';
export const WARN = sanitize('⚠');
// Prefisso del sessionId mostrato in lista: stesso dato e stessa lunghezza del
// widget `⛓ <8 char>` della statusline, così le due superfici si confrontano a
// occhio.
export const SID_CHARS = 8;

/** Segnaposto della colonna task su una riga senza binding. Una cella
 *  vuota di soli spazi lascerebbe un buco che si legge come "colonna finita",
 *  e la riga tornerebbe a sembrare disallineata pur non essendolo. */
export const TASK_EMPTY = '·';

/** Colonna modello della lista sessioni. Larghezza COSTANTE e non
 *  misurata come `taskW`/`ageW`: il dominio è chiuso e le short sono tutte
 *  larghe 3, quindi farla passare per `sessionCols` ricalcolerebbe a ogni
 *  render un numero già noto. */
export const MODEL_W = 3;

/** Le short sono CHIESTE, non derivate: `slice(0,3)` darebbe `opu` e `hai`, e
 *  sbaglierebbe proprio le due voci su quattro che a occhio non si controllano
 *  (`fab` e `son` coincidono col troncamento e coprono l'errore). La chiave è
 *  il token di FAMIGLIA, non l'id intero: `claude-opus-5 → ops` sarebbe un
 *  calco della generazione corrente, falso al primo bump e col sintomo del
 *  fallback «ignoto» proprio sul modello più usato. */
export const MODEL_SHORT: Record<string, string> = {
  fable: 'fab',
  opus: 'ops',
  sonnet: 'son',
  haiku: 'hak',
};

/** Nessun record assistant: la conversazione non ha ancora girato. Stesso
 *  glifo della cella task vuota accanto — il vocabolario non cresce. */
export const MODEL_EMPTY = TASK_EMPTY;

/** Id presente ma fuori dalle famiglie note: gira su qualcosa che la lista non
 *  sa nominare. Distinto dall'assenza, o un'estensione mancata del catalogo si
 *  legge come una riga normale e si scorre senza notarla; l'id per intero sta
 *  nel blocco preview. */
export const MODEL_UNKNOWN = '?';

/** Le short di `MODEL_SHORT` nell'ordine POSIZIONALE di `MODELS`, non
 *  quello di inserimento dell'oggetto sopra: il blocco selettore della nuda
 *  sulla riga launch cicla su questo elenco, e `index`/`originIndex` restano
 *  indici in `MODELS` — derivarlo da lì invece di scriverlo a mano evita una
 *  seconda lista capace di disallinearsi al primo modello aggiunto. */
export const MODEL_SHORT_LIST: readonly string[] = MODELS.map((m) => MODEL_SHORT[m]!);

export function modelShort(id: string): string {
  if (!id) return MODEL_EMPTY;
  const lower = id.toLowerCase();
  for (const [family, short] of Object.entries(MODEL_SHORT)) {
    if (lower.includes(family)) return short;
  }
  return MODEL_UNKNOWN;
}

/**
 * Id di modello → alias del CLI, stesso catalogo di `modelShort`
 * (`MODEL_SHORT`): un id vuoto o fuori famiglia (gli stessi due casi che qui
 * rendono `·` e `?`) torna `null` invece di un valore inventato — il chiamante
 * degrada a `MODEL_DEFAULT` senza marcare nessun bottone come provenienza,
 * perché su quei due casi non c'è una provenienza vera da dichiarare.
 */
export function modelAlias(id: string): ModelKind | null {
  if (!id) return null;
  const lower = id.toLowerCase();
  for (const family of Object.keys(MODEL_SHORT)) {
    if (lower.includes(family)) return family as ModelKind;
  }
  return null;
}

// Colonna liveness, larga 1, incollata al sessionId senza gutter proprio:
// il glifo qualifica QUELL'id, e uno spazio in mezzo lo farebbe leggere come una
// colonna a sé. Entrambi Ambiguous (EAW) → 1 colonna per il terminale e 1 cella
// per Ink, quindi concordi (invariante ① di width.ts): il pieno/vuoto del
// cerchio è l'unico asse che varia, e resta scandibile in verticale.
//
// Sulla riga CHIUSA c'è uno spazio e non un terzo glifo: le chiuse sono la
// maggioranza di ogni lista, e marcarle vorrebbe dire disegnare N volte «niente
// da dire» — la colonna diventerebbe rumore invece di un segnale.
//
// La riga del pane task adotta la stessa coppia, nella stessa forma (glifo
// attaccato all'id che qualifica, colore e grassetto sull'id) e con lo stesso
// significato. L'unica differenza ammessa è la POPOLAZIONE su cui il glifo si
// pronuncia — una conversazione di là, le N conversazioni di una task di qua,
// con un rollup che fa vincere `busy`. Riusarli con un significato spostato
// sarebbe un falso amico, peggio di un glifo nuovo.
export const LIVE_IDLE = '●';
export const LIVE_BUSY = '◍';
export const LIVE_NONE = ' ';
/** Un turno headless in corso (`claude -p`): un processo scrive sul
 *  transcript, ma non c'è nessuna tab a cui tornare. Glifo nuovo e non `◍`
 *  ricolorato: `◍` promette una tab che lavora, e il `⏎` su una headless non
 *  porta da nessuna parte. Stessa famiglia di cerchi, stessa larghezza 1 e
 *  concorde (`agrees`), quindi la colonna resta scandibile in verticale. */
export const LIVE_HEADLESS = '◐';

/** Il glifo e il colore della colonna liveness per UNA conversazione o
 *  per il rollup di una task: un posto solo per la scelta, che lista sessioni,
 *  riga task e preview leggono uguale. `null` = chiusa. */
export function liveCell(
  live: { status: 'idle' | 'busy' } | null | undefined,
  headless: boolean,
): { glyph: string; color: 'yellow' | 'green' | 'magenta' | undefined } {
  if (live) return live.status === 'busy' ? { glyph: LIVE_BUSY, color: 'yellow' } : { glyph: LIVE_IDLE, color: 'green' };
  if (headless) return { glyph: LIVE_HEADLESS, color: 'magenta' };
  return { glyph: LIVE_NONE, color: undefined };
}

/**
 * Colonna di stato di un DLV nella lista del detail, larga 3 in tutte e
 * tre le forme: il numero e il testo che seguono restano incolonnati.
 *
 * La selezione è `[•]` e non `[x]`: nel task file `[x]` vuol dire FATTO, e sulla
 * stessa schermata il testo reso sopra la lista lo mostra proprio con quel
 * significato. Un `[x]` che sotto vuol dire «scelto» sarebbe un falso amico. Il
 * fatto porta la spunta del Done della lista task, lo stesso glifo per la
 * stessa idea.
 */
export const DLV_MARK = {
  done: sanitize('✔'),
  open: '[ ]',
  picked: '[•]',
} as const;

export const DLV_MARK_W = 3;

// Marker Done per il DISPLAY. `task.prog` resta il `✔️` letto da tasks.md —
// `isDone()` e le lookup di `view.ts` ci confrontano sopra, e `task-edit` lo
// riscrive sul file: è una chiave semantica, non testo. Qui `sanitize` lo
// traduce nel suo gemello concorde (`✅`) solo per finire nel frame.
//
// `blank` spegne la cella su un'epica: il glifo di stato descrive il
// cappello, che non si esegue, non le task che ne realizzano il piano. Due
// spazi e non stringa vuota, o la colonna successiva slitterebbe di 2 sulle
// sole righe cappello.
export function displayProg(prog: string, blank = false): string {
  return blank ? '  ' : sanitize(prog);
}

/**
 * Coda della riga task: il contatore di conversazioni, nella colonna
 * ancorata al bordo destro del pane — la colonna è resa `pad(…, 'right')`,
 * quindi ciò che sta in fondo alla stringa cade sempre nella stessa colonna.
 *
 * Vive qui e non nel sito di render perché la STESSA stringa serve due volte —
 * a misurare la larghezza della colonna (sulla vista completa, `taskColumns` in
 * `view.ts`) e a disegnarla (sulla finestra, `TaskRow` in `ui/task-row.tsx`),
 * entrambe via `rowTail`. Due formattazioni gemelle
 * divergerebbero alla prima modifica, e la colonna risulterebbe larga quanto
 * una stringa che nessuno scrive.
 *
 * Il contatore spezza vive e totali (`(1/5`) invece di sommarle: un
 * numero solo cresce e non torna più indietro, quindi dice quanta storia ha la
 * task e non se lì sta succedendo qualcosa adesso. A zero vive resta il solo
 * totale (`(5`): scrivere `(0/5` metterebbe uno zero su quasi tutte le righe di
 * ogni lista, e il segnale sparirebbe nel rumore.
 *
 * La parentesi di CHIUSURA cade sempre. La colonna è ancorata a destra, quindi
 * la `)` costerebbe una cella per spostare verso l'interno l'unica cosa che si
 * legge davvero; il bordo del pane chiude già il gruppo. Quella di apertura
 * serve invece a staccare il contatore dalla descrizione a lunghezza libera che
 * gli sta a sinistra — l'asimmetria è voluta.
 */
export function taskTail(live: number, total: number): string {
  return total > 0 ? (live > 0 ? `(${live}/${total}` : `(${total}`) : '';
}

/**
 * Coda della riga CAPPELLO: rollup delle figlie dichiarate, cieco a
 * filtri e viste (come `total` di `taskTail` sopra) — cieco anche a quale
 * cappello sta guardando la selezione, perché conta TUTTE le figlie dichiarate
 * ovunque nel progetto, non solo quelle nella vista corrente.
 *
 * Graffa e non tonda, per non confondersi col contatore conversazioni che
 * questa cella SOSTITUISCE sul cappello. Nessuna chiusa, come
 * `taskTail`: la colonna è ancorata a destra, il bordo del pane chiude già il
 * gruppo. Un cappello senza figlie (`total === 0`) rende coda VUOTA — non
 * `{0/0}`, che scriverebbe uno zero rumoroso su ogni epica ancora senza figlie.
 */
export function epicTail(rollup: { closed: number; total: number } | undefined): string {
  if (!rollup || rollup.total === 0) return '';
  return `{${rollup.closed}/${rollup.total}`;
}

/**
 * Coda della riga LISTA CUSTOM: membri chiusi sui membri elencati in
 * `## Membri`, cieca a filtri e viste come quella del cappello.
 *
 * Quadra e non graffa: tonda = conversazioni, graffa = figlie, quadra = membri.
 * I membri non sono figlie, e due grafie per due parentele diverse evitano di
 * leggere una lista custom come un'epica. Stesse regole di `epicTail`: nessuna
 * chiusa, coda vuota a zero membri.
 */
export function customTail(rollup: { closed: number; total: number } | undefined): string {
  if (!rollup || rollup.total === 0) return '';
  return `[${rollup.closed}/${rollup.total}`;
}

/**
 * Spina di blocco: connette visivamente cappello e figlie nel Tasks
 * pane. Tratti di box (`┌ │ └`), non nell'alfabeto concorde dichiarato in testa
 * al file ma verificati concordi a sé (`agrees()` vale per tutti e tre) —
 * `sanitize` qui è quindi un no-op, applicato per la stessa disciplina delle
 * altre costanti di questo file: nessun sito di render scrive un glifo nudo.
 */
const BLOCK_GLYPH: Record<'┌' | '│' | '└', string> = {
  '┌': sanitize('┌ '),
  '│': sanitize('│ '),
  '└': sanitize('└ '),
};

/** Cella della spina per una riga: vuota per una task normale, che NON
 *  riserva le 2 colonne (la lista ha due punti di partenza della
 *  descrizione, uno per le righe di blocco e uno per le altre). */
export function blockCell(mark: '┌' | '│' | '└' | undefined): string {
  return mark ? BLOCK_GLYPH[mark] : '';
}

/** Contatore di una riga META del pane task (`≡ tutte`, `○ spot`), che
 *  non è una colonna ancorata a niente. Prende comunque la grafia senza chiusa:
 *  due forme dello stesso oggetto a due righe di distanza si leggono come un
 *  errore, mentre una forma sola applicata anche dove la sua ragione non serve
 *  si legge come una convenzione. */
export function metaCount(n: number): string {
  return n > 0 ? ` (${n}` : '';
}

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fmtDateTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Come `fmtDateTime`, ma con l'assenza resa esplicita: le date lette dal
 *  transcript (`firstPromptTs`, `lastReplyTs`) valgono 0 quando il record non
 *  c'è, e 0 formattato darebbe il 01/01/1970 — una data vera al posto di un
 *  dato mancante. */
export function fmtDateTimeOr(ts: number, absent = '-'): string {
  return ts > 0 ? fmtDateTime(ts) : absent;
}

// Sola ora del giorno: l'ora del giro di una voce launch. Il giorno non ci
// sta, e su un dato che si rimisura in giornata non servirebbe.
export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Età relativa compatta (ms epoch → "2m"/"3h"/"5d") per il preview sessioni.
export function relTime(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

/**
 * Ripulisce un chunk di stdin prima di scriverlo in un campo di testo.
 *
 * `useInput` consegna il CHUNK letto da stdin, non un tasto: un incollaggio — o
 * una raffica piu' veloce di una read — arriva come stringa unica, byte di
 * controllo compresi. Non si vedono a schermo, ma Ink li conta nella larghezza
 * della riga, e in un campo che finisce su disco (la nota) resterebbero
 * li' per sempre. Le newline diventano SPAZIO invece di sparire: incollare due
 * righe deve separare le parole, non fonderle.
 */
export function sanitizeTyped(s: string): string {
  return s.replace(/[\r\n]/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '');
}

export const META_KEYS = ['Priority', 'Size', 'Estimated Time', 'Progress'];
