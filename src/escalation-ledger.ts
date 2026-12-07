// Il LIMITE GIORNALIERO delle session di escalation: ferma un ciclo in cui ogni
// correzione genera segnalazioni nuove, e con esse session nuove.
//
// Il conto è uno solo per la macchina, perché antenati di progetti diversi
// spendono dallo stesso conto: sta quindi fuori dai progetti, e fuori da
// `~/.claude/loom-works/`, che può essere un symlink verso un repo git. Un file
// per giorno, una riga per richiesta accolta.
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DAILY_LIMIT = 10;

/** Quanti file dei giorni passati restano su disco. */
const DAYS_KEPT = 7;

/** La cartella del conto. `LOOM_ESCALATION_LEDGER` la sposta, per i test. */
export function ledgerDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.LOOM_ESCALATION_LEDGER || join(homedir(), '.local', 'state', 'loom-works', 'escalations');
}

/** Il giorno locale: il limite riparte a mezzanotte di chi lavora, non a quella UTC. */
export function localDay(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * Prende un posto di oggi per la richiesta; il motivo, se non ce ne sono più.
 *
 * Prima la riga in coda al file, poi la sua posizione: due richieste insieme
 * scrivono due righe, e ognuna sa dal proprio numero se è dentro il limite.
 * Un conto che non si scrive è un rifiuto: senza, il limite non ci sarebbe.
 */
export function reserveSlot(dir: string, requestId: string, now: Date): string | null {
  const day = localDay(now);
  const file = join(dir, `${day}.log`);
  let position: number;
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(file, `${requestId}\n`);
    position = readFileSync(file, 'utf8').split('\n').indexOf(requestId);
  } catch (e) {
    return `il conto delle session di oggi non si scrive (${(e as NodeJS.ErrnoException).code ?? String(e)}): ${file}`;
  }
  prune(dir, day);
  return position < DAILY_LIMIT ? null : `limite di ${DAILY_LIMIT} session al giorno raggiunto`;
}

function prune(dir: string, today: string): void {
  const days = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.log$/.test(f) && f !== `${today}.log`).sort();
  for (const f of days.slice(0, -DAYS_KEPT)) rmSync(join(dir, f), { force: true });
}
