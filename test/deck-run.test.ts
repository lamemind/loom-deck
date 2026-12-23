import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { procStartOf } from '../src/live-sessions.js';
import { saneNote } from '../src/sane-note.js';
import { TWIN_MARKS } from '../src/twin-title.js';
import { SPAWN_ACTIONS } from '../src/spawn-catalog.js';
import { unixOnly } from './platform-gates.js';

// L'intero file è Linux-only: `deck-run` è bash, lo shim `ptyxis` è uno
// script con exec bit, il `PATH` si compone col `:`. Su Windows il comando
// finiva appeso invece di fallire.
const SKIP = unixOnly('deck-run è bash, con uno shim ptyxis eseguibile e un PATH a due punti');
const test = (name: string, fn: () => void | Promise<void>) => nodeTest(name, { skip: SKIP }, fn);

// Gate sul COMANDO IN-TAB che deck-run compone: è la superficie dove il
// prompt viene scelto e quotato, e qui la si misura sull'eseguibile vero, a
// scatola chiusa.
//
// Tecnica: uno shim `ptyxis` in testa al PATH che stampa i propri argv invece di
// aprire una tab. deck-run lancia `ptyxis … -- bash -lc <comando in-tab>`,
// quindi l'ULTIMO argomento stampato è esattamente il comando che girerebbe
// dentro la tab. Nessun --dry-run da aggiungere allo script: il test osserva il
// codice vero, non un ramo scritto per lui.
//
// LOOM_DECK_WORKDIR punta a una dir temporanea SENZA .claude/loom-works.json →
// label e permissionMode cadono sui fallback (`cc <task>`, `manual`), così le
// asserzioni non dipendono dal progetto in cui gira la suite.

const DECK_RUN = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'deck-run');
const SID = '11111111-2222-3333-4444-555555555555';

const shimDir = mkdtempSync(join(tmpdir(), 'loom-deck-shim-'));
writeFileSync(join(shimDir, 'ptyxis'), "#!/usr/bin/env bash\nprintf '%s\\n' \"$@\"\n");
chmodSync(join(shimDir, 'ptyxis'), 0o755);

const workdir = mkdtempSync(join(tmpdir(), 'loom-deck-wd-'));
mkdirSync(workdir, { recursive: true });

// Il registro delle conversazioni vive di default è una cartella VUOTA:
// senza, deck-run leggerebbe `~/.claude/sessions` di chi lancia la suite, e una
// conversazione viva che ha chiesto `cc T56` cambierebbe il titolo atteso.
const emptyRegistry = mkdtempSync(join(tmpdir(), 'loom-deck-reg-'));

type Run = { ok: boolean; status: number | null; out: string; err: string };

