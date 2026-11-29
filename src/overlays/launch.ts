// T168 — la PAGINA DELLE VOCI LAUNCH (`^L`) e il motore che le lancia:
// startup, scadenza, esito, guardia, notifica.
//
// Non è solo un overlay: lo stato che
// tiene — quale voce gira, com'è finita l'ultima — si legge in testata a
// schermata chiusa (🔄 / 🚨, P23), e la pagina è una delle sue superfici. Qui
// vivono anche startup e scadenza, perché è l'unico posto che conosce i record
// di esito: un lancio automatico e uno da tasto passano dalla stessa funzione,
// e un secondo motore in `hooks.ts` divergerebbe al primo attributo aggiunto.
//
// La pagina (P20): due righe per voce, tutte le voci del progetto, non solo
// quelle con esito. `⏎` lancia, `l` apre il log del giro che la riga mostra come
// esito (T258: dopo un tentativo senza esito, `tab` nel log passa al tentativo),
// `tab` scorre gli input della voce selezionata, spazio e `←→` alternano, `w`
// scrive gli attributi nel file di progetto (P21). La BOZZA vive in memoria fino a `w`, come nella pagina di
// spawn: il file è committato, e scriverci a ogni tasto sporcherebbe il working
// tree per una prova.
//
// T266 — fra le voci può esserci il giro della potatura, che il deck costruisce
// (`purge-round.ts`, `builtin: 'purge'`): passa da `launch` come le altre, con
// una guardia davanti (`guard`). Un giro che la guardia salta non scrive niente
// sul disco, e la pagina ne mostra il motivo accanto all'esito fino al giro dopo.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Key } from 'ink';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { assignDigits, launchEnabled, parseEvery, type LaunchEntry } from '../config.js';
import {
  isNoOutcome,
  lastTrueRecord,
  launchDue,
  launchIndicatorOf,
  launchNotifies,
  launchOutcomeLogPath,
  launchRunning,
  pickLaunchLog,
  readLaunchLog,
  runCaptured,
  settleLaunchRecord,
  type LaunchIndicator,
  type LaunchLogFile,
  type LaunchOrigin,
  type LaunchRecord,
} from '../launch-run.js';
import { notifyDone, runLaunch } from '../spawn.js';
import { isAvailable, offNote, refuse } from '../platform.js';
import { launchCommand, launchOffReason, launchOffText } from '../launch-platform.js';
import { launchListCapacity, launchLogCapacity, pageStep } from '../viewport.js';
import { cut, wrapWithOffsets } from '../width.js';
import { fmtTime } from '../glyphs.js';
import type { Mode } from '../model.js';
import { purgeRoundNotice, purgeRoundSummary } from '../purge-round.js';

/**
 * Il tick della scadenza. Trenta secondi e non il poll a 1,5 s del deck: ogni
 * giro costa uno `stat` per voce tracciata, e una scadenza si esprime in minuti.
 * È anche il ritardo massimo con cui si vede finire un giro lanciato da un
 * ALTRO deck; i giri di questo deck arrivano dall'evento `exit`.
 */
export const LAUNCH_TICK_MS = 30_000;

/** Gli input della voce, nell'ordine in cui `tab` li percorre. */
export type LaunchField = 'header' | 'capture' | 'startup' | 'every';
export const LAUNCH_FIELDS: readonly LaunchField[] = ['header', 'capture', 'startup', 'every'];

export type { LaunchIndicator };

/** Il log aperto da `l`: il testo, il file da cui viene e il record del giro
 *  com'era all'apertura (T258). */
export interface LaunchLogView {
  entry: LaunchEntry;
  record: LaunchRecord | null;
  file: LaunchLogFile;
  /** `tab` ha un secondo log da mostrare: il tentativo accanto al giro vero. */
  alternate: boolean;
  text: string;
}

export interface LaunchPageDeps {
  cwd: string;
  /** Nome del progetto, per le note e per il corpo delle notifiche. */
  name: string;
  /** Le voci VIVE del progetto (`useLaunchConfig`): cifre, startup e scadenza
   *  leggono queste, la pagina lavora su una copia. */
  entries: LaunchEntry[];
  save: (entries: readonly LaunchEntry[]) => void;
  rows: number;
  columns: number;
  hasNote: boolean;
  setMode: (m: Mode) => void;
  setNote: (s: string) => void;
  /** T266 — perché la voce adesso non parte, o `null`. Si consulta subito prima
   *  del lancio di una voce con esito o scadenza, da qualunque origine. */
  guard?: (entry: LaunchEntry) => string | null;
}

