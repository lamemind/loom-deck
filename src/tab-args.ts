// Gli ARGOMENTI di `deck-run`: lettura dell'argv e validazione.
//
// `deck-run` è il primitive di spawn del deck, UI-agnostico: lo lanciano il deck
// TUI, compass (la ripresa di una pinnata) e chi lo invoca a mano. La
// composizione è TypeScript per Linux e Windows, e `scripts/deck-run` resta allo
// stesso path come shim di una riga: compass lo risolve come
// `<cli>/../scripts/deck-run` e ne controlla l'eseguibilità, e
// `test/deck-run.test.ts` lo lancia a scatola chiusa.
//
// Quattro assi ORTOGONALI, da non confondere fra loro:
//   binding task   <TaskID> ..... --no-task
//   continuità     nuova ........ --resume [--fork]
//   prompt         --prompt-kind none|recap|… | --prompt <testo>
//   modello        --model <id o alias> · --effort <livello>
// Fuori dai quattro, e volutamente non un asse: --new-window, che cambia SOLO
// dove nasce la tab (finestra nuova invece della finestra attiva), e --orchestrator,
// che dice alla conversazione quale orchestrator l'ha aperta.
//
// Modulo PURO: argv in ingresso, richiesta o errore d'uso in uscita. Le regole e
// i messaggi sono fissati parola per parola: il gate di parità
// su Linux (`test/deck-run.test.ts`) li asserisce sullo stderr.
import { EFFORT_LEVELS } from './activity-models.js';
import type { PromptKind } from './spawn-catalog.js';
import { ORCHESTRATOR_RE } from './tasks.js';

/** I kind accettati da `--prompt-kind`. Enum e non stringa libera: un kind è un
 *  simbolo interno del deck, e uno fuori elenco è un errore del chiamante. */
export const PROMPT_KINDS: readonly PromptKind[] = [
  'none',
  'recap',
  'recap-task',
  'recap-epic',
  'preflight',
  'run',
  'checkpoint',
  'orchestrator',
];

/** La richiesta di spawn, già validata. Le stringhe vuote valgono «flag non
 *  passato»: `--resume ''` non è una ripresa. */
export interface TabRequest {
  /** TaskID, vuoto con `--no-task`. */
  task: string;
  noTask: boolean;
  sessionId: string;
  resumeId: string;
  fork: boolean;
  newWindow: boolean;
  titleNote: string;
  /** Vuoto = flag non passato: con `--no-task` il kind implicito è legittimo
   *  (nessun prompt), quello chiesto è un errore d'uso. */
  promptKind: string;
  /** Il prompt letterale. Vuoto NON basta a dire «non passato»:
   *  `--prompt ''` è una richiesta legittima (nessun prompt, deciso da chi ha
   *  svuotato il campo), quindi la presenza del flag sta in `promptGiven`. */
  promptText: string;
  promptGiven: boolean;
  /** Vuoto = flag non passato: la cascata (env, conversazione ripresa, attività)
   *  si risolve nella composizione. Vale anche per `effort`. */
  model: string;
  effort: string;
  /** L'id del perimetro orchestrabile dell'orchestrator che apre la conversazione (`T<numero>`), vuoto
   *  se nessun orchestrator l'ha chiesta. Diventa `LOOM_ORCHESTRATOR` nella sessione
   *  (`memberOrchestrator`). */
  orchestrator: string;
}

/**
 * L'orchestrator che la conversazione riceve come `LOOM_ORCHESTRATOR`: quello
 * dichiarato, tranne quando la conversazione aperta È un orchestrator (kind `orchestrator`).
 *
 * Il successore di un orchestrator (passaggio di consegne) è un orchestrator, non un
 * membro: con `LOOM_ORCHESTRATOR` si vedrebbe negare `AskUserQuestion` e leggerebbe una
 * riga dell'organigramma falsa. La dichiarazione si scarta e non si rifiuta,
 * perché l'orchestrator si dichiara a ogni spawn per regola generale e un rifiuto
 * farebbe fallire il passaggio ogni volta.
 *
 * Una regola sola per due chiamanti che conoscono il kind in due momenti: la
 * composizione (`composeTab`), per chi chiede `--prompt-kind orchestrator` a mano, e il
 * piano di una richiesta (`planSpawnRequest`), perché dal deck il prompt viaggia
 * come testo letterale e la composizione non vede più il kind.
 */