// spawnSync e non execFileSync: quest'ultimo espone lo stderr solo lanciando,
// cioè solo sui fallimenti — ma deck-run avvisa su stderr anche quando riesce
// (valore scartato con fallback), e quella riga è essa stessa sotto gate.
// `undefined` come valore TOGLIE la chiave dall'env del figlio (Node omette le
// chiavi undefined), che è diverso dal passarla vuota: alcune variabili di
// locale cambiano comportamento a seconda che siano assenti o presenti-e-vuote,
// e un test che vuole l'assenza non può esprimerla con la stringa vuota.
function deckRun(args: string[], env: Record<string, string | undefined> = {}): Run {
  const r = spawnSync('bash', [DECK_RUN, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${shimDir}:${process.env.PATH ?? ''}`,
      LOOM_DECK_WORKDIR: workdir,
      LOOM_DECK_PERMISSION_MODE: 'manual',
      LOOM_DECK_ENTER_PROMPT: '',
      // Settata a VUOTO = "nessuna chiave di stato": senza questo ogni test sul
      // workdir col file config porterebbe `PTYXIS_PROFILE=<id>` in testa al
      // comando, e le asserzioni ancorate all'inizio (`^LOOM_TASK=…`) dovrebbero
      // saperlo. I test che vogliono il prefisso lo chiedono via `env`, o
      // tolgono la chiave (`undefined`) per osservare il default dal file.
      LOOM_DECK_STATE_PROFILE: '',
      // Vuota per la stessa ragione del profilo di stato: senza, il comando
      // atteso dipenderebbe dall'ambiente di chi lancia la suite.
      LOOM_DECK_MODEL: '',
      LOOM_DECK_LIVE_SESSIONS_ROOT: emptyRegistry,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { ok: r.status === 0, status: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

function inTabCmd(args: string[], env: Record<string, string | undefined> = {}): string {
  const r = deckRun(args, env);
  assert.ok(r.ok, `deck-run ${args.join(' ')} è fallito: ${r.err}`);
  const lines = r.out.trimEnd().split('\n');
  return lines[lines.length - 1] ?? '';
}

const PROMPTS: Array<[string, string | null]> = [
  ['none', null],
  ['recap', '/loom-works:recap-status-task T56'],
  ['recap-task', '/loom-works:recap-status-task T56'],
  ['recap-epic', '/loom-works:recap-status-epic T56'],
  ['preflight', '/loom-works:preflight-task T56'],
  ['run', '/loom-works:run-task T56'],
  ['checkpoint', '/loom-works:checkpoint-task T56'],
  ['orchestrator', '/loom-works:orchestrate-perimeter T56'],
];

for (const [kind, prompt] of PROMPTS) {
  test(`--prompt-kind ${kind}: sessione bound, prompt ${prompt ?? 'assente'}`, () => {
    const cmd = inTabCmd(['T56', '--session-id', SID, '--prompt-kind', kind]);
    // Task-bound su TUTTI i kind: è ciò che distingue questi spawn da
    // `--no-task`, che spegne il prompt ma perde anche la task.
    assert.match(cmd, /^LOOM_TASK=T56 claude /);
    assert.ok(cmd.includes(`--session-id ${SID}`));
    if (prompt === null) {
      // `none` non è stringa vuota: l'argomento posizionale sparisce del tutto,
      // altrimenti CC riceverebbe un prompt vuoto. Il prompt è sempre l'ULTIMO
      // elemento ed è single-quoted → assenza = la riga non finisce per apice
      // (gli apici di `--name '…'` stanno in mezzo, non in coda).
      assert.ok(!cmd.trimEnd().endsWith("'"), `atteso nessun prompt, trovato: ${cmd}`);
    } else {
      // Il prompt è single-quoted: è così che `/loom-works:…` arriva intero,
      // senza che lo shell tocchi slash e due punti.
      assert.ok(cmd.endsWith(`'${prompt}'`), `atteso prompt '${prompt}', trovato: ${cmd}`);
    }
  });
}

test('ogni kind interpola l’id senza dispacciare', () => {
  assert.ok(
    inTabCmd(['T02', '--prompt-kind', 'recap']).endsWith("'/loom-works:recap-status-task T02'"),
  );
  assert.ok(inTabCmd(['T02', '--prompt-kind', 'run']).endsWith("'/loom-works:run-task T02'"));
  assert.ok(
    inTabCmd(['T02', '--prompt-kind', 'preflight']).endsWith("'/loom-works:preflight-task T02'"),
  );
  assert.ok(
    inTabCmd(['T02', '--prompt-kind', 'checkpoint']).endsWith("'/loom-works:checkpoint-task T02'"),
  );
});

// Il flag assente vale `recap`, e ci vale ancora dopo che il TESTO del kind è
// cambiato: l'invariante è il default, non la stringa. Asserirli entrambi separa
// una regressione del default da un edit del catalogo.
test('senza flag il prompt è quello del kind recap', () => {
  const nudo = inTabCmd(['T56', '--session-id', SID]);
  const esplicito = inTabCmd(['T56', '--session-id', SID, '--prompt-kind', 'recap']);
  assert.equal(nudo, esplicito);
  assert.ok(nudo.endsWith("'/loom-works:recap-status-task T56'"));
});

test('LOOM_DECK_ENTER_PROMPT vince sul kind, ma non su none', () => {
  const env = { LOOM_DECK_ENTER_PROMPT: 'x {TASK} y' };
  assert.ok(inTabCmd(['T56'], env).endsWith("'x T56 y'"));
  assert.ok(inTabCmd(['T56', '--prompt-kind', 'run'], env).endsWith("'x T56 y'"));
  // Chi chiede esplicitamente nessun prompt non vuole quello d'ambiente.
  assert.ok(!inTabCmd(['T56', '--prompt-kind', 'none'], env).includes("'x T56 y'"));
});

test('--prompt passa il testo verbatim, senza toccare il catalogo', () => {
  const cmd = inTabCmd(['T56', '--session-id', SID, '--prompt', 'fai la cosa']);
  assert.ok(cmd.endsWith("'fai la cosa'"), `prompt letterale non arrivato: ${cmd}`);
  assert.match(cmd, /^LOOM_TASK=T56 claude /);
});

// SICUREZZA — il prompt è l'unico ingresso di testo LIBERO che finisce in una
// riga che una shell parsa (`bash -lc "…"`). Un apice singolo non
// quotato chiuderebbe la stringa e consegnerebbe alla shell tutto ciò che segue
// come comando: `'; rm -rf ~; echo '` diventerebbe eseguibile. La forma canonica
// (`'\''`) lo rende un carattere letterale come gli altri.
test('--prompt: un apice singolo non evade dalla stringa', () => {
  const cmd = inTabCmd(['T56', '--prompt', "non e' finita; echo PWNED"]);
  assert.ok(cmd.endsWith(`'non e'\\'' finita; echo PWNED'`), `quoting rotto: ${cmd}`);
  // Prova sul campo: dato lo stesso comando a una shell vera, il prompt deve
  // arrivare come UN argomento. Se l'apice evadesse, `echo PWNED` girerebbe come
  // comando a sé e l'output sarebbe di DUE righe — da cui l'asserzione sul
  // numero di righe e non sulla presenza della parola, che compare comunque
  // dentro il prompt legittimo.
  const probe = spawnSync('bash', ['-c', `claude() { printf '%s\\n' "\${@: -1}"; }; ${cmd}`], {
    encoding: 'utf8',
  });
  assert.deepEqual(probe.stdout.trimEnd().split('\n'), ["non e' finita; echo PWNED"]);
});

test('--prompt vuoto = nessun prompt, non un posizionale vuoto', () => {
  // `--prompt ''` è una richiesta legittima (campo svuotato a mano), distinta
  // dal flag assente — che cadrebbe sul default `recap`.
  const cmd = inTabCmd(['T56', '--prompt', '']);
  assert.ok(!cmd.trimEnd().endsWith("'"), `atteso nessun prompt, trovato: ${cmd}`);
});

test('--prompt e --prompt-kind sono mutuamente esclusivi', () => {
  const r = deckRun(['T56', '--prompt', 'x', '--prompt-kind', 'run']);
  assert.equal(r.ok, false);
  assert.match(r.err, /mutuamente esclusivi/);
});

// L'asimmetria col kind è il punto: i sette
// template del catalogo interpolano tutti `{TASK}`, un testo già composto no.
// Un lavoro che non appartiene a nessuna task non deve ereditarne una.
test('--prompt con --no-task: ammesso, e il prompt arriva alla sessione', () => {
  const cmd = inTabCmd(['--no-task', '--prompt', 'riordina runtime/reference']);
  assert.ok(
    cmd.endsWith("'riordina runtime/reference'"),
    `il prompt non è arrivato nella sessione nuda: ${cmd}`,
  );
  assert.ok(!cmd.includes('LOOM_TASK='), `sessione nuda con un binding task: ${cmd}`);
});

test('--no-task senza --prompt: sessione nuda e MUTA, nessun default di catalogo', () => {
  // Regressione: aprendo il prompt letterale anche al ramo nudo, il
  // default `recap` è arrivato fino alla tab come `/loom-works:recap-status-task `
  // con l'id vuoto.
  // È lo spawn della sessione vuota del deck (`c`), che deve entrare a mani nude.
  const cmd = inTabCmd(['--no-task']);
  assert.ok(!cmd.includes('loom-works:'), `sessione vuota con un prompt: ${cmd}`);
  // Nessun prompt = niente argomento posizionale: il prompt è sempre l'ultimo
  // elemento ed è single-quoted, quindi la riga non finisce per apice.
  assert.ok(!cmd.trimEnd().endsWith("'"), `atteso nessun prompt, trovato: ${cmd}`);
});

test('LOOM_DECK_ENTER_PROMPT resta inerte su --no-task: non ha task da nominare', () => {
  const cmd = inTabCmd(['--no-task'], { LOOM_DECK_ENTER_PROMPT: 'recap di {TASK}' });
  assert.ok(!cmd.includes('recap di'), `override d'ambiente entrato in una sessione nuda: ${cmd}`);
});

test('--prompt-kind con --no-task resta rifiutato: il catalogo nomina un TaskID', () => {
  // L'asimmetria col ramo sopra non è una dimenticanza: un kind senza task
  // produrrebbe `/loom-works:run-task ` con l'id vuoto, cioè una tab che parte
  // su un comando monco.
  const r = deckRun(['--no-task', '--prompt-kind', 'run']);
  assert.equal(r.ok, false);
  assert.match(r.err, /--prompt-kind richiede una task/);
});

test('LOOM_DECK_ENTER_PROMPT non scavalca un --prompt esplicito', () => {
  // L'override d'ambiente esiste per la retro-compat sul KIND; scavalcare un
  // testo già composto a mano butterebbe via proprio la modifica che il flag
  // esiste per portare.
  const cmd = inTabCmd(['T56', '--prompt', 'mio testo'], { LOOM_DECK_ENTER_PROMPT: 'x {TASK} y' });
  assert.ok(cmd.endsWith("'mio testo'"), `l'env ha scavalcato --prompt: ${cmd}`);
});

// Il catalogo è un file DATI letto a runtime: se sparisce, deck-run lo dice e
// apre una sessione senza prompt invece di inventarne uno.
test('catalogo assente: avviso su stderr e nessun prompt', () => {
  const r = deckRun(['T56', '--prompt-kind', 'run'], {
    LOOM_DECK_PROMPT_CATALOG: '/non/esiste/affatto',
  });
  assert.equal(r.ok, true);
  assert.match(r.err, /catalogo prompt non leggibile/);
  const cmd = r.out.trimEnd().split('\n').pop() ?? '';
  assert.ok(!cmd.trimEnd().endsWith("'"), `prompt inventato senza catalogo: ${cmd}`);
});

// `deck-run --help` prendeva `--help` come TaskID e apriva una
// conversazione vera. Lo shim `ptyxis` stampa i propri argv su stdout: uno
// stdout che è solo l'uso dice che nessuna tab è partita.
for (const flag of ['--help', '-h']) {
  test(`${flag}: l'uso su stdout, uscita 0, nessuna tab`, () => {
    const r = deckRun([flag]);
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /^uso: deck-run <TaskID>/);
    assert.ok(!r.out.includes('LOOM_DECK_INTAB'), `annuncio di una tab: ${r.out}`);
    assert.ok(!r.out.includes('--tab'), `ptyxis lanciato: ${r.out}`);
    assert.equal(r.err, '');
  });
}

