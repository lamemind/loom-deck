// Costruire la bozza e ordinarne l'esecuzione sono due cose diverse — la prima
// arriva come `draftFor`, la seconda parte come `onSubmit`, ed entrambe vivono in
// `task-ops.ts`. Quello che resta qui è lo stato del modale e i suoi tasti.
import { useState } from 'react';
import type { Key } from 'ink';
import type { Mode, PurgeDraft } from '../model.js';

export function usePurgeOverlay({
  setMode,
  setNote,
  draftFor,
  onSubmit,
}: {
  setMode: (m: Mode) => void;
  setNote: (s: string) => void;
  /** Compone la bozza, o `null` se non c'è nulla da confermare (lo dice la nota). */
  draftFor: () => PurgeDraft | null;
  onSubmit: (draft: PurgeDraft) => void;
}) {
  const [draft, setDraft] = useState<PurgeDraft | null>(null);

  function open() {
    const next = draftFor();
    if (!next) return;
    setDraft(next);
    setNote('');
    setMode('purge');
  }

  function onKey(_input: string, key: Key) {
    if (key.escape) {
      setMode('normal');
      setDraft(null);
      setNote('CANC → eliminazione annullata');
    } else if (key.return) {
      const current = draft;
      setMode('normal');
      setDraft(null);
      if (current) onSubmit(current);
    }
  }

  return { draft, open, onKey };
}
