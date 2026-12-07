# loom-deck

Deck TUI (Ink) **per-progetto** della famiglia [loom](https://github.com/lamemind/loom-works).

Legge il `tasks.md` del progetto e, con un tasto (poi un click), **spawna** una tab [Ptyxis](https://gitlab.gnome.org/chergert/ptyxis) che avvia una sessione Claude Code già bound alla task via `LOOM_TASK`.

```
↑↓ scegli la task  →  ⏎  →  tab CC di fianco  →  LOOM_TASK bound
```

`⏎` apre il **detail** della task — task file scrollabile più una barra azioni — e da lì si sceglie con quale prompt entrare; `^K`/`^P`/`^R` restano acceleratori per chi lo sa già (vedi [I cinque modi di entrare in una task](#i-cinque-modi-di-entrare-in-una-task)).

Entrambi i prefissi del contratto loom entrano in lista: **`T`** (code task) e **`D`** (doc task). Il trattamento è identico ovunque tranne che su `^R`, dove il prompt dispatcha sulla skill di esecuzione della rispettiva famiglia.

## Ruolo nella famiglia loom

`loom-deck` è un **client** con runtime proprio (TUI Ink) che **consuma** il contratto definito da `loom-works-plugin` (formato `tasks.md`, variabile `LOOM_TASK`) — non lo ridefinisce. Divisione dei ruoli con Compass:

| | scope | ruolo | domanda |
|---|---|---|---|
| **Compass** (GNOME) | globale, cross-desktop | radar, stato live, focus/jump | "dove sono?" |
| **loom-deck** (TUI) | per-progetto | attuatore locale, spawna task | "cosa faccio qui?" |

## Architettura di processo

Il deck è **UN processo Node**: spawna ma **non contiene** le sessioni CC — le possiede Ptyxis. Chiudere il deck non uccide le sessioni. La tab nasce nella window *attiva*
(quella col focus = il deck) → desktop isolation "gratis".

### La riga di stato dice il comando, non una parafrasi

Ogni spawn di una sessione Claude — task (`⏎`/`^K`/`^P`/`^R`), resume, fork, sessione nuda (`c`) — scrive nella riga di stato in fondo al frame il **comando esatto** che gira dentro la tab, cioè l'invocazione `claude` vera con le env che la legano a task e progetto:

```
$ LOOM_TASK=T115 claude --name '🧵 loom-works · T115 «parser»' --permission-mode auto --model opus --session-id 9f3a… '/loom-works:run-task T115'
```

Task, `sessionId`, modello, titolo e prompt iniziale sono già lì dentro: una nota che li elencasse a parole li direbbe una seconda volta, in una grafia che non si può ricopiare in un terminale. Quello che si perde è il **tasto premuto**, che è ciò che hai appena fatto tu e non ciò che il deck ha fatto per te.

**Il comando non lo compone il deck**, e non potrebbe senza riscrivere le stesse regole due volte: catalogo dei prompt, quoting, permission mode, profilo di stato e titolo vivono in `deck-run`. Il primitive lo **annuncia** su stdout prima di `exec`, con una riga

```
LOOM_DECK_INTAB <comando>
```

e il deck la legge da lì. L'annuncio è utile anche a chi lancia `deck-run` a mano: dice cosa sta per partire, mentre le diagnostiche restano su stderr.

Ne discende che il comando in-tab arriva **asincrono**, qualche millisecondo dopo lo spawn. Nel frattempo la riga mostra il comando `deck-run` — che resta l'unica cosa visibile quando l'annuncio non arriva affatto (argomenti rifiutati, `deck-run` morto prima dell'exec), ed è anche il comando da ripetere a mano per vedere l'errore.

Su un terminale stretto il taglio è **al mezzo** (`…`), non dalla coda: in un comando di spawn è la coda a distinguere un'invocazione dall'altra, e tagliare da lì la butterebbe via per intero.

Restano fuori gli spawn che non aprono una sessione Claude interattiva: terminale (`t`), voci `launch` (`1`-`9`), la skill headless `C` create-task e lo script `clean-tasks.sh` di `CANC`, dove la riga di stato serve a riportare l'**esito** di un'operazione asincrona.

## Stato

Bootstrap + spike ① + **TUI ③** funzionante (legge `tasks.md`, `⏎` apre il detail). Roadmap:

```
① spike spawn-tab + LOOM_TASK   ✅ scripts/deck-run
② gradino $LOOM_TASK nelle skill loom-works
③ TUI Ink sopra (lista tasks.md, ↑↓/⏎ → chiama ①)   ✅ src/
④ mouse opzionale (SGR enable+parse+hit-test)
⑤ azioni extra (start/preflight/checkpoint/merge dal deck)
```

## Standard shortcut

Regola unica, senza eccezioni — pensata per reggere l'aggiunta di nuove azioni senza collisioni:

| Tasto | Semantica | Note |
|---|---|---|
| `↑` `↓` | naviga nella lista | |
| `←` `→` | cambia pane | assoluto, non toggle: `←` = Tasks, `→` = Sessions — la direzione nomina il pane, che è affiancato |
| `tab` | cambia **vista** del pane a fuoco | ciclico (`shift+tab` indietro); il catalogo è l'header stesso |
| `⏎` | azione primaria del pane | Tasks → apre il **detail** della task selezionata · Sessions → riprende (`claude --resume`) la sessione selezionata |
| **MAIUSCOLA** | **apre un modale** | cattura tutti i tasti; `esc` annulla, non esce |
| minuscola | azione immediata, one-shot | |
| `CTRL`+lettera | idiomi universali, toggle dentro i modali di testo, varianti di un'azione | `^F` = find, come ovunque · `^K`/`^P`/`^R` = spawn con un altro prompt · `^U` = update del gitlink · `^S` = pagina delle azioni di spawn |
| `1`…`9` | voce `launch` n-esima del progetto | da `.claude/loom-works.json` |
| `esc` | chiude l'overlay aperto | in modalità normale è inerte: **nessuna lettera chiude il deck** |
| `^C` `^C` | chiude il deck | la prima pressione avverte in riga di stato, la seconda entro **5 secondi** esce; passata la finestra si riparte dall'avviso. Da dentro un modale il primo `^C` riporta alla lista — l'avviso vive nella riga di stato, che le schermate a pieno frame non disegnano |

`CTRL` è il terzo livello, aggiunto quando è arrivata la ricerca. Serve perché un modale con **campi di testo** mangia ogni lettera nuda: là dentro nessun comando può essere una lettera semplice. `CTRL+X` e `x` nudo condividono lo stesso `input` e si distinguono solo per `key.ctrl`, quindi in modalità normale il ramo `CTRL` è valutato **per primo** e chiude l'intera classe — senza, `CTRL+F` cadrebbe nel ramo `f` e forkerebbe una sessione invece di cercare.

`^C` è l'unica combo fuori da questo schema: non sta nel ramo `CTRL` di `normal` ma **sopra** il dispatch dei modi, perché non è un acceleratore — è la via d'uscita dal processo, e una via d'uscita che funziona in una schermata su undici non è una via d'uscita.

Assegnazioni correnti:

| | Tasto | Cosa fa |
|---|---|---|
| modale | `C` | nuova task (create-task inline) |
| modale | `E` | edit priorità/stato della task selezionata (salva + commit) |
| modale | `S` | sort chain |
| modale | `F` | filtri |
| modale | `H` | **combo**: tutte le azioni del deck, generali, di task e di conversazione |
| modale | `^F` | **ricerca full-text** nelle conversazioni del progetto |
| modale | `⏎` | **detail** della task selezionata: task file scrollabile + area di compilazione a quattro righe |
| modale | `CANC` | **elimina** — la task selezionata; su una riga meta della vista `archiviabili`, l'intero insieme |
| modale | `^S` | **azioni di spawn**: la tabella di tutto ciò che il deck apre, con titolo/modello/prompt configurabili per progetto |
| immediata | `^U` | **bumpa il gitlink** dei submodule idonei (solo su un progetto con `.gitmodules`) |
| immediata | `^K` | spawna la task selezionata col prompt di **recap** |
| immediata | `^P` | spawna la task selezionata sul **preflight** |
| immediata | `^R` | spawna la task selezionata in **esecuzione** |
| immediata | `f` | **forka** la sessione selezionata (solo col focus sul pane Sessions) |
| immediata | `t` 💻 | terminale @project-root (surface standard launch) |
| immediata | `c` 🤖 | sessione Claude **nuda**: nessuna task, nessun prompt iniziale |
| immediata | `w` | salva la vista corrente su disco |
| launch | `1`…`9` | esegue il comando della voce per la piattaforma (`command` su Linux, `windows` su Windows), con `cwd` = project root |

Il footer è **due righe con due nature diverse**:

```
H combo
t 💻 · c 🤖 · 1 📝 codium · 2 ☕ idea
```

- **tasti** — `H` apre il modale delle combo: una sola schermata, la stessa da qualunque pane, con le azioni generali in alto, quelle di task a sinistra e quelle di conversazione a destra. Una voce manca solo se il suo tasto non può fare niente su questo progetto. Fuori `↑↓`, universale in qualunque TUI.
  Nessuna voce di uscita: `^C` non ha bisogno di essere annunciato — è il tasto che si prova per primo, e la prima pressione risponde da sé con l'avviso.
- **surface** — *dove* puoi aprire qualcosa: prima le due built-in (`t`/`c`), poi le voci `launch` del progetto. Stanno insieme perché hanno la stessa natura — fire-once, `cwd` = project root, nessuno stato — e differiscono solo per essere universali invece che custom.

L'indice da solo è opaco (le `launch` sono custom per-progetto, senza una lettera fissa per app), quindi la riga espone la mappa e non il conteggio. Se non entrano in larghezza, si ferma a voci intere e mostra il contatore di quelle fuori riga — mai un troncamento silenzioso; le celle delle due built-in sono riservate a monte, o le voci sfonderebbero il box di quel tanto. Il cap a `9` è imposto dai tasti-cifra, non dallo schema: un progetto può dichiarare più di 9 voci, quelle oltre la nona sono configurate ma non raggiungibili (e la riga lo dice).

Le emoji sono quelle del menu compass. Per il terminale compass usa 🖥️, che nel frame Ink non sopravvive: `sanitize` lo sostituisce perché VTE lo disegna largo 1 mentre `string-width` ne conta 2 (invariante ① di `src/width.ts`) — 💻 è il gemello concorde.

`t` e `c` sono gemelle: entrambe aprono una surface del cappello nella stessa finestra Ptyxis, senza passare da un modale. `c` (minuscola, azione) e `C` (maiuscola, modale create-task) restano distinte per la regola sopra — così come `f` (fork) e `F` (filtri).

### Il mouse

Le voci della riga surface sono **cliccabili**: un click su `t 💻`, su `c 🤖` o su una voce `launch` fa la stessa cosa del tasto che le sta scritto sopra. Non c'è una semantica nuova da imparare, e non c'è doppio-click — il protocollo non lo prevede, andrebbe ricostruito con un timer. Le liste (task, conversazioni, viste dell'header) **non** rispondono ancora al mouse, né per selezionare né per attivare.

Il click è l'unico gesto tracciato: modi `1000` + `1006`, niente movimento, niente drag, niente hover. I modi che li porterebbero (`1002`, `1003`) generano una valanga di eventi che sotto render pesante si frammentano su `stdin` e leakano dentro i campi di testo — è una classe di difetto osservata in più TUI. Con `1000`+`1006` gli eventi sono due per click, pressione e rilascio, e il deck agisce solo sulla pressione.

Il tracking si spegne su ogni via d'uscita: uscita normale, `^C`, segnale, crash. Un tracking lasciato acceso non è un difetto cosmetico — il terminale continua a mandare sequenze a qualunque programma prenda il posto del deck, che se le ritrova stampate come testo.

Due conseguenze visibili di come è fatto:

- **Il deck pulisce lo schermo all'avvio.** Non è cosmesi: Ink non posiziona mai il cursore in modo assoluto, quindi il frame nasce dove capitava il cursore all'avvio del processo e una coordinata del mouse non sarebbe traducibile in una riga del frame. Pulire e tornare in alto a sinistra pinna il frame a riga 1, e da lì non si sposta più — il frame è alto al massimo `rows - 1`, quindi non fa mai scorrere lo schermo.
- **Incollare un testo che contenga `[<0;5;3M` viene letto come un click.** Ink consegna le sequenze mouse a `useInput` come testo normale, con l'`ESC` iniziale già tolto: non resta niente che distingua la sequenza vera da quella scritta a mano.

### `CANC` — eliminare task

Il deck esegue `clean-tasks.sh <id…> --apply --ignored-files skip` dalla cache del plugin, senza una sessione Claude, e ne legge l'esito. Nessun `git rm` e nessuna riscrittura di `tasks.md` vivono qui — quella sequenza (task file + folder dot-prefixed + riga in `tasks.md`, un commit atomico per task, righe orfane riconciliate) è implementata una volta sola nello script, e averne una seconda darebbe due rimozioni capaci di divergere.

Lo **stesso tasto ha due bersagli di taglia diversa**, e a discriminarli è la **selezione prima della vista**:

|  | riga meta (`≡ tutte` / `○ spot`) | riga task |
|---|---|---|
| vista `archiviabili` | **tutte** le task che la vista mostra | quella task |
| qualunque altra vista | rifiuto, con la nota che dice quale riga meta è | quella task |

Con una riga task sotto il caret il tasto tocca **sempre e solo quella task**. Il bulk richiede quindi di essere usciti da ogni riga task, cioè un movimento in più: l'azione di massa non è mai a un tasto di distanza da quella singola, e non la si preme guardando una task evidenziata credendo che il bersaglio sia lei. Il costo è che la regola non si legge dallo schermo — la legenda la dice (`CANC elimina` contro `CANC elimina tutte`), ed è il solo canale che la rende visibile prima della conferma.

Da qui la forma della conferma: nomina il bersaglio (quante e quali ID, troncando con `+N`) invece dell'azione, e dice l'**effetto sul disco** — mai «archiviare», che prometterebbe uno spostamento in un archivio che non esiste. I commit restano **locali**: lo script non pusha, quindi finché nessuno lo fa un altro worktree continua a vedere le task potate.

- **`CANC` è anche Backspace.** Ink battezza `delete` sia `\x7f` sia `\x1b[3~` e azzera `input`: a valle non resta nulla da cui distinguerli. Il binding vive nel modo `normal`, che non ha campi di testo, e ogni modo che ne ha uno cattura l'input e non vede quel ramo — la conferma è la rete contro chi usa Backspace come «indietro».
- **Una task con file non tracciati nella folder resta.** Col modo `skip` lo script lascia intera una task la cui folder contiene file che `git rm` non rimuove, e pota le altre: senza, una sola folder sporca annullerebbe la potatura dell'intero bersaglio. Il deck non misura quei file prima della conferma, quindi la conferma non dice quali task resteranno: dice che una task con 💎 o con file non tracciati nella folder resta, e la riga di stato a potatura finita le nomina, `⚠ N/M eliminate · restano <ID> · non tracciati <ID>`. La scelta fra `keep` (snapshot in git prima del purge) e `purge` (file persi) resta alla skill `loom-works:clean-tasks` invocata in chat.
- **Una task col materiale 💎 nella folder non parte.** Una voce di `## Materiale` marcata 💎 fa rifiutare la task intera allo script, che pota le altre. Il deck non legge `## Materiale`: lo scopre dall'esito, e la riga di stato lo dice con `💎 <ID>` accanto agli ID che restano. La task resta nella vista `archiviabili` finché l'oggetto non esce dalla folder o la voce non perde 💎.
- **Una folder usata da una task che resta non parte.** Lo script la lascia sul disco e in git quando un'altra task la dichiara nel campo `Folder` o ne cita il nome, e la toglie col purge dell'ultima task che la usa: il deck passa il bersaglio intero e non ne replica la regola.
- **`CANC` col focus sul pane Sessions è inerte e lo dice**, come `F` fuori dalla vista principale.

### La potatura periodica delle task chiuse

Quando `.claude/loom-works.json` porta `purgeDays`, il deck esegue al più una volta al giorno `cleanup-done-tasks.sh --days <purgeDays> --apply --ignored-files skip` dalla cache del plugin: lo script pota le task chiuse da almeno `purgeDays` giorni, con le regole di `CANC` sulle folder in uso, sul materiale 💎 e sui file non tracciati. Senza la chiave il giro è spento. La skill `init` scrive `purgeDays: 60` quando crea il file di progetto; su un progetto che esiste già la chiave si aggiunge a mano, dopo aver portato fuori dalle task folder ciò che deve sopravvivere. `archivableDays` resta la soglia del contatore delle archiviabili, e con un valore minore di `purgeDays` il contatore fa da preavviso.

Il giro è la voce `🧹 potatura` della pagina `^L`, che il deck aggiunge alle voci del file: fuori dalla riga launch, con esito e scadenza di un giorno misurata dall'ultimo giro registrato in `.claude/loom/launch/`, quindi il limite vale anche con due deck aperti sullo stesso progetto. La pagina ne mostra l'esito e il log e la lancia con `⏎`, ma non ne cambia gli attributi: li decide `purgeDays`. Una task rimasta, per 💎 o per file non tracciati, accende `🚨 potatura` in testata, e la riga in `^L` e la notifica la nominano col motivo.

Il giro salta, e la riga in `^L` dice quando e perché, se:

- una sessione del progetto, tab o turno headless, non è ferma (`idle` nel registro dei vivi): i commit di purge su `tasks.md` andrebbero in gara con un checkpoint. Una sessione ferma non lo blocca, o con una tab aperta sul progetto il giro non partirebbe quasi mai;
- HEAD non sta sul branch di default (`origin/HEAD`, altrimenti `main` o `master`);
- è in corso un merge, un rebase, un cherry-pick o un revert;
- `tasks.md` ha modifiche non committate, che lo script porterebbe nel commit di purge.

Un giro saltato non scrive niente sul disco: la scadenza resta passata e il deck riprova ogni 30 secondi.

### I cinque modi di entrare in una task

Sulla task selezionata (focus sul pane Tasks) si apre una sessione **bound**: `LOOM_TASK` iniettata, `sessionId` pinnato, binding scritto nel sidecar. Fra i modi cambia **solo il prompt iniziale**.

| Azione (detail) | Tasto diretto | Prompt di default |
|---|---|---|
| `open` | — | nessuno — il contesto lo carica l'hook `SessionStart`, il primo messaggio lo scrivi tu |
| `status` | `^K` | `/loom-works:recap-status <id>`, che dal detail si specializza in `-task` o `-epic` |
| `preflight` | `^P` | `/loom-works:preflight-task <id>` |
| `run` | `^R` | `/loom-works:run-task <id>` |
| `checkpoint` | — | `/loom-works:checkpoint-task <id>` |

Il prompt iniziale è la scelta di **chi apre**, non una proprietà della task: lo stesso task file si apre per leggerne lo stato, per congelarne le decisioni, per eseguirlo o per entrarci a mani nude — e l'azione scelta *è* quell'intento.

Sono **default**, non costanti: titolo, modello e prompt di ognuna di queste azioni si riscrivono dalla pagina `^S` e si salvano nel progetto (§`^S` — le azioni di spawn sotto).

Le due superfici sono complementari, non alternative. `⏎` apre il **detail** e lì si legge la Description *mentre* si decide: è il caso normale, perché la domanda «quale azione?» quasi sempre si risponde leggendo la task. I tre `CTRL` saltano il passaggio per chi lo sa già. Dentro il detail sono inerti — i bottoni sono lì.

Col focus sul pane Sessions né `⏎` né i `CTRL` spawnano: l'oggetto dell'azione è la task selezionata, e senza quel pane a fuoco non ce n'è una (il deck lo dice nella riga di nota, invece di aprire qualcosa a caso).

### `⏎` — il detail della task

Overlay fullscreen a due zone: il **task file per intero**, scrollabile con `PgUp`/`PgDn`, e sotto un'**area di compilazione** a cinque righe — i parametri con cui la sessione sta per nascere.

| Riga | Cosa | Come si cambia |
|---|---|---|
| `azione` | `open` `preflight` `run` `status` `checkpoint` | `←→`, oppure l'iniziale: `o` `p` `r` `s` `c` |
| `prompt` | il testo che riceverà la sessione | si scrive; parte pre-riempito dall'azione scelta |
| `modello` | `fable` `opus` `sonnet` `haiku` | `←→` |
| `titolo` | il nome della conversazione, in lista e nella tab | si scrive; parte pre-riempito col template dell'azione, reso su questa task |
| `priorità` | la conversazione nasce già marcata | `←→` |

`↑↓` spostano il fuoco fra le righe, `⏎` spawna coi valori correnti, `esc` chiude lasciando la lista con la stessa selezione. Le righe di testo ricevono i caratteri **solo quando sono in fuoco**: su `azione` una lettera che non è un'iniziale resta inerte invece di finire in un campo.

`↑↓` sono quindi una risorsa contesa, e vanno al fuoco: la lettura del task file resta su `PgUp`/`PgDn`, cioè una granularità sola invece di due. È il prezzo di avere `↑↓` nel loro significato di sempre su una schermata che ospita insieme un documento e dei campi.

**I tre campi mostrano quello che parte davvero**, non un'anteprima: modificarli cambia il comando. Cambiare azione li riscrive coi default della nuova — col fuoco per riga il cambio accidentale non esiste (`←→` toccano l'azione solo dalla sua riga), quindi non c'è nessuna modifica da proteggere. Un campo titolo svuotato a mano significa **nessuna nota**: il default è già a schermo, quindi non c'è nessun fallback invisibile da far scattare.

La grammatica delle righe è la **stessa** del modale edit (`SHIFT+E`) e sta in `src/fields.ts`: descrittore delle righe, fuoco, caret, `^A`/`^E`/`^D`/`^U`. Finché era scritta due volte andava tenuta allineata a mano a ogni tasto aggiunto. `Home`/`End` non ci sono e non possono esserci: `useInput` non le espone — verificato su otto sequenze diverse, arrivano tutte come input vuoto senza flag — da cui `^A`/`^E`.

Le azioni non sono un catalogo nuovo: chiamano lo **stesso** percorso di spawn dei tasti diretti. Una superficie in più, zero percorsi di spawn in più. Sono bottoni affiancati e non voci di un menu verticale perché è la forma che sopravvive all'arrivo del mouse: un rettangolo ha già coordinate e area cliccabile, una lista di voci andrebbe rifatta.

Il **testo** dei prompt vive in `scripts/prompt-catalog`, un file dati sibling di `deck-run` che entrambi leggono a runtime: il deck per pre-riempire il campo, `deck-run` per comporre il comando in-tab quando lo si invoca a mano. Come codice posseduto da un lato solo il deck avrebbe dovuto riscriverlo per mostrarlo, e le due copie divergerebbero alla prima voce aggiunta da una parte sola. Dal deck il prompt viaggia comunque **letterale** (`--prompt`), su ogni percorso: la risoluzione — default cablato, riga del catalogo dati, override di progetto — sta tutta da questo lato, e un simbolo non saprebbe più descrivere il testo che ne esce.

### `^S` — le azioni di spawn

Una pagina fullscreen con **una riga per ogni cosa che il deck sa aprire** e quattro colonne: funzione, titolo, modello, prompt. Le ultime tre si modificano, e `w` scrive il blocco `spawn` di `.claude/loom-works.json` — committato, quindi la configurazione viaggia col repo.

Due livelli: `↑↓` scorrono la tabella, `⏎` apre sotto di essa l'area di compilazione della riga selezionata (la stessa grammatica del detail), `⏎` conferma in memoria, `esc` annulla. `CANC` toglie l'override di una riga e la riporta al default; comporre non tocca il disco finché non si preme `w`.

Le celle portano il **template grezzo**, coi buchi ancora dentro — `📐 {slug}` — e l'area mostra accanto l'esempio reso: un valore già interpolato si modificherebbe a partire da un esempio, e ogni modifica cancellerebbe il buco senza dirlo. Una riga con almeno un override si marca con `◆`.

Non tutte le celle esistono per tutte le righe, e quelle che non esistono **dicono perché** invece di restare vuote: la sessione nuda non pinna un `sessionId` e quindi non ha un titolo. Resume e fork non hanno una riga affatto — il loro modello è ereditato dalla conversazione d'origine, non una preferenza.

Un file assente, illeggibile o con una voce sbagliata non rompe niente: il deck parte sui default e lo dice in riga di stato, una voce alla volta.

### `loom-deck-spawn` — uno spawn chiesto da una conversazione

Il deck acceso ascolta un **endpoint locale**, uno per progetto: una named pipe su Windows (`\\.\pipe\loom-deck-<id>-<hash>`), un socket Unix su Linux (`$XDG_RUNTIME_DIR/loom-deck/loom-deck-<id>-<hash>.sock`). L'hash è quello del path reale della root, quindi un secondo worktree git dello stesso repo, che porta lo stesso `id`, ha un indirizzo suo. Una conversazione Claude Code chiede uno spawn col secondo comando del pacchetto, dalla cartella del progetto:

```bash
loom-deck-spawn T12 preflight
loom-deck-spawn T14 run 1-3 --model opus --note 'primo giro'
```

Il deck lo esegue con lo **stesso `spawnForTask` del tasto**: binding nel sidecar prima della tab, `--session-id` pinnato, titolo e modello dell'azione con l'override di progetto, il perimetro eseguibile in coda al prompt di `run` come nel modo DLV del detail. Prima di aprire la tab rifiuta una task che non è in `tasks.md`, un DLV fuori range o già chiuso, e lo spawn spento sulla piattaforma. La risposta torna sulla stessa connessione quando `deck-run` ha annunciato la tab: `sessionId`, titolo e comando in-tab su stdout. Uscite: `0` tab aperta, `1` rifiuto del deck o nessuna risposta, `2` errore d'uso, `3` nessun deck in ascolto sul progetto, `4` richiesta in coda.

Su Linux, prima di aprire, il deck chiede a compass se la finestra in focus è una finestra del progetto (metodo D-Bus `ProjectFocused`, di sola lettura): Ptyxis apre `--tab` nella sua finestra attiva, e una tab chiesta mentre l'utente sta in un altro progetto nascerebbe là. Il deck non sposta mai il focus: se la finestra in focus non è del progetto **mette la richiesta in coda** e risponde subito, uscita `4`, con le righe `⏳ in coda`, `sessionId:`, `task:`, `prompt:` e `scade:` — niente `titolo:`, che `deck-run` compone allo spawn. Compass mostra una notifica dello spawn in attesa col bottone «Vai», e la tab nasce quando una finestra del progetto torna in focus, col `sessionId` annunciato: la finestra la porta davanti l'utente, col bottone o a mano. Una richiesta in coda scade dopo **30 minuti**: nessuna tab, una nota nella riga di stato e una notifica del deck; chi l'ha chiesta non riceve nessun evento, e sa l'ora dalla riga `scade:`. Più richieste in coda si aprono tutte al primo ritorno del focus, in ordine d'arrivo, e prima di ognuna il deck richiede `ProjectFocused`: se l'utente è già andato via, le restanti tornano in attesa. La coda vive nella memoria del deck e muore con lui, e il binding nel sidecar si scrive allo spawn vero: una richiesta che muore in coda non lascia tracce, e finché è in coda la conversazione non compare nel deck sotto la sua task. Con un compass che ha `ProjectFocused` ma non `AwaitProjectFocus` il deck rifiuta (uscita `1`) con `finestra del progetto non in focus` e il motivo `compass senza AwaitProjectFocus, da aggiornare`; un'attesa che cade a metà, per compass spento o ricaricato, fa morire la richiesta con una notifica, mai una tab aperta alla cieca. Quando non può saperlo — compass assente, più vecchio di `ProjectFocused`, o che non conosce il progetto — apre comunque e la risposta porta la riga `⚠ finestra non verificata (<perché>)`. Su Windows il controllo non gira. Il tasto `⏎` del deck non passa da questo controllo.

Lo usa la skill `/loom-works:spawn-task` del plugin. Un secondo deck sullo stesso progetto non ascolta e lo dice in riga di stato; un deck morto per un segnale lascia su Linux il file del socket, che il deck successivo riconosce e cancella all'avvio.

Il path del socket sta in 107 byte, il limite di un socket Unix: con un `$XDG_RUNTIME_DIR` più profondo il deck non ascolta e i client non chiamano, e il messaggio nomina la cartella runtime troppo lunga.

### `loom-deck-close` — una chiusura chiesta da una conversazione

Sullo stesso endpoint il deck accetta anche la chiusura di una conversazione viva, col terzo comando del pacchetto:

```bash
loom-deck-close 0a1b2c3d
```

L'argomento è il `sessionId` che `loom-deck-spawn` ha restituito, intero o coi primi 8 caratteri o più, purché indichi una sola conversazione viva del progetto. Il deck chiude solo una conversazione **aperta da una richiesta `loom-deck-spawn`** (il sidecar la marca `origin: endpoint` allo spawn) e **ferma** — stato `idle`, o `waiting` su una domanda o un permesso —, e rifiuta col motivo una conversazione al lavoro, aperta a mano, di un altro progetto, o la conversazione stessa che chiede (il client manda `$CLAUDE_CODE_SESSION_ID`). Chiude terminando il processo `claude`, e la tab si chiude da sé:

- **Linux** — SIGHUP, il segnale della chiusura della tab; Ptyxis chiude la tab con l'`exit-action` `close` del profilo;
- **Windows** — il deck scrive un marcatore `loom-deck-close-<pid>` nella temporanea e termina `claude`; il wrapper della tab lo trova ed esce 0, e Windows Terminal chiude la tab con `closeOnExit` `graceful`. Un crash, senza marcatore, lascia la tab aperta con l'errore.

Il deck risponde quando il processo è finito, entro 30 secondi; oltre risponde che non è terminato e non lo uccide. Il transcript resta su disco e la conversazione si riprende dal deck; la sua marca `live` si ritira nella chiusura stessa, così il restore delle vive non la riapre. Uscite: `0` chiusa, `1` rifiuto, processo non terminato o nessuna risposta, `2` errore d'uso, `3` nessun deck in ascolto sul progetto. Lo usa la skill `/loom-works:close-session` del plugin.

### `loom-deck-headless` — un turno di conversazione senza tab

Il quarto comando del pacchetto apre e porta avanti una conversazione su una task **senza nessuna tab**: ogni turno è un processo `claude -p` staccato, che finisce da solo a turno chiuso, e il turno dopo è un processo nuovo con `--resume` sullo stesso transcript. Nessuna tab vuol dire nessun focus spostato: lo usa un orchestrator che apre conversazioni in momenti che l'utente non sceglie. Non passa dall'endpoint: serve il deck installato, non acceso.

```bash
loom-deck-headless open T12 preflight          # stampa il sessionId e torna subito
loom-deck-headless status 0a1b2c3d --wait 540  # aspetta la fine del turno, fino a 540 s
loom-deck-headless reply 0a1b2c3d 'D1: A, D2: B'
loom-deck-headless reply 0a1b2c3d -            # il messaggio da stdin
loom-deck-headless open T12 preflight --context - <<'CONTESTO'
Le decisioni da cui nasce T12 stanno in T7 §Decisions D18–D23.
CONTESTO
```

- **`open`** prende gli argomenti di `loom-deck-spawn` e apre la stessa conversazione che aprirebbe il tasto: stessa terna di catalogo con l'override di progetto, stesso titolo come `--name`, stesso permission mode, `LOOM_TASK` della task, binding e nota nel sidecar **prima** del processo — la conversazione compare nel deck sotto la sua task, e `⏎` la riprende in una tab. Rifiuta ciò che rifiuta l'endpoint (task assente, run su una lista custom, DLV fuori range o già chiusi) e in più `run` e `checkpoint` su un progetto con `permissionMode` `manual`, dove nessuno approverebbe i comandi. Con **`--context <testo>`**, o `--context -` per leggerlo da stdin, il testo entra in coda al prompt dell'azione dopo una riga vuota: il prompt è uno slash command, e la skill del passo lo riceve fra le sue Note utente. È il canale per un'istruzione al passo; `--note` resta la nota del titolo, che il passo non vede. Solo su `open`: `loom-deck-spawn` non lo accetta.
- **`reply`** manda un messaggio a una conversazione **ferma** del progetto, nata headless o in una tab, con task, nota e modello che il deck userebbe per riprenderla. Rifiuta se la conversazione ha un processo vivo di qualunque forma — una tab aperta o un turno headless in corso: due processi sullo stesso transcript non devono esistere.
- **`status`** dà l'esito dell'ultimo turno in quattro classi, col testo finale: `in corso` (uscita `3`), `turno chiuso` (`0`), `permesso negato` (`4`, con gli strumenti negati: si riprende la conversazione in una tab per approvarli), `errore` (`1`: errore dell'API, o processo finito senza esito, con la coda dello stderr). Se un turno chiuso sia una domanda o una fine lo dice il testo, non il comando.

Il turno gira con `--permission-prompts none`: un permesso che chiederebbe approvazione è negato, il turno prosegue e lo riporta nell'esito invece di restare appeso. L'ambiente del turno è quello di chi lancia **meno** `PTYXIS_PROFILE` (gli hook di stato di una headless cambierebbero lo stato del progetto in compass, e il suo `end` cancellerebbe l'`ask` di una tab vera), `LOOM_TASK` e `PROJECT_ROOT` di chi lancia, e le dodici variabili con cui una conversazione Claude Code marca i processi lanciati dalla propria Bash (effort, canale dei messaggi, Remote Control, `CLAUDE_CODE_CHILD_SESSION`): una headless è una conversazione dell'utente come una tab, non una figlia dell'orchestrator.

Lo stato sta in `.claude/loom/headless/`, accanto al sidecar: per conversazione lo stato dell'ultimo turno (`<sessionId>.json`, col pid), l'evento `result` scritto da `claude` (`<sessionId>.out.json`) e il suo stderr (`<sessionId>.err`), riscritti a ogni turno. Un turno in corso si ferma con `kill <pid>`; `status` lo riporta come errore. Uscite di `open` e `reply`: `0` turno avviato, `1` rifiuto, `2` errore d'uso.

### `loom-deck-escalate` — le segnalazioni di una task decise da un antenato

Il quinto comando del pacchetto mette in coda le segnalazioni del report di una task e lancia una session headless di un suo antenato, che le decide al posto dell'utente. L'antenato può stare in un altro repo. Il comando non passa dall'endpoint: il deck deve essere installato, non acceso. Lo invocano le skill del plugin, e il contratto è `docs/escalation-format.md` del plugin.

```bash
loom-deck-escalate request T12 --root ~/work/factory --from-task T9 --from-root . \
  --from-session <sessionId> --skill run-task --directive <id> < segnalazioni.md
loom-deck-escalate status <richiesta> --root ~/work/factory --wait 600
```

- **`request`** scrive la richiesta in `.claude/loom/escalation/` del repo dell'antenato e torna subito. Rifiuta dove la session non potrebbe lavorare: l'antenato senza una riga in `tasks.md`, o un progetto con un `permissionMode` diverso da `auto` e `bypassPermissions`. Rifiuta anche oltre le 10 session al giorno, contate per tutta la macchina in `~/.local/state/loom-works/escalations/`.
- **La coda** è un processo staccato, uno per antenato, che serve le richieste in ordine di arrivo e finisce quando sono finite: una session viva alla volta per antenato, una session nuova per richiesta, sempre con opus. Una session che non parte, finisce in errore, riceve un permesso negato, non consegna la risposta o supera i 30 minuti chiude la richiesta come fallita, con una notifica desktop e senza un secondo tentativo. Lo stesso vale per una richiesta rimasta in coda più di un giorno.
- **`status`** dice a che punto è la richiesta, e riavvia il processo della coda se è morto. **`show`** la stampa per chi decide.
- **`deliver`** consegna la risposta alla session della task: un turno headless se la session è ferma, l'attesa se un suo turno è in corso. Se la session è aperta in una tab il comando ne stampa il nome ed esce `4`: il messaggio lo manda la session dell'antenato, che poi lo registra con **`delivered`**.

Uscite: `request` `0` in coda, `1` rifiuto; `status` `0` chiusa, `1` fallita, `3` in coda o in corso; `deliver` `0` consegnata, `1` rifiuto, `3` la session lavora ancora, `4` la session è in una tab; `2` errore d'uso o richiesta ignota.

### `f` — forkare una conversazione

Il fork rama la sessione selezionata: `claude --resume <origine> --fork-session` apre un **sessionId nuovo** con il transcript copiato, lasciando l'origine intatta. Serve quando vuoi ripartire da un certo stato senza perdere il ramo originale — e siccome i due id sono distinti, non esistono mai due processi che scrivono lo stesso file (il vincolo *single-writer* dello store di Claude Code).

Il nuovo id lo genera il deck e lo pinna con `--session-id`, per due ragioni:

- il ramo **eredita la task** dell'origine (senza id noto in anticipo il fork di una sessione scoped comparirebbe come spot);
- il **lineage** finisce nel sidecar `.claude/loom/session-tasks.jsonl` come campo `forkOf`. Serve perché il transcript del fork **non nomina** la sessione d'origine da nessuna parte: è una copia verbatim (stessi uuid dei messaggi) e `parentUuid` incatena i messaggi dentro un transcript, non le sessioni fra loro. Senza quel record un ramo sarebbe una riga gemella dell'originale, di cui eredita anche il titolo.

Un ramo si riconosce dal marker `⑂` nella lista e dalla riga `⑂ da <id>` nel pannello di dettaglio; la sua tab Ptyxis titola `<label> · <task> · fork`.

> **Nota di migrazione (0.6.0)**: `c` → **`C`** per creare una task, e le voci
> `codium`/`idea` non hanno più una lettera dedicata (erano `C`/`I` hardcoded):
> ora sono voci `launch` del file config, raggiunte per indice `1`…`9`.

### `^F` — cercare dentro le conversazioni

Il navigator trova una conversazione per **metadati** (titolo, data, turni). `^F` la trova per **contenuto**: «l'IA me l'ha detto 150k di testo fa, ricordo mezza parola». Claude Code non ha un find-in-conversation, ma i transcript sono tutti su disco e il deck li legge già.

Due campi, `tab` per passare dall'uno all'altro:

- **hash** — prefisso del `sessionId` (gli 8 char della statusline bastano), restringe a una conversazione. Vuoto = **tutte** quelle del progetto.
- **chiave** — il termine cercato. La ricerca è **eager**: si aggiorna a ogni carattere, da 3 in su.

Sei toggle, tutti su `CTRL` perché i campi di testo occupano le lettere nude. Lo stato si legge da `[x]`/`[ ]`, non dal solo colore:

| Tasto | Toggle | Default |
|---|---|---|
| `^R` | la chiave è una **regex** invece che testo letterale | off |
| `^A` | **case-sensitive** | off |
| `^W` | solo **parole intere** | off |
| `^B` | cerca nel testo **dell'IA** | **on** |
| `^T` | cerca nei **tool** (`tool_use` / `tool_result`) | off |
| `^U` | cerca nei prompt **umani** | off |

Non esiste un toggle *thinking*: quei blocchi sono persistiti **senza testo** (il transcript porta la sola firma crittografica), quindi sarebbe una casella che non può mai produrre un risultato.

Con l'hash vuoto la lista è **raggruppata per conversazione**; `⏎` è contestuale alla riga selezionata — su una riga-conversazione **riprende** la sessione (come dal pane Sessions), su una riga-occorrenza apre il **reader**. La selezione parte dalla prima *occorrenza*, non dalla riga di gruppo: quella è un segnaposto di navigazione, raggiungibile con le frecce ma non una destinazione.

L'estratto attorno al match **si allarga col terminale**: a 190 colonne sono ~170 caratteri di contesto, non i 50 di un valore fisso — ed è il contesto la ragione per cui si legge la riga invece di aprire il reader.

Sotto la lista, un **pannello di anteprima** mostra il contesto attorno all'occorrenza selezionata e si aggiorna navigando con le frecce. Prende solo le righe che la lista non usa: con pochi risultati riempie il terminale, con molti sparisce e la lista se le riprende — quando c'è tanto da scorrere la priorità è vedere più occorrenze, il contesto è il premio per una ricerca già stretta.

Il reader mostra il messaggio intero, aperto già **posizionato sull'occorrenza**
col match evidenziato: `↑↓` riga, `PgUp`/`PgDn` pagina, `g`/`G` estremi, `esc`
torna alla lista senza perdere query, toggle e selezione. (Gli estremi stanno su lettera e non su `Home`/`End` perché Ink non espone quei due tasti: arrivano indistinguibili da qualunque tasto ignoto.)

I toggle e la query sono **volatili**: sopravvivono alla chiusura del modale, non al riavvio del deck — comporre una ricerca non tocca il disco.

**Come fa a essere istantanea.** I corpi dei messaggi restano in RAM dentro la cache mtime-keyed che il deck usa già per la lista sessioni: quei file venivano comunque deserializzati per turni e titoli, e i corpi buttati. Trattenerli non aggiunge I/O, aggiunge memoria — e ne aggiunge poca, perché un JSONL è per l'85% overhead (misurato su un progetto reale: 57 MB su disco = 9,8 MB di testo cercabile). Cercarci dentro costa 1-9 ms; un prefiltro `grep` sugli stessi file ne costerebbe 26, perché rileggerebbe il volume pieno a ogni battuta.

### `^U` — il gitlink dei submodule

Su un progetto **cappello** (un repo che aggrega altri repo come submodule) ogni membro è pinnato a un commit fisso. Quando il membro avanza — un commit nel deck, nel plugin — quel puntatore resta indietro finché qualcuno non lo bumpa, e il gesto vive nella memoria di chi committa. Il deck lo mette sotto gli occhi e lo rende un tasto.

L'indicatore sta in coda alla riga della legenda:

```
gitlink 2
```

| Corpo | Significato |
|---|---|
| _(assente)_ | il progetto non ha `.gitmodules`: nessun timer, nessuno spawn, nessuna colonna spesa |
| `missing` | prima misura non ancora tornata |
| `?` | plugin loom-works non installato su questa macchina, o script in errore |
| `n/d` | su Windows, bash di Git non trovato: nessun timer, e `^U` nomina la causa |
| `ok` | ogni membro coincide col proprio gitlink |
| `2` | due membri col checkout diverso dal gitlink |
| `⚠` in coda | l'ultimo bump è fallito, **oppure** un membro richiede un gesto che il bump non fa |

Nel numero entrano solo i membri che un bump può sistemare. Un submodule non inizializzato o in conflitto di merge resta fuori e si dice col glifo: sommarlo darebbe un contatore che il tasto non porta mai a zero, e un contatore così smette di essere letto.

**`^U` bumpa**, senza conferma: il commit è locale e si annulla con un `git reset` che non tocca nessun remote. Il deck non pusha il cappello — quel gesto resta al flusso normale, perché un gitlink pushato per sbaglio è già nella copia di chiunque abbia pullato.

Il deck **non classifica da sé**: spawna `bump-gitlink.sh` del plugin (in `--dry-run` per la misura, nudo per il bump) e mostra il TSV che ne esce. Nessuna sessione Claude in mezzo — è un `execFile` con esito sincrono. Lo stesso script si lancia a mano da shell, ed è lì che vivono le due guardie che rendono il bump sicuro:

- **il verso** — `git submodule status` marca con `+` un checkout diverso dal gitlink **in entrambi i versi**, senza distinguerli. Un cappello pullato senza `git submodule update` ha il checkout più vecchio del gitlink e porta lo stesso `+`: bumparlo pinnerebbe il cappello a un commit precedente. Quel membro si salta, e la riga di stato nomina `git submodule update`.
- **il remote** — il cappello può pinnare solo commit già raggiungibili dal remote del membro. Un gitlink verso un commit locale produce un cappello che si clona ma non si ricostruisce, e il difetto è invisibile a chi lo introduce: nella sua copia quel commit esiste. Quel membro si salta, e la riga di stato nomina `git -C <membro> push`.

La riga di stato dopo il tasto riporta **un esito per membro**, non un totale: nel caso misto — uno pushato, uno no — un riassunto direbbe «1 bumpato» e lascerebbe fuori proprio il comando che sblocca l'altro.

Ogni 30 secondi il deck legge dal filesystem una **firma** di ciò che il dry-run legge — `.gitmodules`, HEAD, ref e indice del cappello, HEAD e remote-tracking ref di ogni membro — senza lanciare processi. Lo script parte solo quando la firma è cambiata, subito dopo un bump, e comunque ogni 10 minuti, che coprono ciò che la firma non vede. Il `--dry-run` non contatta la rete: il `fetch` che precede la guardia sul remote gira solo nel bump, quindi il contatore può dire «bumpabile» di un commit che il bump poi salta perché sparito dal remote. La guardia sta sull'azione, e un contatore non è un'autorizzazione.

## Vista: filtri e ordinamenti

La lista è una **vista** sulla `tasks.md`: si filtra e si ordina senza toccare il file.

**`S` — sort chain.** Grammatica libera: la *sequenza* di tasti **è** la catena di
ordinamento. Ogni tasto cicla `asc → desc → fuori dalla catena`; una chiave
rimossa e ripremuta si riaccoda in fondo.

```
p  priorità     s  stato     i  id
```

Partendo da catena vuota, digitare `ppi` produce `[pri ↓, id ↑]`. Il ciclo parte
sempre **dallo stato corrente**, che il modale mostra dal vivo mentre digiti.

La catena ordina **solo la vista `Tasks`**, la prima dell'header, ed è l'unica
vista che raggruppa un cappello con le sue figlie. `nascoste` e `archiviabili`
sono liste piatte per **id discendente** (`T250` prima di `T249`), qualunque sia
la catena: servono a vedere cosa un filtro nasconde o cosa si può archiviare, e
lì l'ordine per id basta.

Sull'**id** il confronto è numerico (`T9` prima di `T10`, non lessicografico) e i due prefissi sono blocchi distinti — le `D` in coda alle `T`: i counter `T` e `D` sono separati nel contratto loom, quindi `T01` e `D01` non sono confrontabili come numeri soli. A parità su tutte le chiavi decide sempre l'`id` (confronto **numerico**: `T9`
prima di `T10`) → l'ordine è deterministico, mai instabile fra un refresh e l'altro.

**`F` — filtri.** Un toggle per ogni priorità e per ogni stato, componibili in AND.
`↑↓` cambia riga, `←→` scorre i valori, `spazio` mostra/nasconde.

In entrambi i modali la lista si aggiorna **dal vivo**; `⏎` conferma, `esc` ripristina la vista com'era all'apertura.

Con un filtro attivo l'header dichiara sempre quanto sta nascondendo (`Tasks (9/25) · 16 nascoste`): il deck non finge mai una lista completa.

**Persistenza.** La vista non si salva da sola — sperimentare non sporca nulla. `w` la scrive in `.claude/loom/deck-view.json` (macchina-locale, da gitignorare)
e al riavvio viene ripristinata. File assente o corrotto → default puliti.

## L'header è un selettore di vista

Ogni segmento dell'header nomina un sottoinsieme che il deck sa già calcolare.
`tab` lo rende **raggiungibile**: la voce attiva si evidenzia in video
inverso e la lista sotto mostra quel sottoinsieme.

```
Tasks (20/78) · 58 nascoste · 23 archiviabili · ↑7 · ↓9
Sessions · tutte (317) · ●2 vive · 📌4 · +213 più vecchie · ↑7 · ↓9
```

| Pane | Viste |
|---|---|
| Tasks | `Tasks (n/N)` (filtri applicati) · `N nascoste` (il complemento esatto di quei filtri) · `N archiviabili` (Done oltre `archivableDays`, cieca ai filtri) |
| Sessions | `{parent} (N)` · `●N vive` · `📌N` · `+N più vecchie` (le contestuali che il cap `maxContext` tronca) |

- **Il catalogo è fisso**, anche a contatore 0 (la voce si mostra dim). Un catalogo che si accorcia sposta le voci sotto le dita, e la vista corrente può svanire mentre la guardi — togliere un filtro mentre sei su `nascoste`.
- **`↑N` `↓N` non sono viste**: contano elementi fuori finestra per altezza del
  terminale, cioè una posizione, non un insieme. Restano in coda, non selezionabili.
- **Due assi ortogonali**: il pane task sceglie il *parent* delle conversazioni (`≡ tutte` / `○ spot` / una task), l'header sceglie *quale sottoinsieme* di quel parent. Cambiare parent non azzera la vista, che si ricalcola dentro il nuovo.
- **`F` è inerte fuori dalla vista `Tasks`** e lo dice con una nota: su `nascoste` riapplicare i filtri non ha senso, `archiviabili` è cieca per scelta.
- **`S` è inerte fuori dalla vista `Tasks`** e lo dice con una nota, come `F`: `nascoste` e `archiviabili` ordinano per id↓ e ignorano la catena, quindi editarla da lì sposterebbe righe che non stai guardando. Sulle due viste la riga `sort:` mostra `id↓`, l'ordine che è a schermo.
- **La vista è volatile**: non entra in `deck-view.json`, il deck riapre sempre sulla voce 1. Un filtro salvato lo si è scelto; una vista non-default riaperta a freddo si leggerebbe come la lista intera.
- **Cambiare vista riporta la selezione in cima**, righe meta comprese: nessuna regola di mantenimento, nessun tentativo di ritrovare l'elemento precedente.
- Su un terminale stretto **la voce attiva è servita per prima** dal budget di larghezza: sparisce un contatore, mai la voce che dice dove sei.

## Installazione

```bash
npm install -g @lamemind/loom-deck   # comandi globali `loom-deck`, `loom-deck-spawn`, `loom-deck-close`, `loom-deck-headless`, `loom-deck-escalate`
# oppure senza install permanente:
npx @lamemind/loom-deck
```

## Requisiti runtime

- **Node.js ≥ 18** (dichiarato in `engines`).
- **[Ptyxis](https://gitlab.gnome.org/chergert/ptyxis)** (terminale GNOME), su Linux — **dipendenza di runtime, non risolvibile da npm**. Lo spawn di una tab (`scripts/deck-run`) invoca il binario `ptyxis`: l'**install riesce anche senza**, ma al momento dello spawn il comando
  fallisce (gestito: handler `error` → la TUI resta viva, mostra la nota). Senza una GUI
  GNOME con Ptyxis installato, il deck naviga i task ma **non apre sessioni**.
- **[Claude Code](https://claude.com/claude-code)** nel `PATH` — la tab spawnata avvia `claude`.
- **`notify-send`**, su Linux, facoltativo — porta in notifica l'esito di una voce `launch` con `capture` e lo spawn chiesto da una conversazione e messo in coda. Senza, non succede **niente**: nessuna riga, nessun messaggio. L'assenza di un binario è una proprietà stabile della macchina, e segnalarla a ogni esito sarebbe rumore ripetuto su una funzione accessoria.

### Su Windows

Le tab si aprono in **Windows Terminal** (`wt.exe`, l'alias d'esecuzione che l'installazione dello Store mette nel `PATH`), nella finestra usata per ultima: `wt.exe -w 0 new-tab -p loom-deck -d <root> --title <titolo> --suppressApplicationTitle -- <node> <dist/tab-wrapper.js>`. L'argv di `claude` — nome, flag, prompt — non sta su quella riga: viaggia come JSON nella variabile `LOOM_DECK_TAB_ARGV`, che la tab eredita dal processo che lancia `wt.exe`, e il wrapper lo passa a `claude` senza shell. Il prompt non passa quindi né dal parser di `wt`, che legge `;` come separatore di sottocomandi in qualunque argomento, né da cmd o PowerShell.

Le tab usano il profilo di Windows Terminal **`loom-deck`**, uno solo per tutti i progetti. Il deck non lo crea e non scrive `settings.json`: lo si aggiunge a mano in `%LOCALAPPDATA%\Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\settings.json`, sotto `profiles.list`, nascosto dal menu. Porta solo ciò che i flag di `wt` non sanno dire — titolo, cartella e comando li passa il deck, e battono quelli del profilo:

```jsonc
{
  "name": "loom-deck",
  "guid": "{<un GUID nuovo>}",
  "hidden": true,
  "colorScheme": "<nome dello schema, es. One Half Light>",
  "commandline": "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoLogo",
  "closeOnExit": "graceful"
}
```

`colorScheme` fissa i colori di tutte le tab del deck: è il nome di uno schema predefinito di Windows Terminal o di uno dichiarato sotto `schemes` nello stesso `settings.json`. `commandline` è la shell del tasto `t`; nelle conversazioni il comando del deck prende il suo posto. `closeOnExit` decide cosa resta della tab quando `claude` esce (il wrapper esce col suo codice). Senza il profilo la tab si apre comunque, col profilo di default. Il nome si cambia con `LOOM_DECK_WT_PROFILE` (vuota = nessun `-p`).

La tab eredita tutto l'env del deck, tranne i marker che una sessione Claude Code inietta nei figli (`CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, …): con quelli una conversazione aperta da un deck lanciato dentro Claude Code non salverebbe il transcript. Se manca, il deck aggiunge `CLAUDE_CODE_GIT_BASH_PATH`: col `PATH` di Git Bash `claude` eseguirebbe gli hook del plugin in PowerShell, e la task non arriverebbe in contesto.

Gli script `.sh` del plugin — oggi `bump-gitlink.sh`, dietro l'indicatore del gitlink e `^U` — partono col bash di Git for Windows, che il deck trova da `CLAUDE_CODE_GIT_BASH_PATH` o risalendo da ogni `git.exe` del `PATH` fino a `bin\bash.exe`; mai `bash` dal `PATH`, che può essere il lanciatore di WSL. Senza quel bash l'indicatore dice `gitlink n/d`, e `^U` risponde `bump del gitlink n/d su Windows: bash di Git non trovato`. Un giro di misura dura secondi e non centesimi, perché ogni sottoprocesso di Git Bash costa intorno ai 150 ms: gira in un figlio, e il deck resta reattivo. A repo fermi la firma non cambia, e il giro parte solo ogni 10 minuti.

Le voci `launch` di `.claude/loom-works.json` portano il comando di Linux in `command` e quello di Windows in `windows`, almeno uno dei due: il file è committato e viaggia su tutte e due le macchine. Su Windows il deck esegue `windows` nello stesso bash di Git, con `bash -lc`, quindi il comando si scrive nella sintassi di Linux (`code .`, `explorer .`, `git pull --ff-only`) e il suo exit code vale per `capture` e `noOutcome` come su Linux. Il bash parte da un `node` tramite lanciato staccato: il comando sopravvive alla chiusura del deck, e i programmi console che lancia, come `git`, non aprono finestre. Una voce senza il comando della piattaforma resta nella riga launch e nella pagina `^L` col marcatore `n/d`, e la sua cifra risponde `<label> n/d su Windows: manca il campo windows`; startup e scadenza la saltano, e all'apertura una nota nomina le voci saltate. Vale allo stesso modo su Linux per una voce col solo `windows`. Senza bash di Git le voci rispondono `voci launch n/d su Windows: bash di Git non trovato`.

Su Windows il resume di una conversazione e il restore (`^T`) restano spenti con un avviso finché il deck non sa quali conversazioni sono vive: senza quella informazione un resume può riaprire una conversazione già aperta in un'altra tab. Il fork resta acceso, perché apre un transcript nuovo.

## Uso (spike ①)

```bash
# dalla project dir con un tasks.md
scripts/deck-run T18
scripts/deck-run T18 --prompt-kind none|recap|preflight|run|checkpoint
scripts/deck-run T18 --prompt 'testo letterale del prompt'
```

Apre una tab Ptyxis nella window attiva con `LOOM_TASK=T18 claude 'recap stato task T18'`. Il prompt iniziale è il terzo asse dello spawn, ortogonale al binding task (`<TaskID>` vs `--no-task`) e alla continuità (nuova vs `--resume`/`--fork`): senza flag resta `recap`, `none` apre la sessione bound **senza** alcun prompt. `LOOM_DECK_ENTER_PROMPT` (placeholder `{TASK}`) resta un override che vince sul kind — tranne su `none`, che è una richiesta esplicita di non averne.

I testi del catalogo stanno in `scripts/prompt-catalog` (formato `kind<TAB>template`, `{TASK}` interpolato), non dentro lo script: li legge anche il deck, per mostrare nel detail il prompt prima dello spawn. `--prompt` passa invece un testo **letterale** ed è esclusivo con `--prompt-kind` — sono due modi di dire la stessa cosa, e accettarli insieme costringerebbe a stabilire quale vince. Il testo viene quotato per la shell in-tab, apici singoli compresi: è l'unico ingresso di testo libero in una riga che una shell parsa.

La tab porta anche `PTYXIS_PROFILE` forzata all'`id` del progetto, letto da `.claude/loom-works.json`: è la chiave con cui loom-compass associa a un progetto lo stato annunciato dagli hook (running/ask/done). Il nome della variabile è storico — non contiene l'UUID di un profilo Ptyxis. Una tab `ptyxis --tab` nuda porterebbe l'UUID del profilo di default, e l'annuncio finirebbe keyed su una chiave che nessun progetto dichiara — badge fermo, senza alcun errore visibile. Un `id` fuori da `^[A-Za-z0-9_-]+$` viene scartato con un avviso su stderr, perché il valore entra in una riga che una shell parsa. Override o disattivazione via `LOOM_DECK_STATE_PROFILE`
(settata a vuoto → nessun annuncio); progetto senza file config → nessun prefisso.

## Sviluppo (TUI Ink)

```bash
npm install
npm run dev      # tsx src/cli.tsx — lista tasks.md reale, ↑↓ naviga · ⏎ detail · ^K/^P/^R spawn · ^C chiude
npm run build    # tsc → dist/
npm test         # node:test sul core vista (src/view.ts), senza Ink né terminale
```

Il core di filtri e ordinamenti (`src/view.ts`) è **puro**: nessun import da Ink o React, nessun I/O. È il motivo per cui è testabile con `node:test` su array fixture, mentre la TUI resta un guscio sottile che lo consuma.

Il deck cerca `tasks.md` in `$PWD/<docs-root>/tasks.md`. La docs-root si risolve in quest'ordine: la variabile `LOOM_DECK_DOCS_ROOT`, se impostata; il campo `docsRoot` di `$PWD/.claude/loom-works.json`; `docs`. Un progetto con docs-root non-standard la dichiara nel file, e il deck la trova anche avviato a mano.

La lista si **auto-aggiorna** quando `tasks.md` cambia sotto (poll su `mtime`, ~1.5s):
crei/checkpoint una task da un'altra sessione → il deck la riflette senza riavvio.

## Licenza

MIT © 2026 lamemind