test('un TaskID che comincia con «-»: uscita 2 con l’uso, nessuna tab', () => {
  const r = deckRun(['-T56']);
  assert.equal(r.status, 2);
  assert.equal(r.out, '', `stdout di una tab: ${r.out}`);
  assert.match(r.err, /^opzione ignota: '-T56'\nuso: deck-run/);
});

test('--prompt-kind ignoto: errore d’uso, non fallback silenzioso', () => {
  const r = deckRun(['T56', '--prompt-kind', 'bogus']);
  assert.equal(r.ok, false);
  assert.match(r.err, /--prompt-kind ignoto: 'bogus'/);
});

test('--prompt-kind con --no-task: richiesta contraddittoria, rifiutata', () => {
  const r = deckRun(['--no-task', '--prompt-kind', 'run']);
  assert.equal(r.ok, false);
  assert.match(r.err, /--prompt-kind richiede una task/);
});

test('--resume: nessun prompt, qualunque sia il kind', () => {
  const cmd = inTabCmd(['T56', '--resume', SID, '--prompt-kind', 'run']);
  assert.ok(cmd.includes(`--resume ${SID}`));
  // Riprendere una conversazione significa continuarla, non iniettarle un
  // messaggio nuovo: il kind non riapre quella porta.
  assert.ok(!cmd.includes("'/loom-works:run-task"), `prompt inatteso sul resume: ${cmd}`);
});

// Derivazione della label dal file config. Il resto della suite gira su un
// workdir SENZA `.claude/loom-works.json` (fallback `cc <task>`): questo è
// l'unico punto che osserva la formula vera, cioè la chiave con cui compass
// riconosce la finestra.
const labeledWd = mkdtempSync(join(tmpdir(), 'loom-deck-wd-cfg-'));
mkdirSync(join(labeledWd, '.claude'), { recursive: true });
writeFileSync(
  join(labeledWd, '.claude', 'loom-works.json'),
  JSON.stringify({ id: 'demo', emoji: '🧵', owner: 'LOCAL', name: 'demo', surfaces: { claude: true } }),
);

test('titolo tab: `<emoji> <name>` + suffisso task, owner escluso', () => {
  const cmd = inTabCmd(['T58'], { LOOM_DECK_WORKDIR: labeledWd });
  assert.ok(cmd.includes("--name '🧵 demo · T58'"), `titolo inatteso: ${cmd}`);
  assert.ok(!cmd.includes('LOCAL'), `owner presente nel titolo: ${cmd}`);
});

test('titolo tab senza task: solo la label, nessun suffisso', () => {
  const cmd = inTabCmd(['--no-task'], { LOOM_DECK_WORKDIR: labeledWd });
  assert.ok(cmd.includes("--name '🧵 demo'"), `titolo inatteso: ${cmd}`);
});

test('una sessione nuda può avere titolo e sessionId insieme al prompt', () => {
  // Nessuna guardia di `deck-run` rifiuta `--title-note` né `--session-id` per
  // l'assenza di una task: il binding manca, il NOME no.
  const cmd = inTabCmd(
    [
      '--no-task',
      '--title-note',
      '📏 runtime reference',
      '--session-id',
      SID,
      '--prompt',
      'riordina runtime/reference',
    ],
    { LOOM_DECK_WORKDIR: labeledWd },
  );
  assert.ok(
    cmd.includes("--name '🧵 demo 📏 runtime reference'"),
    `titolo inatteso: ${cmd}`,
  );
  assert.ok(cmd.includes(`--session-id ${SID}`), `sessionId non pinnato: ${cmd}`);
  assert.ok(!cmd.includes('LOOM_TASK='), `sessione nuda con un binding task: ${cmd}`);
});