export function memberOrchestrator(kind: string, orchestrator: string): string {
  return kind === 'orchestrator' ? '' : orchestrator;
}

/** Un errore d'uso: le righe da scrivere su stderr, e l'uscita è sempre 2. */
export interface UsageError {
  lines: string[];
}

/** La richiesta dell'uso (`-h`, `--help`): l'uso su stdout e uscita 0,
 *  come negli altri comandi del deck. Non è un errore, quindi non è una
 *  `UsageError`: la differenza è lo stream e il codice d'uscita. */
export interface HelpRequest {
  help: true;
}

export const USAGE = `uso: deck-run <TaskID> [--model <modello>] [--effort <livello>] [--prompt-kind <kind>] [--session-id <uuid>]
                                                   (es. deck-run T18)
     | deck-run --no-task                          (sessione nuda, senza task)
     | deck-run <TaskID> --resume <uuid>           (riprende sessione scoped)
     | deck-run --no-task --resume <uuid>          (riprende sessione spot)
     | deck-run <TaskID> --resume <uuid> --fork [--session-id <nuovo-uuid>]
                                                   (forka: ramo con id NUOVO)
     | deck-run -h | --help                        (stampa quest'uso)

  --prompt-kind  prompt iniziale della sessione bound (default: recap)
       none          nessun prompt — sessione aperta sulla task, a mani nude
       recap         /loom-works:recap-status-task <TaskID>  (Size ignoto)
       recap-task    /loom-works:recap-status-task <TaskID>  (task non cappello)
       recap-epic    /loom-works:recap-status-epic <TaskID>  (Size: Epic)
       preflight     /loom-works:preflight-task <TaskID>
       run           /loom-works:run-task <TaskID>
       checkpoint    /loom-works:checkpoint-task <TaskID>
       orchestrator  /loom-works:orchestrate-perimeter <TaskID> (Size: Epic o Custom)

  --prompt       prompt LETTERALE, per chi lo ha già composto (o fatto
                 modificare). Esclusivo con --prompt-kind; vuoto = nessun
                 prompt. Ammesso anche con --no-task: un testo già scritto non
                 ha una task da nominare, a differenza dei kind del catalogo

  --model        modello della sessione: un id completo, per esempio
                 claude-opus-5-6, o un alias
  --effort       ${EFFORT_LEVELS.join('|')}
                 (default dei due: i valori della conversazione ripresa, o quelli
                 dell'attività) valore non valido → default, con avviso su stderr

  --title-note   nota della conversazione, appesa al titolo tab
                 (ridotta a lettere/cifre/spazi/-/_, cap 60 char)

  --new-window   apre una FINESTRA nuova invece di una tab nella finestra
                 attiva. Per chi chiama da fuori dalla finestra del progetto

  --orchestrator id del perimetro orchestrabile dell'orchestrator che apre la conversazione (T<numero>,
                 <id>·T<numero> per un perimetro di un altro repo):
                 esportato come LOOM_ORCHESTRATOR. Ignorato con --prompt-kind orchestrator,
                 perché la conversazione è a sua volta un orchestrator`;

const VALUED: Readonly<Record<string, keyof TabRequest>> = {
  '--model': 'model',
  '--effort': 'effort',
  '--title-note': 'titleNote',
  '--prompt-kind': 'promptKind',
  '--prompt': 'promptText',
  '--session-id': 'sessionId',
  '--resume': 'resumeId',
  '--orchestrator': 'orchestrator',
};

function usageError(...lines: string[]): UsageError {
  return { lines: [...lines, USAGE] };
}

/**
 * L'argv di `deck-run` come richiesta validata, l'errore d'uso, o la richiesta
 * dell'uso.
 *
 * Le due forme di un flag con valore (`--model x` e `--model=x`) valgono uguale;
 * un argomento che non è un flag noto è il TaskID se il TaskID non c'è ancora,
 * altrimenti un errore.
 *
 * `-h` e `--help` chiedono l'uso in qualunque posizione, e un argomento
 * che comincia con `-` e non è un flag noto è un'opzione ignota, mai il TaskID:
 * altrimenti `deck-run --help` aprirebbe una conversazione vera sulla «task»
 * `--help`. Il valore di un flag resta un valore anche quando comincia con `-`
 * (`--prompt --help` è il prompt «--help»), perché lo consuma il flag prima che
 * il ciclo lo guardi come argomento.
 *
 * L'ordine delle validazioni conta: è l'ordine in cui un
 * chiamante riceve i messaggi quando più regole sono violate insieme.
 */