/** Un giro che la guardia ha saltato: quando e perché. */
export interface LaunchSkip {
  at: number;
  reason: string;
}

/** Una voce ha un record da guardare: ha esito, o una scadenza da misurare. */
function tracked(e: LaunchEntry): boolean {
  return Boolean(e.capture || e.intervalMs);
}

export function useLaunchPage(deps: LaunchPageDeps) {
  const { cwd, name, entries, save, rows, columns, hasNote, setMode, setNote } = deps;
  const available = isAvailable('launch');
  // La guardia legge lo stato del deck (le sessioni vive) e il tick la chiama da
  // una closure nata al montaggio: la ref le dà sempre la versione del render
  // più recente.
  const guard = useRef(deps.guard);
  guard.current = deps.guard;
  const [skips, setSkips] = useState<ReadonlyMap<string, LaunchSkip>>(() => new Map());

  const [records, setRecords] = useState<Map<string, LaunchRecord | null>>(() => new Map());
  const [draft, setDraft] = useState<LaunchEntry[] | null>(null);
  const [sel, setSel] = useState(0);
  const [top, setTop] = useState(0);
  const [field, setField] = useState<LaunchField | null>(null);
  const [dirty, setDirty] = useState(false);
  const [log, setLog] = useState<LaunchLogView | null>(null);
  const [logTop, setLogTop] = useState(0);

  // I figli di QUESTO deck, per l'evento `exit`; le corse degli altri deck si
  // vedono dal disco, al tick.
  const children = useRef(new Map<string, ChildProcess>());
  // L'exit dell'ultimo giro VERO prima di questo, per la notifica al cambio di
  // codice (`launchNotifies`): un giro senza esito in mezzo non lo sposta (T190).
  const prevExit = useRef(new Map<string, number | null>());
  // Lo startup corre una volta per vita del deck, non a ogni ricarica delle
  // voci: dopo `w` l'effect riparte, e un secondo startup rilancerebbe il pull.
  const startedOnce = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const digits = useMemo(() => assignDigits(entries), [entries]);
  const warnedDigits = useRef(false);
  useEffect(() => {
    if (warnedDigits.current || digits.warnings.length === 0) return;
    warnedDigits.current = true;
    setNote(`⚠ ${digits.warnings[0]}`);
  }, [digits, setNote]);

  /** Rilegge da disco i record delle voci tracciate, fondendo gli exit arrivati. */
  const refresh = useCallback((): Map<string, LaunchRecord | null> => {
    const next = new Map<string, LaunchRecord | null>();
    for (const e of entries) {
      if (tracked(e) && e.slug) next.set(e.slug, settleLaunchRecord(cwd, e.slug));
    }
    setRecords(next);
    return next;
  }, [cwd, entries]);

  function notify(entry: LaunchEntry, rec: LaunchRecord, origin: LaunchOrigin) {
    const exit = rec.exit ?? 1;
    const prev = prevExit.current.get(entry.slug ?? '') ?? null;
    if (!launchNotifies(prev, exit, origin)) return;
    // T266 — il giro della potatura nomina le task rimaste: un exit 3 o 4 è una
    // decisione da prendere, non un comando fallito.
    const body =
      entry.builtin === 'purge' && entry.slug
        ? purgeRoundNotice(exit, readLaunchLog(cwd, entry.slug))
        : exit === 0
          ? 'ok'
          : `fallito (exit ${exit})`;
    notifyDone(`loom-deck · ${entry.label}`, `${name}: ${body}`);
  }

  /**
   * Il lancio, da qualunque origine. Una voce senza esito né scadenza resta il
   * launcher di sempre (`runLaunch`); le altre passano dal record su disco, con
   * la guardia davanti (P4).
   */
  function launch(entry: LaunchEntry, origin: LaunchOrigin, keyLabel: string) {
    if (!launchEnabled(entry)) {
      if (origin === 'tasto') setNote(`${keyLabel} → «${entry.label}» è spenta`);
      return;
    }
    if (refuse('launch', keyLabel, setNote)) return;
    // T179 — la voce senza il comando di questa piattaforma: la cifra lo dice,
    // startup e scadenza la saltano in silenzio (la nota l'ha già data il
    // mount, una volta sola).
    const command = launchCommand(entry);
    if (command === null) {
      if (origin === 'tasto') setNote(`⚠ ${keyLabel} → ${launchOffText(entry)}`);
      return;
    }
    if (!tracked(entry) || !entry.slug) {
      const child = runLaunch(entry, cwd);
      if (!child) {
        setNote(offNote(keyLabel, 'launch'));
        return;
      }
      child.on('error', () => setNote(`⚠ ${entry.label}: '${command}' non lanciabile`));
      if (origin === 'tasto') setNote(`${keyLabel} → ${entry.label} su ${name}`);
      return;
    }
    const slug = entry.slug;
    const current = settleLaunchRecord(cwd, slug);
    if (launchRunning(current)) {
      if (origin === 'tasto') {
        setNote(`${keyLabel} → ${entry.label} in corso da ${fmtTime(current!.startedAt)}`);
      }
      return;
    }
    const blocked = guard.current?.(entry) ?? null;
    if (blocked) {
      setSkips((m) => new Map(m).set(slug, { at: Date.now(), reason: blocked }));
      if (origin === 'tasto') setNote(`${keyLabel} → ${entry.label} saltata: ${blocked}`);
      return;
    }
    const run = runCaptured(entry, cwd, origin);
    if (!run) {
      setNote(offNote(keyLabel, 'launch'));
      return;
    }
    setSkips((m) => {
      if (!m.has(slug)) return m;
      const next = new Map(m);
      next.delete(slug);
      return next;
    });
    prevExit.current.set(slug, lastTrueRecord(current, entry.noOutcome)?.exit ?? null);
    const { child, record } = run;
    children.current.set(slug, child);
    setRecords((m) => new Map(m).set(slug, record));
    child.on('error', () => {
      children.current.delete(slug);
      setNote(`⚠ ${entry.label}: bash non lanciabile`);
    });
    child.on('exit', () => {
      children.current.delete(slug);
      if (!alive.current) return;
      const settled = settleLaunchRecord(cwd, slug);
      setRecords((m) => new Map(m).set(slug, settled));
      if (!settled) return;
      // T190 — un giro senza esito non notifica mai, nemmeno a tasto: l'unica
      // traccia è la pagina `^L`, più questa nota quando l'ha chiesto l'utente.
      if (isNoOutcome(settled.exit, entry.noOutcome)) {
        if (origin === 'tasto') setNote(`${entry.label}: exit ${settled.exit}, nessun esito · ^L`);
        return;
      }
      if (entry.capture) notify(entry, settled, origin);
    });
    if (origin === 'tasto') {
      setNote(`${keyLabel} → ${entry.label} avviato${entry.capture ? ' · ^L per l\'esito' : ''}`);
    }
  }

  // Startup e scadenza. L'effect riparte quando le voci cambiano (dopo `w`):
  // lo startup è protetto da `startedOnce`, il tick ricomincia da zero — che è
  // innocuo, perché la scadenza si legge dal disco e non dal timer.
  useEffect(() => {
    if (!available) {
      if (!startedOnce.current && entries.some((e) => launchEnabled(e) && (e.startup || e.intervalMs))) {
        setNote(offNote('startup/every', 'launch', 'voci launch all\'avvio e a scadenza'));
      }
      startedOnce.current = true;
      return;
    }
    const first = !startedOnce.current;
    startedOnce.current = true;
    refresh();
    if (first) {
      // T179 — le voci che startup o scadenza lancerebbero, ma che qui non
      // hanno comando: una nota sola le nomina tutte, al mount (P4 preflight).
      const skipped = entries.filter((e) => launchEnabled(e) && (e.startup || e.intervalMs) && launchCommand(e) === null);
      if (skipped.length > 0) {
        setNote(`⚠ startup/every → ${skipped.map((e) => e.label).join(', ')} ${launchOffReason()}`);
      }
      for (const e of entries) if (launchEnabled(e) && e.startup) launch(e, 'startup', 'startup');
    }
    const tick = () => {
      const now = Date.now();
      const recs = refresh();
      for (const e of entries) {
        if (!launchEnabled(e) || !e.intervalMs || !e.slug) continue;
        // Un giro senza esito non sposta la scadenza (T190): si misura
        // dall'ultimo giro vero, e una voce già dovuta riparte al tick dopo.
        const truth = lastTrueRecord(recs.get(e.slug) ?? null, e.noOutcome);
        if (launchDue(truth, e.intervalMs, now)) launch(e, 'every', 'every');
      }
    };
    // Una scadenza già passata al mount scatta adesso, non fra un tick: è il
    // «primo momento utile» di P24.
    tick();
    const id = setInterval(tick, LAUNCH_TICK_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, available]);

  // ── La testata ────────────────────────────────────────────────────────────
  const indicator = useMemo<LaunchIndicator | null>(() => launchIndicatorOf(entries, records), [entries, records]);

  // T266 — accanto all'esito, ciò che il record non dice: il giro saltato dalla
  // guardia, e le task che la potatura ha lasciato, lette dal log del giro.
  const asides = useMemo<ReadonlyMap<string, string>>(() => {
    const out = new Map<string, string>();
    for (const e of entries) {
      if (!e.slug) continue;
      const parts: string[] = [];
      const rec = records.get(e.slug) ?? null;
      if (e.builtin === 'purge' && rec && rec.exit !== null && rec.exit !== 0) {
        const summary = purgeRoundSummary(readLaunchLog(cwd, e.slug));
        if (summary) parts.push(`restano ${summary}`);
      }
      const skip = skips.get(e.slug);
      if (skip) parts.push(`saltata ${fmtTime(skip.at)}: ${skip.reason}`);
      if (parts.length > 0) out.set(e.slug, parts.join(' · '));
    }
    return out;
  }, [cwd, entries, records, skips]);

  // ── La pagina ─────────────────────────────────────────────────────────────
  const open = draft !== null;
  const table = draft ?? entries;
  const capacity = launchListCapacity(rows, hasNote);
  const maxTop = Math.max(0, table.length - capacity);

  function openPage() {
    setDraft(entries.map((e) => ({ ...e })));
    setSel(0);
    setTop(0);
    setField(null);
    setDirty(false);
    setLog(null);
    refresh();
    setNote('');
    setMode('launch');
  }

  function close() {
    setMode('normal');
    setDraft(null);
    setLog(null);
    setField(null);
  }

  function move(delta: number) {
    if (table.length === 0) return;
    const next = Math.max(0, Math.min(table.length - 1, sel + delta));
    setSel(next);
    setTop(Math.max(0, Math.min(next, Math.max(Math.min(top, maxTop), next - capacity + 1))));
  }

  function update(patch: Partial<LaunchEntry>) {
    // T266 — la voce del giro non sta nel file: la regola `purgeDays`, e una
    // bozza cambiata qui non si potrebbe scrivere.
    const e = table[sel];
    if (e?.builtin) {
      setNote(`«${e.label}» è del deck: la regola purgeDays in .claude/loom-works.json`);
      return;
    }
    setDraft((d) => (d ? d.map((e, i) => (i === sel ? { ...e, ...patch } : e)) : d));
    setDirty(true);
  }

  function toggle(f: LaunchField) {
    const e = table[sel];
    if (!e) return;
    if (f === 'header') update({ header: e.header === false });
    else if (f === 'capture') update({ capture: !e.capture });
    else if (f === 'startup') update({ startup: !e.startup });
  }

  function typeEvery(ch: string) {
    const e = table[sel];
    if (!e) return;
    const next = (e.every ?? '') + ch;
    update({ every: next, intervalMs: parseEvery(next) });
  }

  function eraseEvery() {
    const e = table[sel];
    if (!e || !e.every) return;
    const next = e.every.slice(0, -1) || null;
    update({ every: next, intervalMs: next ? parseEvery(next) : null });
  }

  function write() {
    const bad = table.find((e) => e.every && e.intervalMs === null);
    if (bad) {
      setNote(`w → every «${bad.every}» di ${bad.label} non è una durata (30m, 6h, 1d)`);
      return;
    }
    try {
      save(table);
    } catch (e) {
      // Il file non è del deck: se non si parsa il saver rifiuta invece di
      // rigenerarlo. La bozza resta viva per ripremere `w` dopo la riparazione.
      setNote(`⚠ ${cut((e as Error).message, 70)}`);
      return;
    }
    setDirty(false);
    setDraft(null);
    setNote(`w → attributi di ${table.length} voc${table.length === 1 ? 'e' : 'i'} scritti nel file di progetto`);
  }

  /**
   * `l` apre il log del giro che la riga mostra come esito (`pickLaunchLog`).
   * Il record si congela insieme al testo: l'intestazione della schermata deve
   * nominare il giro di cui si legge il testo, anche se nel frattempo un tick
   * ne lancia un altro.
   */
  function openLog() {
    const e = table[sel];
    if (!e) return;
    if (!e.capture) {
      setNote(`l → «${e.label}» non ha esito: accendi capture`);
      return;
    }
    const record = e.slug ? records.get(e.slug) ?? null : null;
    const pick = e.slug
      ? pickLaunchLog(record, e.noOutcome, existsSync(launchOutcomeLogPath(cwd, e.slug)))
      : { file: 'last' as const, alternate: false };
    const text = e.slug ? readLaunchLog(cwd, e.slug, pick.file) : null;
    if (text === null) {
      setNote(`l → «${e.label}» non è mai partita: nessun log`);
      return;
    }
    setLog({ entry: e, record, file: pick.file, alternate: pick.alternate, text });
    setLogTop(0);
  }

  /** `tab` nella schermata del log: dal giro vero al tentativo e ritorno. */
  function switchLog() {
    if (!log || !log.alternate || !log.entry.slug) return;
    const file = log.file === 'outcome' ? 'last' : 'outcome';
    const text = readLaunchLog(cwd, log.entry.slug, file);
    if (text === null) return;
    setLog({ ...log, file, text });
    setLogTop(0);
  }

  // Cornici da scalare, come il reader: box esterno + box testo = 8 colonne.
  const logWidth = Math.max(20, (columns || 80) - 8);
  const logLines = useMemo(() => (log ? wrapWithOffsets(log.text, logWidth) : []), [log, logWidth]);
  const logCapacity = launchLogCapacity(rows);
  const logMaxTop = Math.max(0, logLines.length - logCapacity);

  function scroll(delta: number) {
    if (!log) return;
    setLogTop((t) => Math.max(0, Math.min(logMaxTop, t + delta)));
  }

  function onKey(input: string, key: Key) {
    if (!open) return;
    if (log) {
      if (key.escape) setLog(null);
      else if (key.tab) switchLog();
      else if (key.upArrow) scroll(-1);
      else if (key.downArrow) scroll(1);
      else if (key.pageUp) scroll(-pageStep(logCapacity));
      else if (key.pageDown) scroll(pageStep(logCapacity));
      else if (input === 'g') setLogTop(0);
      else if (input === 'G') setLogTop(logMaxTop);
      return;
    }
    if (key.escape) {
      if (field !== null) {
        setField(null);
        return;
      }
      if (dirty) setNote('modifiche non salvate perse · w salva prima di uscire');
      close();
      return;
    }
    if (key.return) {
      const e = table[sel];
      if (e) launch(e, 'tasto', '⏎');
      return;
    }
    if (key.tab) {
      // Ciclo null → header → capture → startup → every → null: l'ultimo tab
      // riporta sulla riga, così ↑↓ e ⏎ restano a un gesto di distanza.
      const at = field === null ? -1 : LAUNCH_FIELDS.indexOf(field);
      setField(at + 1 < LAUNCH_FIELDS.length ? LAUNCH_FIELDS[at + 1]! : null);
      return;
    }
    if (key.upArrow) move(-1);
    else if (key.downArrow) move(1);
    else if (key.pageUp) move(-pageStep(capacity));
    else if (key.pageDown) move(pageStep(capacity));
    else if (key.ctrl) {
      // `^U` svuota la durata, come ogni campo di testo del deck. Le altre combo
      // sono inerti: dentro un modo capturing gli acceleratori non valgono.
      if (input === 'u' && field === 'every') update({ every: null, intervalMs: null });
    } else if (field === 'every' && (key.backspace || key.delete)) eraseEvery();
    else if (field === 'every' && input && /^[0-9mhd]$/.test(input)) typeEvery(input);
    else if (field !== null && field !== 'every' && (input === ' ' || key.leftArrow || key.rightArrow)) toggle(field);
    else if (input === 'l') openLog();
    else if (input === 'w') write();
  }

  /** Il tasto-cifra della riga launch e il click sulla voce: lancia la voce che
   *  ha quella cifra (`assignDigits`), o dice perché non c'è. */
  function runDigit(digit: string) {
    const slot = digits.slots.find((s) => s.digit === digit);
    if (!slot) {
      setNote(`${digit} → nessuna voce launch (${digits.slots.length} in riga)`);
      return;
    }
    launch(slot.entry, 'tasto', digit);
  }

  return {
    open,
    table,
    records,
    asides,
    slots: digits.slots,
    sel,
    top,
    capacity,
    maxTop,
    field,
    dirty,
    log,
    logLines,
    logTop,
    logCapacity,
    logMaxTop,
    indicator,
    available,
    openPage,
    runDigit,
    onKey,
    scroll,
  };
}