// Nota nel titolo. Il gate vero non è il formato ma la RIDUZIONE: la nota
// è l'unico testo libero che entra in un titolo destinato a viaggiare dentro
// apici singoli in `bash -lc`, quindi un apice che sopravvive non è un titolo
// brutto, è un comando in-tab rotto.
test('--title-note: suffisso nota dopo la task, label intatta in testa', () => {
  const cmd = inTabCmd(['T64', '--resume', SID, '--title-note', 'Puppa'], {
    LOOM_DECK_WORKDIR: labeledWd,
  });
  assert.ok(cmd.includes("--name '🧵 demo · T64 Puppa'"), `titolo inatteso: ${cmd}`);
});

test('--title-note: alfabeto ridotto, apici e metacaratteri spariti', () => {
  const sporca = `l'ordine "conta" $(id) \`x\` ; rm -rf / & àèéìòù 🔥  spazi__ok`;
  const cmd = inTabCmd(['T64', '--resume', SID, '--title-note', sporca], {
    LOOM_DECK_WORKDIR: labeledWd,
  });
  const title = cmd.match(/--name '([^']*)'/)?.[1];
  assert.ok(title, `titolo non estraibile (apice sopravvissuto?): ${cmd}`);
  // Solo lettere/cifre/accentate/spazio/-/_ , spazi collassati.
  assert.equal(title, '🧵 demo · T64 lordine conta id x rm -rf àèéìòù spazi__ok');
  // Il comando resta una riga sola: nessun `;` o `&` che spezzi in due comandi.
  assert.ok(!/[;&`$]/.test(title!), `metacarattere superstite: ${title}`);
});

test('--title-note: nota tutta scartata → nessun suffisso a vuoto', () => {
  const cmd = inTabCmd(['T64', '--resume', SID, '--title-note', '🔥🔥 !!! 🔥'], {
    LOOM_DECK_WORKDIR: labeledWd,
  });
  assert.ok(cmd.includes("--name '🧵 demo · T64'"), `titolo inatteso: ${cmd}`);
});

// Il titolo di FALLBACK che il deck compone quando il campo nota è vuoto
// (`🚀 slug`, i `title` di `SPAWN_ACTIONS` in `src/spawn-catalog.ts`) deve
// arrivare qui intero. Quando l'emoji cadeva nella riduzione, la tab mostrava il
// solo slug mentre la lista del deck, che riceve la nota grezza dal sidecar,
// mostrava il prefisso — due titoli per la stessa conversazione, senza nessun
// errore a segnalarlo.
// Le tre in coda non vengono dai titoli di `SPAWN_ACTIONS`: `🧹`, `🧭` e `📏`
// vengono dai titoli di tre righe uscite dal catalogo e restano lecite in una
// nota scritta a mano. Stessa whitelist, stessa divergenza se cade.
for (const [kind, emoji] of [
  ['preflight', '📐'],
  ['run', '🚀'],
  ['recap', '📊'],
  ['checkpoint', '🏁'],
  ['orchestrator', '🎬'],
  ['nota a mano', '🧹'],
  ['nota a mano', '🧭'],
  ['nota a mano', '📏'],
] as const) {
  test(`--title-note: il prefisso di fallback \`${emoji}\` (${kind}) sopravvive alla riduzione`, () => {
    const cmd = inTabCmd(['T64', '--resume', SID, '--title-note', `${emoji} prova`], {
      LOOM_DECK_WORKDIR: labeledWd,
    });
    assert.ok(cmd.includes(`--name '🧵 demo · T64 ${emoji} prova'`), `titolo inatteso: ${cmd}`);
  });
}

// Sotto una locale `C` una riduzione che lavora a byte lascia dietro, di un
// carattere multibyte fuori whitelist, i byte che coincidono con quelli
// ammessi — le emoji astrali condividono i primi due (`f0 9f`) e ne lasciano
// sempre due, cioè UTF-8 rotto dentro il titolo della tab.
//
// `LC_ALL: undefined` toglie la chiave dall'env del figlio: una `LC_ALL`
// ereditata da chi lancia la suite prevarrebbe su `LANG: 'C'`.
test('--title-note: prefisso e riduzione reggono anche sotto una locale non-UTF-8', () => {
  const cmd = inTabCmd(['T64', '--resume', SID, '--title-note', '🚀 prova 🔥 fuoco'], {
    LOOM_DECK_WORKDIR: labeledWd,
    LANG: 'C',
    LC_ALL: undefined,
  });
  const title = cmd.match(/--name '([^']*)'/)?.[1] ?? '';
  // Il prefisso in whitelist passa intero; 🔥, che non ci sta, sparisce SENZA
  // lasciare byte orfani — il titolo resta UTF-8 valido.
  assert.equal(title, '🧵 demo · T64 🚀 prova fuoco');
  assert.ok(!/[�]/.test(title), `sequenza UTF-8 rotta nel titolo: ${title}`);
});

// La whitelist è una LISTA CHIUSA, non una classe di emoji. Un'emoji fuori
// elenco deve ancora cadere, anche quando è astrale come quelle ammesse:
// 🗺️ passerebbe `saneNote` solo se la whitelist si allargasse per intervallo, e
// nel deck `sanitize` la renderebbe comunque `·` — riaprendo la divergenza fra i
// due titoli nel verso opposto.
test('--title-note: un\'emoji fuori whitelist cade ancora, astrale compresa', () => {
  const cmd = inTabCmd(['T64', '--resume', SID, '--title-note', '🗺️ mappa'], {
    LOOM_DECK_WORKDIR: labeledWd,
  });
  assert.ok(cmd.includes("--name '🧵 demo · T64 mappa'"), `titolo inatteso: ${cmd}`);
});

test('--title-note: cap a 60 caratteri, taglio non a metà di un multibyte', () => {
  const cmd = inTabCmd(['T64', '--resume', SID, '--title-note', 'à'.repeat(80)], {
    LOOM_DECK_WORKDIR: labeledWd,
  });
  const title = cmd.match(/--name '([^']*)'/)?.[1] ?? '';
  assert.equal(title, `🧵 demo · T64 ${'à'.repeat(60)}`);
});

// La nota alla NASCITA. Il suffisso è appeso al titolo prima che i rami si
// separino (`tabTitle` in `src/tab-compose.ts`), e questo è il gate che lo
// fissa — titolo annotato E prompt della task nello stesso comando.
test('--title-note su sessione nuova: titolo annotato e prompt della task intatto', () => {
  const cmd = inTabCmd(
    ['T111', '--session-id', SID, '--prompt-kind', 'preflight', '--title-note', 'baluba'],
    { LOOM_DECK_WORKDIR: labeledWd },
  );
  assert.ok(cmd.includes("--name '🧵 demo · T111 baluba'"), `titolo inatteso: ${cmd}`);
  // La label resta in TESTA: il match compass è un `.includes` sulla chiave, e
  // una nota che si infilasse prima la spezzerebbe.
  assert.ok(cmd.includes("--name '🧵 demo · "), `label spostata: ${cmd}`);
  assert.ok(cmd.endsWith("'/loom-works:preflight-task T111'"), `prompt perso: ${cmd}`);
  assert.match(cmd, /^LOOM_TASK=T111 claude /);
});