export function parseTabArgs(argv: readonly string[]): TabRequest | UsageError | HelpRequest {
  const req: TabRequest = {
    task: '',
    noTask: false,
    sessionId: '',
    resumeId: '',
    fork: false,
    newWindow: false,
    titleNote: '',
    promptKind: '',
    promptText: '',
    promptGiven: false,
    model: '',
    effort: '',
    orchestrator: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const field = VALUED[name];
    if (field) {
      let value: string;
      if (eq > 0) value = arg.slice(eq + 1);
      else if (i + 1 < argv.length) value = argv[++i]!;
      else return usageError(`${name} richiede un valore`);
      (req[field] as string) = value;
      if (field === 'promptText') req.promptGiven = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--fork') req.fork = true;
    else if (arg === '--no-task') req.noTask = true;
    else if (arg === '--new-window') req.newWindow = true;
    else if (arg.startsWith('-')) return usageError(`opzione ignota: '${arg}'`);
    else if (!req.task) req.task = arg;
    else return { lines: [`argomento inatteso: '${arg}'`] };
  }

  if (req.noTask && req.task) {
    return usageError('--no-task e <TaskID> sono mutuamente esclusivi');
  }
  if (!req.noTask && !req.task) return usageError();
  if (req.fork && !req.resumeId) {
    return usageError(
      '--fork richiede --resume <uuid>: si forka una conversazione esistente, non il nulla',
    );
  }
  // Una ripresa nuda riscrive il transcript dell'id ripreso, quindi un id
  // pinnato non ha senso; il fork apre un transcript NUOVO, che si può pinnare.
  if (req.resumeId && req.sessionId && !req.fork) {
    return usageError(
      '--resume e --session-id sono mutuamente esclusivi (la sessione ripresa ha già il suo id)',
      'usa --fork se vuoi un ramo con id nuovo',
    );
  }
  // Un kind fuori catalogo è un errore del CHIAMANTE (simbolo interno, non
  // configurazione utente): uscita, non fallback silenzioso come il modello.
  if (req.promptKind && !(PROMPT_KINDS as readonly string[]).includes(req.promptKind)) {
    return usageError(
      `--prompt-kind ignoto: '${req.promptKind}' (usa ${PROMPT_KINDS.join('|')})`,
    );
  }
  // Ogni prompt del catalogo nomina il TaskID: senza task produrrebbe un
  // comando monco (`/loom-works:run-task ` con l'id vuoto). Il testo letterale
  // invece è ammesso con `--no-task`: non ha una task da nominare.
  if (req.noTask && req.promptKind) {
    return usageError(
      '--prompt-kind richiede una task: una sessione --no-task non ha prompt iniziale',
    );
  }
  // L'orchestrator è un id di task, `<id>·T<n>` nel repo di un membro di un
  // altro repo: il valore entra nella riga in-tab e nell'env di ogni processo
  // della sessione, e un testo libero lì sarebbe una riga dell'organigramma che
  // nomina qualunque cosa.
  if (req.orchestrator && !ORCHESTRATOR_RE.test(req.orchestrator)) {
    return usageError(`--orchestrator: perimetro orchestrabile non valido: '${req.orchestrator}' (forma T<numero> o <id>·T<numero>)`);
  }
  // Un orchestrator apre conversazioni sui membri del suo perimetro orchestrabile, cioè su task:
  // una sessione nuda dichiarata dall'orchestrator non ha un membro da portare avanti.
  if (req.orchestrator && req.noTask) {
    return usageError('--orchestrator richiede una task: l’orchestrator apre conversazioni sui membri del perimetro orchestrabile');
  }
  // Due modi di dire la stessa cosa: accettarli insieme obbligherebbe a
  // stabilire quale vince.
  if (req.promptGiven && req.promptKind) {
    return usageError(
      '--prompt e --prompt-kind sono mutuamente esclusivi (il testo o il simbolo, non entrambi)',
    );
  }
  return req;
}

export function isUsageError(r: TabRequest | UsageError | HelpRequest): r is UsageError {
  return 'lines' in r;
}

export function isHelpRequest(r: TabRequest | UsageError | HelpRequest): r is HelpRequest {
  return 'help' in r;
}
