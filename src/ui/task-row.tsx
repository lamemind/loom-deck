// La riga di lista di UNA task, condivisa fra il pane task, la schermata di
// assegnazione e il finder.
//
// Una copia ricomposta a mano in un'altra sede divergerebbe senza errore — la
// sede renderebbe righe valide, solo diverse — quindi nessun test la vedrebbe e
// ogni evoluzione della lista si fermerebbe al suo confine.
//
// Le sedi differiscono per poche cose, tutte parametri: la larghezza utile, il
// concetto di fuoco (le schermate sostitutive sono sempre a fuoco), la finestra
// di righe che il chiamante ha già ritagliato e, nel solo finder, il testo da
// evidenziare.
import { Text } from 'ink';
import { cut, pad, sanitize, termWidth } from '../width.js';
import { isDone } from '../layout.js';
import { scanText, sliceLine } from '../text-search.js';
import {
  CARET,
  CARET_OFF,
  blockCell,
  displayProg,
  liveCell,
} from '../glyphs.js';
import { padId, rowTail, type BlockMark, type TaskRowData } from '../view.js';
import type { Task } from '../tasks.js';

export function TaskRow({
  task,
  sel,
  focused,
  width,
  idW,
  tailW,
  data,
  blockMark,
  mark,
}: {
  task: Task;
  sel: boolean;
  /** Il pane cede il fuoco all'altro pane; una schermata sostitutiva no. */
  focused: boolean;
  /** Colonne utili della sede — `paneTextWidth` di là, `assignTextWidth` di qua. */
  width: number;
  /** Larghezze misurate sulla popolazione COMPLETA della vista, mai sulla
   *  finestra: derivarle dalle righe a schermo sposta le colonne a ogni scroll.
   *  `tailW` include già il proprio gutter; `0` = colonna spenta. */
  idW: number;
  tailW: number;
  data: TaskRowData;
  /** Spina di blocco per id, SOLO dal Tasks pane: la schermata di
   *  assegnazione filtra su una popolazione diversa, dove `└` (ultimo del
   *  blocco) non avrebbe più il significato posizionale che porta in lista.
   *  Assente = nessuna riga marcata. */
  blockMark?: ReadonlyMap<string, BlockMark>;
  /** Testo da evidenziare nella descrizione, dal finder. Assente o vuoto
   *  = nessuna evidenza. */
  mark?: string;
}) {
  // Il predicato è UNO e si valuta qui una volta sola: da lui dipendono
  // tutte e tre le evidenze (id in grassetto+colore, glifo, numeratore in coda).
  // Tre condizioni scritte in tre siti divergono alla prima modifica, e la riga
  // finirebbe per dire due cose diverse su sé stessa.
  const live = data.live.get(task.id) ?? null;
  // Stessa resa dell'hash conversazione del pane sessioni, perché è lo stesso
  // stato: `◍` giallo di là e `◍` nero di qua sarebbero due grafie di una cosa
  // sola.
  //
  // Attaccato all'id, non staccato: il glifo qualifica QUELL'id, e uno spazio in
  // mezzo lo farebbe leggere come una colonna a sé. Consuma il primo dei due
  // spazi verso Pri, quindi la riga non si allarga di una cella quando si
  // accende — `LIVE_NONE` è uno spazio, e tutti i glifi sono larghi 1.
  //
  // `◐` solo quando le vive della task sono TUTTE turni headless: con
  // almeno una tab vince la tab, che è un posto dove tornare.
  const { glyph, color } = liveCell(live && live.tabs > 0 ? live : null, live !== null && live.tabs === 0);
  // Su un cappello la cella di stato descrive il cappello (non
  // eseguibile) e non le figlie, quindi resta vuota; la coda diventa il
  // rollup delle figlie invece del contatore conversazioni.
  // Una lista custom tiene la Prog accesa, perché lì è il suo dato di
  // chiusura, e la coda diventa il rollup dei membri (`rowTail`).
  const isEpic = data.epics.has(task.id);
  const tail = rowTail(task, data);
  const id = padId(task.id, idW);
  // Invariante ③: la descrizione è l'unico pezzo a lunghezza libera, e si taglia
  // QUI sul budget che resta dopo le colonne fisse. Lasciarlo fare a
  // `truncate-end` significa passare da `cli-truncate`, che restituisce una riga
  // più larga del pane (una colonna per emoji) e quindi scrive sopra il bordo.
  // Le parti fisse si misurano con `termWidth`: i due glifi Pri/Prog valgono 2
  // ciascuno.
  const head = `${CARET_OFF}${id}${glyph} ${sanitize(task.pri)}  ${displayProg(task.prog, isEpic)}  `;
  // La colonna della coda si riserva PRIMA di tagliare la descrizione, e
  // per la stessa larghezza su ogni riga: appesa dopo, entrerebbe nel budget solo
  // dove c'è qualcosa da scrivere, e la descrizione si taglierebbe a una colonna
  // diversa riga per riga.
  //
  // Pavimento `0` su tutte e tre le misure e non un minimo di cortesia: il
  // budget è un TETTO. Un pavimento sopra lo spazio reale fa uscire la riga dal
  // pane e le mangia il bordo. `reserve` si clampa su ciò che avanza, così
  // `head + spina + desc + coda` sta sempre dentro la sede.
  const avail = Math.max(0, width - termWidth(head));
  const reserve = Math.min(tailW, avail);
  // Spina di blocco DAVANTI alla descrizione, non prima dell'id: `id`
  // resta l'ancora di `padId`, e una task normale non riserva le 2 colonne (la
  // cella è assente, non vuota — vedi `blockCell`). Un glifo atomico: su un
  // pane troppo stretto per ospitarlo intero cade del tutto, non a metà — la
  // stessa disciplina di `reserve` applicata a una cella che non si può tagliare.
  const spinaFull = blockCell(blockMark?.get(task.id));
  const spina = termWidth(spinaFull) <= avail - reserve ? spinaFull : '';
  const descW = Math.max(0, avail - reserve - termWidth(spina));
  const desc = cut(task.desc, descW);
  // Le occorrenze si cercano sulla descrizione GIÀ TAGLIATA, non su
  // `task.desc`: `cut` collassa gli spazi e mette l'ellissi, quindi gli offset
  // del testo intero non indicizzerebbero la stringa a schermo. Un match che il
  // taglio spezza resta senza evidenza invece che evidenziato a metà sull'ellissi.
  const segs = mark ? sliceLine(desc, 0, scanText(desc, mark).occ, -1) : [];
  return (
    <Text
      inverse={sel && focused}
      bold={sel && !focused}
      dimColor={!sel && isDone(task.prog)}
      wrap="truncate-end"
    >
      {sel ? CARET : CARET_OFF}
      <Text bold={Boolean(live)} color={color}>
        {id}
        {glyph}
      </Text>
      {` ${sanitize(task.pri)}  ${displayProg(task.prog, isEpic)}  ${spina}`}
      {segs.length > 0
        ? segs.map((s, i) =>
            s.hit ? (
              <Text key={i} backgroundColor="yellow" color="black">
                {s.text}
              </Text>
            ) : (
              <Text key={i}>{s.text}</Text>
            ),
          )
        : desc}
      {' '.repeat(Math.max(0, descW - termWidth(desc)))}
      {pad(tail, reserve, 'right')}
    </Text>
  );
}