test('--title-note con --fork: il suffisso fork resta in coda', () => {
  const cmd = inTabCmd(
    ['T64', '--resume', SID, '--fork', '--title-note', 'ramo'],
    { LOOM_DECK_WORKDIR: labeledWd },
  );
  assert.ok(cmd.includes("--name '🧵 demo · T64 ramo · fork'"), `titolo inatteso: ${cmd}`);
});

// Chiave di stato per compass. Il canale è invisibile al resto della suite: il
// titolo (match FINESTRA) e lo stato (annuncio D-Bus keyed su PTYXIS_PROFILE)
// sono due canali distinti, e col solo primo sotto gate una tab può risultare
// presente e insieme senza stato per sempre.
// La chiave è l'`id` del progetto; la variabile tiene il nome storico.
const STATE_KEY = 'loom-works';

test('chiave di stato: PTYXIS_PROFILE forzata in testa al comando in-tab', () => {
  const cmd = inTabCmd(['T60'], { LOOM_DECK_STATE_PROFILE: STATE_KEY });
  // In TESTA e prima di LOOM_TASK: sono due assegnazioni env dello stesso
  // prefisso, ma l'ordine tiene stabile l'unica riga che i test leggono.
  assert.match(cmd, new RegExp(`^PTYXIS_PROFILE=${STATE_KEY} LOOM_TASK=T60 claude `));
});

test('chiave di stato: presente anche sulla sessione nuda (--no-task)', () => {
  // Lo stato è proprietà della sessione, non della task: una sessione spot che
  // chiede conferma deve accendere il pallino come qualunque altra.
  const cmd = inTabCmd(['--no-task'], { LOOM_DECK_STATE_PROFILE: STATE_KEY });
  assert.match(cmd, new RegExp(`^PTYXIS_PROFILE=${STATE_KEY} claude `));
});

test('chiave di stato di default: l\'`id` del file config, senza dconf', () => {
  // Il default non passa dal registry: lo legge dal file del progetto, cioè
  // dallo stesso posto da cui escono emoji e nome del titolo.
  const cmd = inTabCmd(['T60'], { LOOM_DECK_STATE_PROFILE: undefined, LOOM_DECK_WORKDIR: labeledWd });
  assert.match(cmd, /^PTYXIS_PROFILE=demo LOOM_TASK=T60 claude /);
});

test('chiave di stato di default senza file config: nessun prefisso', () => {
  const cmd = inTabCmd(['T60'], { LOOM_DECK_STATE_PROFILE: undefined });
  assert.match(cmd, /^LOOM_TASK=T60 claude /);
});

test('chiave di stato da un `id` fuori alfabeto: scartata con avviso', () => {
  // Lo schema del file config non vincola la forma dell'`id`; il filtro sì,
  // perché il valore entra in `bash -lc "…"`. Il caso è reale: `<id>:<kind>`
  // come chiave cadrebbe qui per i due punti.
  const wd = mkdtempSync(join(tmpdir(), 'loom-deck-wd-badid-'));
  mkdirSync(join(wd, '.claude'), { recursive: true });
  writeFileSync(
    join(wd, '.claude', 'loom-works.json'),
    JSON.stringify({ id: 'demo:claude', emoji: '🧵', owner: 'LOCAL', name: 'demo', surfaces: { claude: true } }),
  );
  const r = deckRun(['T60'], { LOOM_DECK_STATE_PROFILE: undefined, LOOM_DECK_WORKDIR: wd });
  assert.equal(r.ok, true);
  const cmd = r.out.trimEnd().split('\n').pop() ?? '';
  assert.match(cmd, /^LOOM_TASK=T60 claude /);
  assert.match(r.err, /profilo di stato ignorato/);
});

test('chiave di stato assente: comando invariato, nessun prefisso a vuoto', () => {
  // Settata a vuoto → nessun annuncio: si degrada a stato orfano, non a uno
  // spawn rotto.
  const cmd = inTabCmd(['T60'], { LOOM_DECK_STATE_PROFILE: '' });
  assert.match(cmd, /^LOOM_TASK=T60 claude /);
  assert.ok(!cmd.includes('PTYXIS_PROFILE'), `prefisso emesso a vuoto: ${cmd}`);
});

test('chiave di stato con caratteri non ammessi: scartata, non quotata', () => {
  // Il valore finisce dentro `bash -lc "…"`: whitelist come per la nota del
  // titolo.
  const r = deckRun(['T60'], { LOOM_DECK_STATE_PROFILE: 'abc"; id; #' });
  assert.equal(r.ok, true);
  const cmd = r.out.trimEnd().split('\n').pop() ?? '';
  assert.ok(!cmd.includes('PTYXIS_PROFILE'), `valore ostile passato in-tab: ${cmd}`);
  assert.match(r.err, /profilo di stato ignorato/);
});

// Quarto asse: il modello. Ortogonale agli altri tre, quindi il gate lo
// verifica su TUTTI i rami che avviano `claude`, non solo su quello bound.
const MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const;

for (const m of MODELS) {
  test(`--model ${m}: il flag arriva al CLI sul ramo task-bound`, () => {
    const cmd = inTabCmd(['T108', '--session-id', SID, '--model', m]);
    assert.match(cmd, new RegExp(`--model ${m}\\b`), `flag assente: ${cmd}`);
  });
}

test('--model senza flag: il modello del kind implicito, passato comunque', () => {
  // Passato SEMPRE, anche sul default: lo spawn resta leggibile nel process tree
  // invece di dipendere dal default del CLI, che cambia fra versioni.
  // Senza `--prompt-kind` il kind implicito è `recap`, quindi il valore non
  // viene dal fallback ma dalla sua riga di catalogo.
  assert.match(inTabCmd(['T108']), /--model claude-sonnet-5-6 --effort medium /);
});

test('--model viaggia anche su --no-task e su --resume', () => {
  assert.match(inTabCmd(['--no-task', '--model', 'haiku']), /--model haiku\b/);
  assert.match(inTabCmd(['T108', '--resume', SID, '--model', 'sonnet']), /--model sonnet\b/);
});

test('--model non valido: il default con avviso, mai una tab rotta', () => {
  // Regime opposto a --prompt-kind: quel valore si ferma dentro lo script, il
  // modello arriverebbe al CLI e produrrebbe un comando che fallisce all'avvio.
  const r = deckRun(['T108', '--model', '-bogus', '--effort', 'enorme']);
  assert.equal(r.ok, true);
  const cmd = r.out.trimEnd().split('\n').pop() ?? '';
  assert.match(cmd, /--model claude-sonnet-5-6 --effort medium /, `default non applicato: ${cmd}`);
  assert.match(r.err, /modello non valido, ignorato: "-bogus"/);
  assert.match(r.err, /effort non valido, ignorato: "enorme"/);
});

test('LOOM_DECK_MODEL: default d’ambiente, il flag esplicito vince', () => {
  assert.match(inTabCmd(['T108'], { LOOM_DECK_MODEL: 'haiku' }), /--model haiku\b/);
  assert.match(
    inTabCmd(['T108', '--model', 'fable'], { LOOM_DECK_MODEL: 'haiku' }),
    /--model fable\b/,
  );
});

// Il default del modello viaggia col KIND, letto dal catalogo: il frontmatter
// delle skill non riscrive il modello di sessione, quindi senza questo default
// `run` partirebbe sul fallback come un kind qualunque.
test('--prompt-kind run senza --model: valgono i valori dell’attività', () => {
  assert.match(
    inTabCmd(['T56', '--session-id', SID, '--prompt-kind', 'run']),
    /--model claude-opus-5-6 --effort high /,
  );
});

test('--prompt-kind run con --model esplicito: il flag vince sul catalogo', () => {
  assert.match(
    inTabCmd(['T56', '--session-id', SID, '--prompt-kind', 'run', '--model', 'haiku']),
    /--model haiku\b/,
  );
});

// L'orchestrator: i valori della sua attività, senza `--model` né override. È il
// percorso di chi la lancia a mano da `deck-run`; dal detail il modello arriva
// già risolto come `--model`.
test('--prompt-kind orchestrator senza --model: i valori dell’attività, e il prompt della skill di orchestrator', () => {
  const cmd = inTabCmd(['T56', '--prompt-kind', 'orchestrator']);
  assert.match(cmd, /--model claude-opus-5-6 --effort medium /, `modello dell'orchestrator: ${cmd}`);
  assert.ok(cmd.endsWith("'/loom-works:orchestrate-perimeter T56'"), `prompt dell'orchestrator: ${cmd}`);
});

test('--prompt-kind orchestrator senza task: errore d’uso, come ogni kind', () => {
  const r = deckRun(['--no-task', '--prompt-kind', 'orchestrator']);
  assert.equal(r.ok, false);
  assert.match(r.err, /--prompt-kind richiede una task/);
});

test('--prompt-kind preflight senza --model: i valori dell’attività', () => {
  assert.match(
    inTabCmd(['T56', '--session-id', SID, '--prompt-kind', 'preflight']),
    /--model claude-opus-5-6 --effort high /,
  );
});

test('LOOM_DECK_MODEL batte il catalogo, non solo il default fisso', () => {
  // `sonnet` non è né il modello di `run` in catalogo né il fallback: se lo
  // fosse, il test resterebbe verde anche con la precedenza rotta.
  assert.match(
    inTabCmd(['T56', '--session-id', SID, '--prompt-kind', 'run'], { LOOM_DECK_MODEL: 'sonnet' }),
    /--model sonnet\b/,
  );
});

test('--prompt-kind none: l’attività di una chat senza un’azione', () => {
  assert.match(
    inTabCmd(['T56', '--session-id', SID, '--prompt-kind', 'none']),
    /--model claude-opus-5-6 --effort high /,
  );
});

test('--no-task senza --model: l’attività di una chat senza un’azione', () => {
  assert.match(inTabCmd(['--no-task']), /--model claude-opus-5-6 --effort high\b/);
});

test('dichiarazione delle attività assente: la tab parte con il ripiego, e lo dice', () => {
  const r = deckRun(['--no-task'], { LOOM_DECK_ACTIVITIES: '/non/esiste/loom-activities.json' });
  assert.match(r.out, /--model opus --effort medium /);
  assert.match(r.err, /attività del plugin loom-works non dichiarate/);
});

test('deck-run annuncia su stdout il comando che eseguirà nella tab', () => {
  // È il canale con cui il deck mostra l'invocazione `claude` vera senza
  // ricomporla per conto proprio. L'asserzione lega l'annuncio all'ULTIMO argv
  // dello shim, cioè al comando davvero passato a `bash -lc`: se un giorno
  // l'annuncio uscisse da un valore diverso da quello passato a Ptyxis,
  // annuncerebbe qualcosa di diverso da quello eseguito e questo test cadrebbe.
  const r = deckRun(['T56', '--session-id', SID, '--prompt-kind', 'run']);
  assert.ok(r.ok, `deck-run è fallito: ${r.err}`);
  const lines = r.out.trimEnd().split('\n');
  const announced = lines.find((l) => l.startsWith('LOOM_DECK_INTAB '));
  assert.ok(announced, `nessun annuncio in stdout: ${JSON.stringify(lines)}`);
  assert.equal(announced.slice('LOOM_DECK_INTAB '.length), lines[lines.length - 1]);
  assert.match(announced, /claude --name/);
});

test('deck-run annuncia il titolo della tab, prima del comando in-tab e uguale al -T di ptyxis (T196)', () => {
  // L'endpoint del deck restituisce il titolo a chi ha chiesto lo spawn: deve
  // essere quello che la tab porta davvero, gemello compreso, e arrivare prima
  // della riga in-tab, che è quella a cui il deck risponde.
  const r = deckRun(['T56', '--session-id', SID, '--prompt-kind', 'none', '--title-note', 'nota']);
  assert.ok(r.ok, `deck-run è fallito: ${r.err}`);
  const lines = r.out.trimEnd().split('\n');
  const at = lines.findIndex((l) => l.startsWith('LOOM_DECK_TITLE '));
  const inTabAt = lines.findIndex((l) => l.startsWith('LOOM_DECK_INTAB '));
  assert.ok(at >= 0 && at < inTabAt, `ordine degli annunci: ${JSON.stringify(lines)}`);
  const title = lines[at]!.slice('LOOM_DECK_TITLE '.length);
  assert.equal(title, lines[lines.indexOf('-T') + 1]);
  assert.match(title, /T56 nota$/);
});

test("l'annuncio esce su stdout anche nella forma nuda (--no-task)", () => {
  const r = deckRun(['--no-task', '--resume', SID]);
  assert.ok(r.ok, `deck-run è fallito: ${r.err}`);
  const announced = r.out.trimEnd().split('\n').find((l) => l.startsWith('LOOM_DECK_INTAB '));
  assert.ok(announced, 'annuncio assente nel ramo --no-task');
  assert.match(announced, new RegExp(`claude --name .* --resume ${SID}`));
  assert.doesNotMatch(announced, /LOOM_TASK=/);
});

test('un errore di validazione non annuncia niente', () => {
  // L'annuncio significa «sto per eseguire questo»: su un rifiuto non c'è
  // nessun comando, e stamparlo lo farebbe sembrare partito.
  const r = deckRun(['T56', '--prompt-kind', 'bogus']);
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.out, /LOOM_DECK_INTAB/);
});

// La nota ridotta si legge dallo script VERO, non da una copia della regex:
// l'harness di questo file fa già girare `deck-run` con lo shim `ptyxis`, e il
// titolo esce nel comando in-tab dentro `claude --name '<TITLE>'`. Con un
// workdir senza `.claude/loom-works.json` la label cade sul fallback
// `cc <task>`, quindi quello che segue è esattamente la nota ridotta.
function saneFromDeckRun(raw: string): string {
  const cmd = inTabCmd(['T161', '--resume', SID, '--title-note', raw]);
  const m = /--name '([^']*)'/.exec(cmd);
  assert.ok(m, `titolo non trovato nel comando: ${cmd}`);
  const title = m[1]!;
  const prefix = 'cc T161';
  assert.ok(title.startsWith(prefix), `prefisso inatteso: ${title}`);
  return title.slice(prefix.length).replace(/^ /, '');
}

/** La batteria: un caso per ogni regola della riduzione, più i due che l'hanno
 *  già rotta in passato (l'emoji astrale fuori whitelist, il cap a metà di un
 *  multibyte). */
const SANE_CASES: string[] = [
  'titolo semplice',
  'abc ABC 123 _ - àèéìòù ÀÈÉÌÒÙ',
  "l'apice e il $dollaro; `backtick` \"doppi\" [quadre]",
  '📐 preflight',
  '🚀 run',
  '📊 stato',
  '🏁 checkpoint',
  '🧹 drain',
  '📏 srotola',
  '🔥 emoji fuori whitelist',
  '🗺️ astrale fuori whitelist',
  '   spazi    multipli   ',
  'à'.repeat(80),
  'T161-pagina.azioni/spawn',
  '',
];

// Il gate misura il cablaggio: il titolo della tab che `deck-run` compone porta
// la nota ridotta da `saneNote`, la stessa funzione del deck. La regola della
// riduzione la collauda `sane-note.test.ts`.
for (const raw of SANE_CASES) {
  test(`deck-run riduce la nota con saneNote · ${JSON.stringify(raw).slice(0, 40)}`, () => {
    assert.equal(
      saneFromDeckRun(raw),
      saneNote(raw),
      `il titolo composto da deck-run non porta la nota ridotta da saneNote su ${JSON.stringify(raw)}`,
    );
  });
}

test('le emoji dei titoli del catalogo passano tutte da deck-run', () => {
  // Un'emoji aggiunta a un template del catalogo e non alla whitelist di
  // `saneNote` sparirebbe fra la tabella della pagina e la tab, in silenzio.
  for (const action of SPAWN_ACTIONS) {
    if (!action.title) continue;
    // Il template si misura sul suo RESO: i buchi non arrivano mai fino a bash.
    const reso = action.title.replace(/\{[A-Za-z]+\}/g, 'esempio');
    assert.equal(
      saneFromDeckRun(reso),
      reso,
      `il titolo di '${action.id}' non sopravvive a saneNote: ${reso}`,
    );
  }
});

// Lo shim stampa i propri argv uno per riga, quindi il primo argomento passato
// a `ptyxis` È il verbo di apertura. Le righe `LOOM_DECK_TITLE …` e
// `LOOM_DECK_INTAB …` che deck-run scrive su stdout prima del lancio vanno
// saltate: non vengono dallo shim.
function ptyxisArgv(args: string[], env: Record<string, string | undefined> = {}): string[] {
  const r = deckRun(args, env);
  assert.ok(r.ok, `deck-run ${args.join(' ')} è fallito: ${r.err}`);
  return r.out
    .trimEnd()
    .split('\n')
    .filter((l) => !l.startsWith('LOOM_DECK_INTAB ') && !l.startsWith('LOOM_DECK_TITLE '));
}

test('senza --new-window: tab nella finestra attiva', () => {
  assert.equal(ptyxisArgv(['T162', '--prompt-kind', 'none'])[0], '--tab');
});

test('--new-window: finestra nuova invece della tab', () => {
  assert.equal(ptyxisArgv(['T162', '--prompt-kind', 'none', '--new-window'])[0], '--new-window');
});

test('--new-window non tocca il comando in-tab', () => {
  // È il punto del flag: cambia DOVE nasce la tab, non cosa ci gira dentro.
  const senza = inTabCmd(['T162', '--resume', SID]);
  const con = inTabCmd(['T162', '--resume', SID, '--new-window']);
  assert.equal(con, senza);
});

test('--new-window si compone con la ripresa scoped e con quella spot', () => {
  const scoped = ptyxisArgv(['T162', '--resume', SID, '--new-window', '--model', 'opus']);
  assert.equal(scoped[0], '--new-window');
  const spot = ptyxisArgv(['--no-task', '--resume', SID, '--new-window', '--model', 'opus']);
  assert.equal(spot[0], '--new-window');
});

test('ripresa scoped: LOOM_TASK valorizzata, --resume passato, nessun prompt', () => {
  const cmd = inTabCmd(['T162', '--resume', SID, '--model', 'opus']);
  assert.match(cmd, /^LOOM_TASK=T162 claude /);
  assert.ok(cmd.includes(`--resume ${SID}`), cmd);
  assert.ok(cmd.includes('--model opus'), cmd);
  assert.ok(!cmd.trimEnd().endsWith("'"), `una ripresa non inietta prompt: ${cmd}`);
});

test('ripresa spot: nessuna LOOM_TASK', () => {
  const cmd = inTabCmd(['--no-task', '--resume', SID, '--model', 'opus']);
  assert.match(cmd, /^claude /);
  assert.ok(cmd.includes(`--resume ${SID}`), cmd);
});

// Senza un'istanza di Ptyxis aperta il processo `ptyxis` diventa l'istanza, e
// ogni sua tab ne eredita l'env. Qui lo shim stampa l'env che riceve, cioè
// quello con cui un'istanza nuova partirebbe: il processo vero, non il valore
// che `runDeckRun` passa a un lancio finto.
const envShimDir = mkdtempSync(join(tmpdir(), 'loom-deck-envshim-'));
writeFileSync(
  join(envShimDir, 'ptyxis'),
  '#!/usr/bin/env bash\nfor v in CLAUDECODE CLAUDE_CODE_CHILD_SESSION CLAUDE_PID LOOM_TASK LOOM_T228_MARKER; do\n' +
    '  printf \'%s=%s\\n\' "$v" "${!v-<assente>}"\ndone\n',
);
chmodSync(join(envShimDir, 'ptyxis'), 0o755);

test('ptyxis parte senza le variabili della conversazione che lancia il deck', () => {
  const r = deckRun(['--no-task'], {
    PATH: `${envShimDir}:${process.env.PATH ?? ''}`,
    CLAUDECODE: '1',
    CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_PID: '42',
    LOOM_TASK: 'T9',
    LOOM_T228_MARKER: 'passa',
  });
  assert.ok(r.ok, r.err);
  const seen = r.out
    .split('\n')
    .filter((l) => /^[A-Z_0-9]+=/.test(l) && !l.startsWith('LOOM_DECK_'));
  assert.deepEqual(seen, [
    'CLAUDECODE=<assente>',
    'CLAUDE_CODE_CHILD_SESSION=<assente>',
    'CLAUDE_PID=<assente>',
    'LOOM_TASK=<assente>',
    'LOOM_T228_MARKER=passa',
  ]);
});

// Un gemello è una conversazione VIVA che ha chiesto lo stesso `--name`. Il
// test la costruisce vera: un processo che porta `--name '<titolo>'` nei propri
// argomenti (`bash -c 'sleep …; :' bash --name …` — il `; :` impedisce a bash di
// fare exec di `sleep` e perdere l'argv), più una voce in un registro finto col
// suo pid e il suo `starttime` reale. deck-run lo legge con la guardia di
// sempre, quindi il test passa dal codice vero e non da un ramo scritto per lui.

const TWIN_BASE = '🧵 demo · T182';

interface FakeLive {
  pid: number;
  child: ChildProcess;
}

async function liveProcess(name: string): Promise<FakeLive> {
  const child = spawn('bash', ['-c', 'sleep 30; :', 'bash', '--name', name], { stdio: 'ignore' });
  const pid = child.pid!;
  for (let i = 0; i < 200; i++) {
    try {
      if (readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(name)) return { pid, child };
    } catch {
      // processo non ancora visibile
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  child.kill();
  throw new Error(`processo finto per '${name}' mai visibile in /proc`);
}

function registryEntry(dir: string, live: FakeLive, over: Record<string, unknown> = {}): void {
  const procStart = procStartOf(readFileSync(`/proc/${live.pid}/stat`, 'utf8'));
  writeFileSync(
    join(dir, `${live.pid}.json`),
    JSON.stringify({ pid: live.pid, sessionId: `sid-${live.pid}`, procStart, cwd: '/altrove', name: 'x', ...over }),
  );
}

async function launchWithLive(
  names: string[],
  over: Record<string, unknown> = {},
): Promise<{ tab: string; name: string | undefined }> {
  const dir = mkdtempSync(join(tmpdir(), 'loom-deck-reg-'));
  const lives: FakeLive[] = [];
  try {
    for (const n of names) {
      const live = await liveProcess(n);
      lives.push(live);
      registryEntry(dir, live, over);
    }
    const env = { LOOM_DECK_WORKDIR: labeledWd, LOOM_DECK_LIVE_SESSIONS_ROOT: dir };
    const argv = ptyxisArgv(['T182', '--prompt-kind', 'none'], env);
    const cmd = argv[argv.length - 1] ?? '';
    return { tab: argv[argv.indexOf('-T') + 1] ?? '', name: cmd.match(/--name '([^']*)'/)?.[1] };
  } finally {
    for (const l of lives) l.child.kill();
  }
}

test('gemello: nessuna viva sul nome → titolo base, identico in -T e --name', async () => {
  // Una viva con un altro nome non conta: il confronto è per uguaglianza intera.
  const r = await launchWithLive(['🧵 demo · T18']);
  assert.equal(r.tab, TWIN_BASE);
  assert.equal(r.name, TWIN_BASE);
});

test('gemello: la base è viva → il primo carattere, dopo uno spazio, in -T e --name', async () => {
  // La viva sta in un'altra cartella (`/altrove`): il gemello vale su tutte le
  // conversazioni, non solo su quelle del progetto.
  const r = await launchWithLive([TWIN_BASE]);
  assert.equal(r.tab, `${TWIN_BASE} ${TWIN_MARKS[0]}`);
  assert.equal(r.name, `${TWIN_BASE} ${TWIN_MARKS[0]}`);
});

test('gemello: base e primo carattere vivi → il secondo', async () => {
  const r = await launchWithLive([TWIN_BASE, `${TWIN_BASE} ${TWIN_MARKS[0]}`]);
  assert.equal(r.tab, `${TWIN_BASE} ${TWIN_MARKS[1]}`);
});

test('gemello: insieme esaurito → nome base, il lancio parte', async () => {
  const r = await launchWithLive([TWIN_BASE, ...TWIN_MARKS.map((m) => `${TWIN_BASE} ${m}`)]);
  assert.equal(r.tab, TWIN_BASE);
  assert.equal(r.name, TWIN_BASE);
});

test('gemello: una voce col procStart sbagliato non è viva → nome base', async () => {
  // Il caso del pid riciclato o del `kill -9`: il file c'è, la conversazione no.
  const r = await launchWithLive([TWIN_BASE], { procStart: '1' });
  assert.equal(r.tab, TWIN_BASE);
});

test('gemello: un job in background non ha una tab → nome base', async () => {
  const r = await launchWithLive([TWIN_BASE], { kind: 'bg' });
  assert.equal(r.tab, TWIN_BASE);
});
