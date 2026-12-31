# loom-deck

Deck TUI (Ink) **per-progetto** della famiglia [loom](https://github.com/lamemind/loom-works).

Legge il `tasks.md` del progetto e, con un tasto (in seguito con un click), **spawna** una tab [Ptyxis](https://gitlab.gnome.org/chergert/ptyxis) che avvia una sessione Claude Code già legata alla task tramite `LOOM_TASK`.

```
↑↓ scegli la task  →  ⏎  →  tab CC di fianco  →  LOOM_TASK bound
```

`⏎` apre il **detail** della task, cioè il task file scrollabile con una barra delle azioni, e nel detail si sceglie il prompt con cui entrare nella task; `^K`/`^P`/`^R` restano acceleratori per chi conosce già il prompt da usare (vedi [I cinque modi di entrare in una task](#i-cinque-modi-di-entrare-in-una-task)).

La lista contiene le task con entrambi i prefissi del contratto loom: **`T`** (code task) e **`D`** (doc task). Il deck tratta i due prefissi allo stesso modo in ogni punto tranne `^R`, dove il prompt richiama la skill di esecuzione della rispettiva famiglia.

## Ruolo nella famiglia loom

`loom-deck` è un **client** con un runtime proprio (TUI Ink) che **consuma** il contratto definito da `loom-works-plugin` (formato `tasks.md`, variabile `LOOM_TASK`) senza ridefinirlo. I ruoli sono divisi con Compass in questo modo:

| | scope | ruolo | domanda |
|---|---|---|---|
| **Compass** (GNOME) | globale, cross-desktop | radar, stato live, focus/jump | "dove sono?" |
| **loom-deck** (TUI) | per-progetto | attuatore locale, spawna le task | "cosa faccio qui?" |

## Architettura di processo

Il deck è **UN processo Node**, che spawna le sessioni CC ma **non le contiene**: è Ptyxis a possederle. Chiudere il deck non termina il processo delle sessioni. La tab viene creata nella window *attiva*, cioè quella che ha il focus e contiene il deck, e quindi la desktop isolation si ottiene "gratis".

### La riga di stato dice il comando, non una parafrasi

A ogni spawn di una sessione Claude (task con `⏎`/`^K`/`^P`/`^R`, resume, fork, sessione semplice con `c`) il deck scrive nella riga di stato, in fondo al frame, il **comando esatto** eseguito dentro la tab, cioè la vera invocazione `claude` con le env che la legano alla task e al progetto:

```
$ LOOM_TASK=T115 claude --name '🧵 loom-works · T115 «parser»' --permission-mode auto --model claude-opus-5-6 --effort high --session-id 9f3a… '/loom-works:run-task T115'
```

Il comando contiene già task, `sessionId`, modello, effort, titolo e prompt iniziale: una nota che li elencasse a parole li ripeterebbe una seconda volta, in una forma che non si può ricopiare in un terminale. Dalla riga manca il **tasto premuto**, che è ciò che hai appena fatto tu e non ciò che il deck ha fatto per te.

**Il deck non compone il comando**, e non potrebbe farlo senza scrivere due volte le stesse regole: il catalogo dei prompt, il quoting, il permission mode, il profilo di stato e il titolo sono definiti in `deck-run`. Il primitive **annuncia** il comando su stdout prima di `exec`, con una riga

```
LOOM_DECK_INTAB <comando>
```

e il deck legge il comando da quella riga. L'annuncio serve anche a chi esegue `deck-run` a mano, perché riporta il comando che sta per partire, mentre le diagnostiche restano su stderr.

Di conseguenza il comando in-tab arriva al deck in modo **asincrono**, qualche millisecondo dopo lo spawn. Nel frattempo la riga mostra il comando `deck-run`, che resta l'unica informazione visibile quando l'annuncio non arriva affatto (argomenti rifiutati, `deck-run` terminato prima dell'exec) ed è anche il comando da ripetere a mano per vedere l'errore.

Su un terminale stretto il deck tronca il comando **a metà** (`…`) e non in coda, perché in un comando di spawn è la coda a distinguere un'invocazione dall'altra, e un taglio in coda la eliminerebbe per intero.

Sono esclusi gli spawn che non aprono una sessione Claude interattiva: il terminale (`t`), le voci `launch` (`1`-`9`), la skill headless `C` create-task e lo script `clean-tasks.sh` di `CANC`; per questi la riga di stato riporta l'**esito** di un'operazione asincrona.

## Stato

Lo stato attuale comprende il bootstrap, lo spike ① e la **TUI ③** funzionante, che legge `tasks.md` e apre il detail con `⏎`. Roadmap:

```
① spike spawn-tab + LOOM_TASK   ✅ scripts/deck-run
② gradino $LOOM_TASK nelle skill loom-works
③ TUI Ink sopra (lista tasks.md, ↑↓/⏎ → chiama ①)   ✅ src/
④ mouse opzionale (SGR enable+parse+hit-test)
⑤ azioni extra (start/preflight/checkpoint/merge dal deck)
```

## Standard shortcut

Una regola unica e senza eccezioni, progettata per accogliere nuove azioni senza collisioni:

| Tasto | Semantica | Note |
|---|---|---|
| `↑` `↓` | naviga nella lista | |
| `←` `→` | cambia pane | assoluto, non toggle: `←` = Tasks, `→` = Sessions; la direzione indica il pane, che è affiancato all'altro |
| `tab` | cambia la **vista** del pane che ha il focus | ciclico (`shift+tab` torna indietro); l'header stesso mostra il catalogo delle viste |
| `⏎` | azione primaria del pane | Tasks → apre il **detail** della task selezionata · Sessions → riprende (`claude --resume`) la sessione selezionata |
| **MAIUSCOLA** | **apre un modale** | il modale cattura tutti i tasti; `esc` annulla senza uscire |
| minuscola | azione immediata, one-shot | |
| `CTRL`+lettera | idiomi universali, toggle dentro i modali di testo, varianti di un'azione | `^F` = find, come ovunque · `^K`/`^P`/`^R` = spawn con un altro prompt · `^U` = update del gitlink · `^S` = pagina delle azioni di spawn |
| `1`…`9` | n-esima voce `launch` del progetto | definita in `.claude/loom-works.json` |
| `esc` | chiude l'overlay aperto | in modalità normale non ha effetto: **nessuna lettera chiude il deck** |
| `^C` `^C` | chiude il deck | la prima pressione mostra un avviso nella riga di stato e la seconda, se arriva entro **5 secondi**, esce; scaduta la finestra, il ciclo riparte dall'avviso. Dentro un modale il primo `^C` riporta alla lista, perché l'avviso compare nella riga di stato, che le schermate a pieno frame non disegnano |

`CTRL` è il terzo livello, aggiunto insieme alla ricerca. Serve perché un modale con **campi di testo** intercetta ogni lettera digitata da sola, e quindi al suo interno nessun comando può essere una lettera semplice. `CTRL+X` e `x` da solo condividono lo stesso `input` e si distinguono solo per `key.ctrl`, quindi in modalità normale il ramo `CTRL` viene valutato **per primo** e gestisce l'intera classe; senza questo ordine, `CTRL+F` finirebbe nel ramo `f` ed eseguirebbe il fork di una sessione invece di avviare la ricerca.

`^C` è l'unica combo esclusa da questo schema: non è gestita nel ramo `CTRL` di `normal` ma **sopra** il dispatch dei modi, perché non è un acceleratore ma la via d'uscita dal processo, e una via d'uscita che funziona in una schermata su undici non è una via d'uscita.

Le assegnazioni correnti:

| | Tasto | Cosa fa |
|---|---|---|
| modale | `C` | nuova task (create-task inline) |
| modale | `E` | modifica della priorità e dello stato della task selezionata (salvataggio + commit) |
| modale | `S` | sort chain |
| modale | `F` | filtri |
| modale | `H` | **combo**: tutte le azioni del deck, generali, di task e di conversazione |
| modale | `^F` | **ricerca full-text** nelle conversazioni del progetto |
| modale | `⏎` | **detail** della task selezionata: task file scrollabile + area di compilazione di quattro righe |
| modale | `CANC` | **elimina** la task selezionata, oppure l'intero insieme quando la selezione è su una riga meta della vista `archiviabili` |
| modale | `^S` | **azioni di spawn**: la tabella di tutto ciò che il deck apre, con titolo, modello e prompt configurabili per progetto |
| immediata | `^U` | **aggiorna il gitlink** dei submodule idonei (solo in un progetto con `.gitmodules`) |
| immediata | `^K` | spawna la task selezionata con il prompt di **recap** |
| immediata | `^P` | spawna la task selezionata sul **preflight** |
| immediata | `^R` | spawna la task selezionata in **esecuzione** |
| immediata | `f` | esegue il **fork** della sessione selezionata (solo con il focus sul pane Sessions) |
| immediata | `t` 💻 | terminale @project-root (surface standard launch) |
| immediata | `c` 🤖 | sessione Claude **semplice**: nessuna task, nessun prompt iniziale |
| immediata | `w` | salva la vista corrente su disco |
| launch | `1`…`9` | esegue il comando della voce per la piattaforma (`command` su Linux, `windows` su Windows), con `cwd` = project root |

Il footer è formato da **due righe di natura diversa**:

```
H combo
t 💻 · c 🤖 · 1 📝 codium · 2 ☕ idea
```

- **tasti** — `H` apre il modale delle combo: una sola schermata, identica da qualunque pane, con le azioni generali in alto, quelle di task a sinistra e quelle di conversazione a destra. Una voce manca solo quando il suo tasto non ha alcun effetto in questo progetto. `↑↓` resta fuori, perché è universale in qualunque TUI.
  Non c'è una voce di uscita: `^C` non ha bisogno di essere annunciato, perché è il primo tasto che si prova e la prima pressione risponde da sola con l'avviso.
- **surface** — *dove* puoi aprire qualcosa: prima le due built-in (`t`/`c`), poi le voci `launch` del progetto. Le voci stanno sulla stessa riga perché hanno la stessa natura (fire-once, `cwd` = project root, nessuno stato), e le built-in differiscono dalle altre solo perché sono universali invece che custom.

L'indice da solo è opaco (le `launch` sono custom per progetto, senza una lettera fissa per ogni app), quindi la riga mostra la mappa e non il conteggio. Quando le voci non entrano nella larghezza, la riga si ferma all'ultima voce intera e mostra il numero di quelle rimaste fuori, senza mai troncare in silenzio; lo spazio delle due built-in viene riservato in anticipo, altrimenti le voci supererebbero il bordo del box di quella larghezza. Il limite a `9` deriva dai tasti-cifra e non dallo schema: un progetto può dichiarare più di 9 voci, e quelle oltre la nona sono configurate ma non raggiungibili (la riga lo segnala).

Le emoji sono le stesse del menu di compass. Per il terminale compass usa 🖥️, che non può comparire nel frame Ink: `sanitize` lo sostituisce perché VTE lo disegna largo 1 mentre `string-width` gli assegna larghezza 2 (invariante ① di `src/width.ts`), e 💻 è il gemello su cui i due concordano.

`t` e `c` sono gemelle: entrambe aprono una surface del cappello nella stessa finestra Ptyxis, senza passare da un modale. La regola descritta sopra mantiene distinte `c` (minuscola, azione) e `C` (maiuscola, modale create-task), come anche `f` (fork) e `F` (filtri).

### Il mouse

Le voci della riga surface sono **cliccabili**: un click su `t 💻`, su `c 🤖` o su una voce `launch` esegue la stessa azione del tasto scritto sulla voce. Non c'è una semantica nuova da imparare, e non c'è il doppio click, perché il protocollo non lo prevede e andrebbe ricostruito con un timer. Le liste (task, conversazioni, viste dell'header) **non** gestiscono ancora il mouse, né per la selezione né per l'attivazione.

Il deck traccia un solo gesto, il click, con i modi `1000` + `1006`: niente movimento, niente drag, niente hover. I modi che abiliterebbero questi gesti (`1002`, `1003`) generano una valanga di eventi che, durante un render pesante, arrivano frammentati su `stdin` e finiscono dentro i campi di testo: è una classe di difetto osservata in più TUI. Con `1000`+`1006` ogni click genera due eventi, la pressione e il rilascio, e il deck reagisce solo alla pressione.

Il deck disattiva il tracking su ogni via d'uscita: uscita normale, `^C`, segnale, crash. Un tracking lasciato attivo non è un difetto cosmetico: il terminale continua a inviare le sequenze a qualunque programma prenda il posto del deck, e quel programma le mostra stampate come testo.

L'implementazione ha due conseguenze visibili:

- **Il deck pulisce lo schermo all'avvio.** Non è una scelta estetica: Ink non posiziona mai il cursore in modo assoluto, quindi il frame viene disegnato a partire dalla posizione del cursore all'avvio del processo, e una coordinata del mouse non si potrebbe tradurre in una riga del frame. La pulizia dello schermo e il ritorno del cursore in alto a sinistra fissano il frame alla riga 1, da cui non si sposta più, perché il frame è alto al massimo `rows - 1` e quindi non fa mai scorrere lo schermo.
- **Incollare un testo che contenga `[<0;5;3M` viene letto come un click.** Ink passa le sequenze del mouse a `useInput` come testo normale, già private dell'`ESC` iniziale, e quindi nulla distingue la sequenza vera da quella scritta a mano.

### `CANC` — eliminare task

Il deck esegue `clean-tasks.sh <id…> --apply --ignored-files skip` dalla cache del plugin, senza una sessione Claude, e ne legge l'esito. Il deck non esegue alcun `git rm` e non riscrive `tasks.md`: quella sequenza (task file + folder dot-prefixed + riga in `tasks.md`, un commit atomico per task, righe orfane riconciliate) è implementata una volta sola nello script, e una seconda implementazione produrrebbe due rimozioni capaci di divergere.

Lo **stesso tasto ha due bersagli di taglia diversa**, e il deck li distingue in base alla **selezione prima della vista**:

|  | riga meta (`≡ tutte` / `○ spot`) | riga task |
|---|---|---|
| vista `archiviabili` | **tutte** le task che la vista mostra | quella task |
| qualunque altra vista | rifiuto, con una nota che indica quale riga meta è selezionata | quella task |

Quando il caret è su una riga task, il tasto agisce **sempre e solo su quella task**. L'eliminazione di massa richiede quindi di spostare il caret fuori da ogni riga task, cioè un movimento in più: l'azione di massa non è mai a un tasto di distanza da quella singola, e l'utente non la attiva guardando una task evidenziata e credendo che il bersaglio sia quella task. Il costo è che lo schermo non mostra la regola: la legenda la riporta (`CANC elimina` contro `CANC elimina tutte`) ed è il solo canale che la rende visibile prima della conferma.

Per questo la conferma nomina il bersaglio invece dell'azione (il numero e gli ID delle task, troncati con `+N`) e descrive l'**effetto sul disco**: non usa mai «archiviare», che prometterebbe uno spostamento in un archivio che non esiste. I commit restano **locali**: lo script non esegue il push, quindi un altro worktree continua a vedere le task rimosse dalla prune finché il push non viene eseguito.

- **`CANC` è anche Backspace.** Ink mappa sia `\x7f` sia `\x1b[3~` su `delete` e svuota `input`, quindi il codice a valle non ha alcun dato per distinguerli. Il binding è definito nel modo `normal`, che non ha campi di testo, e ogni modo con un campo di testo cattura l'input e non raggiunge quel ramo. La conferma protegge chi usa Backspace come «indietro».
- **Una task con file non tracciati nella folder resta.** Con il modo `skip` lo script conserva intera una task la cui folder contiene file che `git rm` non rimuove ed esegue la prune delle altre: senza questo modo, una sola folder dirty annullerebbe la prune dell'intero bersaglio. Il deck non rileva quei file prima della conferma, quindi la conferma non elenca le task che resteranno: avverte che una task con 💎 o con file non tracciati nella folder resta, e a prune conclusa la riga di stato nomina quelle task con `⚠ N/M eliminate · restano <ID> · non tracciati <ID>`. La scelta fra `keep` (snapshot in git prima del purge) e `purge` (file persi) spetta alla skill `loom-works:clean-tasks`, invocata in chat.
- **Una task col materiale 💎 nella folder non parte.** Quando una voce di `## Materiale` è marcata 💎, lo script rifiuta la task intera ed esegue la prune delle altre. Il deck non legge `## Materiale` e ricava il rifiuto dall'esito dello script; la riga di stato lo segnala con `💎 <ID>` accanto agli ID che restano. La task resta nella vista `archiviabili` finché l'oggetto non viene spostato fuori dalla folder o la voce non perde 💎.
- **Una folder usata da una task che resta non parte.** Lo script conserva la folder sul disco e in git quando un'altra task la dichiara nel campo `Folder` o ne cita il nome, e la rimuove con il purge dell'ultima task che la usa: il deck passa allo script il bersaglio intero e non replica la regola.
- **`CANC` col focus sul pane Sessions è inerte e lo dice**, come `F` fuori dalla vista principale.

### La prune periodica delle task chiuse

Quando `.claude/loom-works.json` contiene `purgeDays`, il deck esegue al più una volta al giorno `cleanup-done-tasks.sh --days <purgeDays> --apply --ignored-files skip` dalla cache del plugin: lo script esegue la prune delle task chiuse da almeno `purgeDays` giorni e applica le regole di `CANC` sulle folder in uso, sul materiale 💎 e sui file non tracciati. Senza la chiave il run è disattivato. La skill `init` scrive `purgeDays: 60` quando crea il file di progetto; in un progetto esistente la chiave va aggiunta a mano, dopo aver spostato fuori dalle task folder ciò che deve essere conservato. `archivableDays` resta la soglia del contatore delle task archiviabili, e quando il suo valore è minore di `purgeDays` il contatore funziona da preavviso.

Il run corrisponde alla voce `🧹 potatura` della pagina `^L`, che il deck aggiunge alle voci del file. La voce sta fuori dalla riga launch e ha un esito e una scadenza di un giorno, misurata dall'ultimo run registrato in `.claude/loom/launch/`, quindi il limite vale anche con due deck aperti sullo stesso progetto. La pagina mostra l'esito e il log del run e lo avvia con `⏎`, ma non ne modifica gli attributi, che sono determinati da `purgeDays`. Quando una task resta, per 💎 o per file non tracciati, in testata compare `🚨 potatura`, e la riga in `^L` e la notifica nominano la task con il motivo.

Il run viene saltato, e la riga in `^L` indica quando e perché, se:

- una sessione del progetto, tab o turno headless, non è ferma (`idle` nel registro dei vivi): i commit di purge su `tasks.md` entrerebbero in concorrenza con un checkpoint. Una sessione ferma non blocca il run, altrimenti con una tab aperta sul progetto il run non partirebbe quasi mai;
- HEAD non è sul branch di default (`origin/HEAD`, altrimenti `main` o `master`);
- è in corso un merge, un rebase, un cherry-pick o un revert;
- `tasks.md` ha modifiche non committate, che lo script includerebbe nel commit di purge.

Quando il run viene saltato, il deck non scrive nulla sul disco: la scadenza resta superata e il deck ritenta ogni 30 secondi.

### I cinque modi di entrare in una task

Sulla task selezionata (con il focus sul pane Tasks) viene aperta una sessione **bound**: `LOOM_TASK` viene iniettata, il `sessionId` viene fissato e il binding viene scritto nel sidecar. I cinque modi differiscono **solo per il prompt iniziale**.

| Azione (detail) | Tasto diretto | Prompt di default |
|---|---|---|
| `open` | — | nessuno: l'hook `SessionStart` carica il contesto e l'utente scrive il primo messaggio |
| `status` | `^K` | `/loom-works:recap-status-epic <id>` su un'epica o una lista custom, `/loom-works:recap-status-task <id>` sulle altre task |
| `preflight` | `^P` | `/loom-works:preflight-task <id>` |
| `run` | `^R` | `/loom-works:run-task <id>` |
| `checkpoint` | — | `/loom-works:checkpoint-task <id>` |

Il prompt iniziale è una scelta di **chi apre** la sessione, non una proprietà della task: lo stesso task file viene aperto per leggerne lo stato, per congelarne le decisioni, per eseguirlo o per lavorarci senza prompt iniziale, e l'azione scelta *è* quell'intento.

I prompt della tabella sono **default**, non costanti: il titolo, il modello e il prompt di ognuna di queste azioni vengono modificati dalla pagina `^S` e salvati nel progetto (§`^S` — le azioni di spawn, più sotto).

Le due superfici sono complementari, non alternative. `⏎` apre il **detail**, dove l'utente legge la Description *mentre* decide: è il caso normale, perché alla domanda «quale azione?» l'utente risponde quasi sempre leggendo la task. I tre tasti `CTRL` saltano questo passaggio per chi conosce già l'azione. Dentro il detail i tre `CTRL` sono inerti: lì ci sono i bottoni.

Con il focus sul pane Sessions né `⏎` né i `CTRL` avviano una sessione: l'oggetto dell'azione è la task selezionata, e senza il focus sul pane Tasks non c'è una task selezionata (il deck lo segnala nella riga di nota, invece di aprire qualcosa a caso).

### `⏎` — il detail della task

Il detail è un overlay fullscreen diviso in due zone: il **task file per intero**, che scorre con `PgUp`/`PgDn`, e sotto un'**area di compilazione** a cinque righe, che contiene i parametri con cui verrà creata la sessione.

| Riga | Cosa | Come si cambia |
|---|---|---|
| `azione` | `open` `preflight` `run` `status` `checkpoint` | `←→`, oppure l'iniziale: `o` `p` `r` `s` `c` |
| `prompt` | il testo che riceverà la sessione | si digita; parte precompilato dall'azione scelta |
| `modello` | `fable` `opus` `sonnet` `haiku` | `←→` |
| `titolo` | il nome della conversazione, in lista e nella tab | si digita; parte precompilato con il template dell'azione, risolto per questa task |
| `priorità` | la conversazione viene creata già marcata | `←→` |

`↑↓` spostano il focus fra le righe, `⏎` avvia la sessione con i valori correnti, `esc` chiude il detail e riporta alla lista con la stessa selezione. Le righe di testo ricevono i caratteri **solo quando hanno il focus**: su `azione` una lettera che non è un'iniziale viene ignorata invece di finire in un campo.

`↑↓` sono quindi una risorsa contesa e vengono assegnati al focus: lo scorrimento del task file resta su `PgUp`/`PgDn`, cioè con una granularità sola invece di due. È il prezzo per conservare a `↑↓` il loro significato abituale su una schermata che contiene insieme un documento e dei campi.

**I tre campi mostrano quello che parte davvero**, non un'anteprima: una modifica ai campi cambia il comando. Quando l'azione cambia, il deck riscrive i campi con i default della nuova azione: con il focus per riga un cambio accidentale è impossibile (`←→` cambiano l'azione solo dalla sua riga), quindi non esiste nessuna modifica da proteggere. Un campo titolo svuotato a mano significa **nessuna nota**: il default è già visibile a schermo, quindi non esiste nessun fallback invisibile da applicare.

La grammatica delle righe è la **stessa** del modale edit (`SHIFT+E`) ed è definita in `src/fields.ts`: descrittore delle righe, focus, caret, `^A`/`^E`/`^D`/`^U`. Quando era implementata due volte, ogni tasto aggiunto richiedeva di allineare a mano le due copie. `Home`/`End` non sono supportati e non possono esserlo: `useInput` non li espone. La verifica su otto sequenze diverse lo conferma, perché tutte arrivano come input vuoto senza flag; per questo la grammatica usa `^A`/`^E`.

Le azioni non formano un catalogo nuovo: invocano lo **stesso** percorso di spawn dei tasti diretti. Il detail aggiunge una superficie ma nessun percorso di spawn. Le azioni sono bottoni affiancati, e non voci di un menu verticale, perché questa forma resta valida quando arriverà il supporto al mouse: un rettangolo ha già coordinate e un'area cliccabile, mentre una lista di voci andrebbe riscritta.

Il **testo** dei prompt è contenuto in `scripts/prompt-catalog`, un file dati nella stessa directory di `deck-run` che entrambi leggono a runtime: il deck lo legge per precompilare il campo, `deck-run` per comporre il comando in-tab quando viene invocato a mano. Se il testo fosse codice di uno solo dei due lati, il deck avrebbe dovuto riscriverlo per mostrarlo, e le due copie divergerebbero alla prima voce aggiunta da una parte sola. Il deck passa comunque il prompt in forma **letterale** (`--prompt`) su ogni percorso: la risoluzione (default hardcoded, riga del catalogo dati, override di progetto) avviene tutta da questo lato, e un simbolo non potrebbe più descrivere il testo risultante.

### `^S` — le azioni di spawn

La pagina è fullscreen e contiene **una riga per ogni cosa che il deck sa aprire** e quattro colonne: funzione, titolo, modello, prompt. Le ultime tre sono modificabili, e `w` scrive il blocco `spawn` di `.claude/loom-works.json`; il file viene committato, quindi la configurazione è versionata con il repo.

La pagina ha due livelli: `↑↓` scorrono la tabella e `⏎` apre sotto di essa l'area di compilazione della riga selezionata, con la stessa grammatica del detail; nell'area, `⏎` conferma la modifica in memoria e `esc` la annulla. `CANC` rimuove l'override di una riga e ripristina il default; la composizione non scrive su disco finché l'utente non preme `w`.

Le celle contengono il **template grezzo**, con i placeholder ancora presenti (`📐 {slug}`), e l'area mostra accanto l'esempio interpolato: se la cella contenesse un valore già interpolato, l'utente lo modificherebbe a partire da un esempio, e ogni modifica cancellerebbe il placeholder senza segnalarlo. Una riga con almeno un override viene marcata con `◆`.

Non tutte le celle esistono per tutte le righe, e una cella che non esiste **mostra il motivo** invece di restare vuota: la sessione semplice non fissa un `sessionId` e quindi non ha un titolo. Resume e fork non hanno alcuna riga: il loro modello e il loro effort sono ereditati dalla conversazione d'origine e non sono una preferenza.

**Il modello e l'effort di ogni riga sono quelli dell'attività corrispondente**, che il plugin loom-works dichiara in `loom-activities.json`; l'utente li modifica per tutti i progetti nella pagina dei modelli di cockpit, che aggiorna `~/.claude/loom-works/loom-works-user.json`. La pagina `^S` sceglie solo la famiglia del modello, e per la famiglia in uso conserva la versione completa. Una versione diversa e l'effort di un progetto si scrivono a mano nel blocco `spawn`, nei campi `model` ed `effort`, e la pagina li conserva. Formato e precedenza sono descritti in `docs/activity-models.md` del plugin.

Un file assente, illeggibile o con una voce errata non blocca il deck: il deck parte con i default e segnala il problema nella riga di stato, una voce alla volta.

### `loom-deck-spawn` — uno spawn chiesto da una conversazione

Il deck in esecuzione resta in ascolto su un **endpoint locale**, uno per progetto: una named pipe su Windows (`\\.\pipe\loom-deck-<id>-<hash>`) e un socket Unix su Linux (`$XDG_RUNTIME_DIR/loom-deck/loom-deck-<id>-<hash>.sock`). L'hash è calcolato sul path reale della root, quindi un secondo worktree git dello stesso repo, che ha lo stesso `id`, ottiene un indirizzo proprio. Una conversazione Claude Code richiede uno spawn con il secondo comando del pacchetto, lanciato dalla cartella del progetto:

```bash
loom-deck-spawn T12 preflight
loom-deck-spawn T14 run 1-3 --model claude-opus-5-6 --effort high --note 'primo giro'
```

Il deck esegue lo spawn con lo **stesso `spawnForTask` del tasto**: scrive il binding nel sidecar prima di aprire la tab, fissa il `--session-id`, usa titolo, modello ed effort dell'azione con l'override di progetto e accoda il perimetro eseguibile al prompt di `run`, come nel modo DLV del detail. Prima di aprire la tab il deck rifiuta una task assente da `tasks.md`, un DLV inesistente, ritirato o già chiuso, un DLV che dipende da un DLV aperto escluso dal perimetro, una task con DLV aperti senza id, e lo spawn disattivato sulla piattaforma. Il deck invia la risposta sulla stessa connessione quando `deck-run` ha annunciato la tab, e il client stampa su stdout `sessionId`, titolo e comando in-tab. Codici di uscita: `0` tab aperta, `1` rifiuto del deck o nessuna risposta, `2` errore d'uso, `3` nessun deck in ascolto sul progetto, `4` richiesta in coda.

Su Linux, prima di aprire la tab, il deck chiede a compass se la finestra in focus appartiene al progetto (metodo D-Bus `ProjectFocused`, di sola lettura): Ptyxis apre `--tab` nella sua finestra attiva, e una tab richiesta mentre l'utente lavora in un altro progetto verrebbe creata in quella finestra. Il deck non sposta mai il focus: se la finestra in focus non appartiene al progetto, il deck **mette la richiesta in coda** e risponde subito con l'uscita `4` e le righe `⏳ in coda`, `sessionId:`, `task:`, `prompt:` e `scade:`, senza la riga `titolo:`, che `deck-run` compone allo spawn. Compass mostra una notifica dello spawn in attesa con il bottone «Vai», e il deck crea la tab con il `sessionId` annunciato quando una finestra del progetto torna in focus: l'utente porta la finestra in primo piano, con il bottone o a mano. Una richiesta in coda scade dopo **30 minuti**: il deck non apre la tab, scrive una nota nella riga di stato e invia una notifica; chi ha fatto la richiesta non riceve alcun evento e conosce l'ora di scadenza dalla riga `scade:`. Se più richieste sono in coda, il deck le apre tutte al primo ritorno del focus, in ordine d'arrivo, e prima di ognuna interroga di nuovo `ProjectFocused`: se l'utente ha già lasciato il progetto, le richieste restanti tornano in attesa. La coda risiede nella memoria del deck e viene persa quando il deck termina, e il binding viene scritto nel sidecar solo allo spawn effettivo: una richiesta persa in coda non lascia tracce, e finché resta in coda la conversazione non compare nel deck sotto la sua task. Se compass espone `ProjectFocused` ma non `AwaitProjectFocus`, il deck rifiuta la richiesta (uscita `1`) con `finestra del progetto non in focus` e il motivo `compass senza AwaitProjectFocus, da aggiornare`; se l'attesa si interrompe a metà, perché compass viene spento o ricaricato, la richiesta viene annullata con una notifica, e il deck non apre mai una tab alla cieca. Quando il deck non può verificare la finestra, perché compass è assente, è precedente a `ProjectFocused` o non conosce il progetto, apre comunque la tab e la risposta contiene la riga `⚠ finestra non verificata (<perché>)`. Su Windows il controllo non viene eseguito. Il tasto `⏎` del deck non è soggetto a questo controllo.

**Il lancio di un run segue il Run Plan della task** (`docs/task-management-technical.md` §Il Run Plan del plugin): senza un perimetro eseguibile il deck lancia il run successivo, con il suo modello e il suo effort. Un perimetro riceve i valori del run a cui appartengono i suoi DLV; con run diversi vale l'effort più alto, e il deck rifiuta un perimetro i cui run hanno modelli diversi, a meno che la richiesta indichi `--model`. Un Run Plan non valido viene rifiutato con il motivo. La regola vale per `^R`, per il detail e per `loom-deck-headless`.

La skill `/loom-works:spawn-task` del plugin usa questo comando. Un secondo deck sullo stesso progetto non si mette in ascolto e lo segnala nella riga di stato; su Linux un deck terminato da un segnale lascia il file del socket, che il deck successivo riconosce e cancella all'avvio.

Il path del socket deve rientrare in 107 byte, il limite di un socket Unix: con un `$XDG_RUNTIME_DIR` più profondo il deck non si mette in ascolto, i client non effettuano la chiamata e il messaggio di errore nomina la cartella runtime troppo lunga.

### `loom-deck-close` — una chiusura chiesta da una conversazione

Sullo stesso endpoint il deck accetta anche la richiesta di chiudere una conversazione viva, inviata con il terzo comando del pacchetto:

```bash
loom-deck-close 0a1b2c3d
```

L'argomento è il `sessionId` restituito da `loom-deck-spawn`, intero o ridotto ai primi 8 o più caratteri, purché identifichi una sola conversazione viva del progetto. Il deck chiude solo una conversazione **aperta da una richiesta `loom-deck-spawn`** (allo spawn la conversazione viene marcata nel sidecar con `origin: endpoint`) e **ferma**, cioè in stato `idle` o `waiting` su una domanda o un permesso; il deck rifiuta, indicando il motivo, una conversazione al lavoro, aperta a mano o di un altro progetto, e la conversazione stessa che invia la richiesta (il client invia `$CLAUDE_CODE_SESSION_ID`). Il deck chiude la conversazione terminando il processo `claude`, e la tab si chiude da sola:

- **Linux** — il deck invia SIGHUP, il segnale della chiusura della tab, e Ptyxis chiude la tab con l'`exit-action` `close` del profilo;
- **Windows** — il deck scrive un marcatore `loom-deck-close-<pid>` nella cartella temporanea e termina `claude`; il wrapper della tab trova il marcatore ed esce con codice 0, e Windows Terminal chiude la tab con `closeOnExit` `graceful`. Dopo un crash, senza marcatore, la tab resta aperta con l'errore.

Il deck risponde quando il processo è terminato, entro 30 secondi; oltre questo limite risponde che il processo non è terminato e non ne forza la terminazione. Il transcript resta su disco e la conversazione può essere ripresa dal deck; la sua marca `live` viene ritirata durante la chiusura stessa, così il restore delle conversazioni vive non la riapre. Codici di uscita: `0` chiusa, `1` rifiuto, processo non terminato o nessuna risposta, `2` errore d'uso, `3` nessun deck in ascolto sul progetto. La skill `/loom-works:close-session` del plugin usa questo comando.

### `loom-deck-headless` — un turno di conversazione senza tab

Il quarto comando del pacchetto apre e porta avanti una conversazione su una task **senza nessuna tab**: ogni turno è un processo `claude -p` detached, che termina da solo alla fine del turno, e il turno successivo è un nuovo processo con `--resume` sullo stesso transcript. Senza tab il focus non viene mai spostato: un orchestrator usa questo comando per aprire conversazioni in momenti che l'utente non sceglie. Il comando non passa dall'endpoint: richiede che il deck sia installato, non che sia in esecuzione.

```bash
loom-deck-headless open T12 preflight          # stampa il sessionId e torna subito
loom-deck-headless status 0a1b2c3d --wait 540  # aspetta la fine del turno, fino a 540 s
loom-deck-headless reply 0a1b2c3d 'D1: A, D2: B'
loom-deck-headless reply 0a1b2c3d -            # il messaggio da stdin
loom-deck-headless open T12 preflight --context - <<'CONTESTO'
Le decisioni da cui nasce T12 stanno in T7 §Decisions D18–D23.
CONTESTO
```

- **`open`** accetta gli argomenti di `loom-deck-spawn` e apre la stessa conversazione che aprirebbe il tasto: stessa terna di catalogo con l'override di progetto, stesso titolo passato come `--name`, stesso permission mode, `LOOM_TASK` della task, binding e nota scritti nel sidecar **prima** dell'avvio del processo; la conversazione compare quindi nel deck sotto la sua task, e `⏎` la riprende in una tab. Il comando rifiuta ciò che rifiuta l'endpoint (task assente, run su una lista custom, DLV inesistenti, ritirati o già chiusi, dipendenze aperte, DLV aperti senza id) e inoltre `run` e `checkpoint` su un progetto con `permissionMode` `manual`, dove nessuno approverebbe i comandi. Con **`--context <testo>`**, o `--context -` per leggere il testo da stdin, il testo viene accodato al prompt dell'azione dopo una riga vuota: il prompt è uno slash command, e la skill del passo riceve il testo fra le sue Note utente. È il canale per dare un'istruzione al passo; `--note` resta la nota del titolo, che il passo non vede. L'opzione vale solo per `open`: `loom-deck-spawn` non la accetta.
- **`reply`** invia un messaggio a una conversazione **ferma** del progetto, nata headless o in una tab, con la task, la nota, il modello e l'effort che il deck userebbe per riprenderla. Il comando rifiuta la richiesta se la conversazione ha un processo vivo di qualunque forma, cioè una tab aperta o un turno headless in corso: due processi sullo stesso transcript non devono esistere. Con **`--orchestrator`**, come `open`, il comando scrive nel sidecar, prima dell'avvio del processo, la conversazione che risponde (`orchestratorSession`, letta dal proprio `CLAUDE_CODE_SESSION_ID`): così cockpit mostra chi gestisce la conversazione, anche dopo un passaggio di consegne. Quando l'utente scrive nella conversazione da cockpit, cockpit registra un valore vuoto nello stesso campo, e da quel momento `reply --orchestrator` viene rifiutato. Un `reply` senza `--orchestrator` non registra niente e non viene rifiutato per questo motivo.
- **`status`** riporta l'esito dell'ultimo turno in quattro classi, insieme al testo finale: `in corso` (uscita `3`), `turno chiuso` (`0`), `permesso negato` (`4`, con gli strumenti negati: per approvarli si riprende la conversazione in una tab), `errore` (`1`: errore dell'API, o processo terminato senza esito, con la coda dello stderr). Il testo, non il comando, indica se un turno chiuso è una domanda o una fine. Un rifiuto non produce la classe `permesso negato` quando Claude Code ha chiesto di ripetere la chiamata identica e il transcript mostra che la ripetizione, con lo stesso strumento e lo stesso input esclusa la descrizione, è stata autorizzata, anche se il comando è poi terminato con un errore. `status` elenca questi rifiuti in una sezione propria, e `--json` li riporta in `outcome.result.retriedDenials`. Senza questa prova il rifiuto resta in `outcome.result.denials`. Quando un lavoro in background riapre il turno, `claude` produce più risposte: `status` stampa quelle precedenti in una sezione propria, prima di `testo finale:`, e `--json` le riporta in `outcome.result.earlierTexts`. Il field `outcome.result.text` contiene sempre e solo l'ultima risposta, e una riga di stato va cercata lì, perché quella di una risposta precedente può essere superata.

Il turno viene eseguito con `--permission-prompts none`: un permesso che richiederebbe approvazione viene negato, e il turno prosegue e lo riporta nell'esito invece di restare bloccato. L'ambiente del turno è quello di chi lancia il comando, **meno** `PTYXIS_PROFILE` (gli hook di stato di una headless cambierebbero lo stato del progetto in compass, e il suo `end` cancellerebbe l'`ask` di una tab vera), `LOOM_TASK` e `PROJECT_ROOT` di chi lancia il comando, e le dodici variabili con cui una conversazione Claude Code marca i processi lanciati dalla propria Bash (effort, canale dei messaggi, Remote Control, `CLAUDE_CODE_CHILD_SESSION`): una headless è una conversazione dell'utente come una tab, non una child dell'orchestrator.

Lo stato viene salvato in `.claude/loom/headless/`, accanto al sidecar: per ogni conversazione, lo stato dell'ultimo turno (`<sessionId>.json`, con il pid), l'evento `result` scritto da `claude` (`<sessionId>.out.json`) e il suo stderr (`<sessionId>.err`), riscritti a ogni turno. Un turno in corso viene interrotto con `kill <pid>`, e `status` lo riporta come errore. Codici di uscita di `open` e `reply`: `0` turno avviato, `1` rifiuto, `2` errore d'uso.

### `f` — forkare una conversazione

Il fork crea un ramo della sessione selezionata: il comando `claude --resume <origine> --fork-session` crea un **sessionId nuovo** con una copia del transcript e lascia intatta l'origine. Il fork permette di ripartire da un certo stato senza perdere il ramo originale. Poiché i due id sono distinti, due processi non scrivono mai lo stesso file (il vincolo *single-writer* dello store di Claude Code).

Il deck genera il nuovo id e lo fissa con `--session-id` per due ragioni:

- il ramo **eredita la task** dell'origine (senza un id noto in anticipo, il fork di una sessione scoped comparirebbe come spot);
- il **lineage** viene registrato nel sidecar `.claude/loom/session-tasks.jsonl`, nel campo `forkOf`. Il campo è necessario perché il transcript del fork **non nomina** in nessun punto la sessione d'origine: il transcript è una copia letterale, con gli stessi uuid dei messaggi, e `parentUuid` collega i messaggi all'interno di un transcript, non le sessioni fra loro. Senza quel record un ramo comparirebbe come una riga gemella dell'originale, di cui eredita anche il titolo.

Un ramo è riconoscibile dal marker `⑂` nella lista e dalla riga `⑂ da <id>` nel pannello di dettaglio, e la sua tab di Ptyxis ha il titolo `<label> · <task> · fork`.

> **Nota di migrazione (0.6.0)**: il tasto per creare una task passa da `c` a **`C`**,
> e le voci `codium`/`idea` non hanno più una lettera dedicata (prima erano `C`/`I`
> hardcoded): ora sono voci `launch` del file di config, selezionabili per indice `1`…`9`.

### `^F` — cercare dentro le conversazioni

Il navigator trova una conversazione in base ai **metadati** (titolo, data, turni), mentre `^F` la trova in base al **contenuto**: «l'IA me l'ha detto 150k di testo fa, ricordo mezza parola». Claude Code non offre una ricerca dentro la conversazione, ma i transcript sono tutti su disco e il deck li legge già.

La ricerca ha due campi, e il tasto `tab` sposta il cursore dall'uno all'altro:

- **hash** — il prefisso del `sessionId` (bastano gli 8 caratteri della statusline) limita la ricerca a una conversazione. Con il campo vuoto la ricerca copre **tutte** le conversazioni del progetto.
- **chiave** — il termine cercato. La ricerca è **eager**: i risultati vengono aggiornati a ogni carattere digitato, a partire dal terzo.

I sei toggle usano tutti `CTRL`, perché i campi di testo ricevono le lettere senza modificatori. Lo stato di ogni toggle è indicato da `[x]`/`[ ]` e non solo dal colore:

| Tasto | Toggle | Default |
|---|---|---|
| `^R` | la chiave è una **regex** invece di un testo letterale | off |
| `^A` | **case-sensitive** | off |
| `^W` | solo **parole intere** | off |
| `^B` | cerca nel testo **dell'IA** | **on** |
| `^T` | cerca nei **tool** (`tool_use` / `tool_result`) | off |
| `^U` | cerca nei prompt **umani** | off |

Non esiste un toggle *thinking*: i blocchi di thinking vengono salvati **senza testo** (il transcript contiene solo la firma crittografica), quindi la casella non produrrebbe mai alcun risultato.

Con il campo hash vuoto la lista è **raggruppata per conversazione**, e l'effetto di `⏎` dipende dalla riga selezionata: su una riga di conversazione `⏎` **riprende** la sessione, come dal pane Sessions, e su una riga di occorrenza apre il **reader**. La selezione iniziale cade sulla prima *occorrenza* e non sulla riga di gruppo, che è un placeholder di navigazione: le frecce la raggiungono, ma non è una destinazione.

L'estratto attorno al match **si allarga col terminale**: a 190 colonne mostra circa 170 caratteri di contesto, invece dei 50 di un valore fisso, e il contesto è proprio la ragione per cui si legge la riga invece di aprire il reader.

Sotto la lista, un **pannello di anteprima** mostra il contesto attorno all'occorrenza selezionata e si aggiorna quando la selezione si sposta con le frecce. Il pannello occupa solo le righe che la lista non usa: con pochi risultati riempie il terminale, mentre con molti risultati sparisce e la lista riprende quelle righe. Quando c'è molto da scorrere la priorità è vedere più occorrenze, e il contesto è il premio per una ricerca già ristretta.

Il reader mostra il messaggio intero e si apre già **posizionato sull'occorrenza**, con il match evidenziato: `↑↓` scorre di una riga, `PgUp`/`PgDn` di una pagina, `g`/`G` salta all'inizio o alla fine, ed `esc` torna alla lista senza perdere query, toggle e selezione. (I salti all'inizio e alla fine usano due lettere e non `Home`/`End` perché Ink non espone quei due tasti, che arrivano indistinguibili da qualunque tasto sconosciuto.)

I toggle e la query sono **volatili**: restano dopo la chiusura del modale ma si perdono al riavvio del deck, e la composizione di una ricerca non scrive nulla su disco.

**Come fa a essere istantanea.** I corpi dei messaggi restano in RAM nella cache indicizzata per mtime che il deck usa già per la lista delle sessioni: quei file venivano comunque deserializzati per ricavare turni e titoli, e i corpi venivano scartati. Conservare i corpi non aggiunge I/O ma aggiunge memoria, e ne aggiunge poca, perché l'85% di un JSONL è overhead (misura su un progetto reale: 57 MB su disco contengono 9,8 MB di testo ricercabile). Una ricerca nei corpi richiede da 1 a 9 ms, mentre un prefiltro `grep` sugli stessi file ne richiederebbe 26, perché rileggerebbe l'intero volume a ogni tasto premuto.

### `^U` — il gitlink dei submodule

In un progetto **cappello**, cioè un repo che aggrega altri repo come submodule, ogni membro è fissato a un commit preciso. Quando un membro avanza, per esempio con un commit nel deck o nel plugin, quel puntatore resta indietro finché qualcuno non esegue il bump, e il bump dipende dalla memoria di chi committa. Il deck rende visibile il ritardo e associa il bump a un tasto.

L'indicatore compare alla fine della riga della legenda:

```
gitlink 2
```

| Corpo | Significato |
|---|---|
| _(assente)_ | il progetto non ha `.gitmodules`: il deck non avvia timer né processi e non occupa colonne |
| `missing` | il risultato della prima misura non è ancora arrivato |
| `?` | il plugin loom-works non è installato su questa macchina, oppure lo script è terminato con un errore |
| `n/d` | su Windows, la bash di Git non è stata trovata: il deck non avvia timer, e `^U` indica la causa |
| `ok` | ogni membro coincide con il proprio gitlink |
| `2` | due membri hanno il checkout diverso dal gitlink |
| `⚠` in coda | l'ultimo bump è fallito, **oppure** un membro richiede un'operazione che il bump non esegue |

Il numero conta solo i membri che un bump può allineare. Un submodule non inizializzato o in conflitto di merge viene escluso dal conteggio e segnalato dal glifo: includerlo produrrebbe un contatore che il tasto non riporta mai a zero, e un contatore del genere viene presto ignorato.

**`^U` esegue il bump** senza chiedere conferma: il commit è locale e viene annullato da un `git reset` che non modifica alcun remote. Il deck non esegue il push del cappello, che resta affidato al flusso di lavoro normale, perché un gitlink pushato per errore si trova già nella copia di chiunque abbia eseguito il pull.

Il deck **non classifica da sé**: avvia lo script `bump-gitlink.sh` del plugin, con `--dry-run` per la misura e senza opzioni per il bump, e mostra il TSV prodotto dallo script. Nessuna sessione Claude fa da intermediario: il deck usa un `execFile` con esito sincrono. Lo stesso script può essere lanciato a mano da shell, e contiene le due guardie che rendono sicuro il bump:

- **il verso** — `git submodule status` marca con `+` un checkout diverso dal gitlink **in entrambi i versi**, senza distinguerli. In un cappello aggiornato con un pull ma senza `git submodule update`, il checkout è più vecchio del gitlink e porta lo stesso `+`: un bump fisserebbe il cappello a un commit precedente. Quel membro viene saltato, e la riga di stato indica `git submodule update`.
- **il remote** — il cappello può fissare solo commit già raggiungibili dal remote del membro. Un gitlink che punta a un commit locale produce un cappello che si può clonare ma non ricostruire, e chi introduce il difetto non lo vede, perché nella sua copia quel commit esiste. Quel membro viene saltato, e la riga di stato indica `git -C <membro> push`.

Dopo il tasto, la riga di stato riporta **un esito per membro** e non un totale: nel caso misto, con un membro pushato e uno no, un riassunto direbbe «1 bumpato» e ometterebbe proprio il comando che sblocca l'altro membro.

Ogni 30 secondi il deck calcola dal filesystem, senza lanciare processi, una **firma** dei dati che il dry-run legge: `.gitmodules`, HEAD, ref e indice del cappello, HEAD e remote-tracking ref di ogni membro. Lo script viene lanciato solo quando la firma cambia, subito dopo un bump e comunque ogni 10 minuti, per coprire i cambiamenti che la firma non rileva. Il `--dry-run` non accede alla rete: il `fetch` che precede la guardia sul remote viene eseguito solo durante il bump, quindi il contatore può segnalare come «bumpabile» un commit che il bump poi salta perché è sparito dal remote. La guardia protegge l'azione, e un contatore non è un'autorizzazione.

## Vista: filtri e ordinamenti

La lista è una **vista** sulla `tasks.md`: la vista viene filtrata e ordinata senza modificare il file.

**`S` — sort chain.** La grammatica è libera: la *sequenza* di tasti **è** la catena di
ordinamento. Ogni tasto porta ciclicamente la propria chiave fra `asc → desc → fuori dalla catena`,
e una chiave rimossa e poi premuta di nuovo torna in fondo alla catena.

```
p  priorità     s  stato     i  id
```

A partire da una catena vuota, la sequenza `ppi` produce `[pri ↓, id ↑]`. Il ciclo parte
sempre **dallo stato corrente**, che il modale mostra in tempo reale durante la digitazione.

La catena ordina **solo la vista `Tasks`**, la prima dell'header, che è anche l'unica
vista a raggruppare un cappello con le sue child. Le viste `nascoste` e `archiviabili`
sono liste piatte ordinate per **id discendente** (`T250` prima di `T249`), qualunque sia
la catena: mostrano cosa un filtro nasconde o cosa può essere archiviato, e per questo
scopo l'ordine per id è sufficiente.

Sull'**id** il confronto è numerico e non lessicografico (`T9` prima di `T10`), e i due prefissi formano blocchi distinti, con le `D` dopo le `T`: il contratto loom tiene separati i counter `T` e `D`, quindi `T01` e `D01` non sono confrontabili solo come numeri. A parità su tutte le chiavi l'ordine è sempre deciso dall'`id` (confronto **numerico**: `T9`
prima di `T10`), quindi l'ordine è deterministico e non cambia mai fra un refresh e l'altro.

**`F` — filtri.** Il modale offre un toggle per ogni priorità e per ogni stato, e i toggle si combinano in AND.
`↑↓` cambia riga, `←→` scorre i valori e `spazio` mostra o nasconde il valore.

In entrambi i modali la lista si aggiorna **dal vivo**. `⏎` conferma, mentre `esc` ripristina la vista com'era all'apertura del modale.

Con un filtro attivo, l'header indica sempre quante task il filtro nasconde (`Tasks (9/25) · 16 nascoste`): il deck non presenta mai come completa una lista filtrata.

**Persistenza.** La vista non viene salvata automaticamente, quindi le prove non modificano nulla. Il tasto `w` scrive la vista in `.claude/loom/deck-view.json`, un file locale alla macchina da escludere da git,
e la vista viene ripristinata al riavvio. Se il file manca o è corrotto, il deck usa i default puliti.

## L'header è un selettore di vista

Ogni segmento dell'header nomina un sottoinsieme che il deck sa già calcolare. Il tasto `tab` rende quel sottoinsieme **raggiungibile**: la voce attiva viene evidenziata in video inverso e la lista sottostante mostra quel sottoinsieme.

```
Tasks (20/78) · 58 nascoste · 23 archiviabili · ↑7 · ↓9
Sessions · tutte (317) · ●2 vive · 📌4 · +213 più vecchie · ↑7 · ↓9
```

| Pane | Viste |
|---|---|
| Tasks | `Tasks (n/N)` (filtri applicati) · `N nascoste` (il complemento esatto di quei filtri) · `N archiviabili` (Done oltre `archivableDays`, cieca ai filtri) |
| Sessions | `{parent} (N)` · `●N vive` · `📌N` · `+N più vecchie` (le contestuali che il cap `maxContext` tronca) |

- **Il catalogo è fisso**, anche quando il contatore vale 0: in quel caso la voce viene mostrata dim. Un catalogo che si accorcia sposta le voci sotto le dita dell'utente, e la vista corrente può sparire mentre l'utente la guarda, per esempio quando rimuove un filtro mentre si trova su `nascoste`.
- **`↑N` `↓N` non sono viste**: contano gli elementi che l'altezza del terminale lascia fuori dalla finestra, cioè indicano una posizione e non un insieme. Restano in coda e non sono selezionabili.
- **Due assi ortogonali**: il pane delle task seleziona il *parent* delle conversazioni (`≡ tutte` / `○ spot` / una task), e l'header seleziona *quale sottoinsieme* di quel parent mostrare. Il cambio di parent non azzera la vista, che viene ricalcolata dentro il nuovo parent.
- **`F` è inerte fuori dalla vista `Tasks`** e il deck lo segnala con una nota: su `nascoste` riapplicare i filtri non ha senso, e `archiviabili` è cieca ai filtri per scelta.
- **`S` è inerte fuori dalla vista `Tasks`** e il deck lo segnala con una nota, come per `F`: `nascoste` e `archiviabili` ordinano per id↓ e ignorano la catena, quindi modificarla da lì sposterebbe righe che l'utente non sta guardando. Su queste due viste la riga `sort:` mostra `id↓`, cioè l'ordine visibile a schermo.
- **La vista è volatile**: non viene salvata in `deck-view.json`, e il deck si riapre sempre sulla voce 1. Un filtro salvato è stato scelto dall'utente, mentre una vista non-default riaperta a freddo verrebbe scambiata per la lista intera.
- **Cambiare vista riporta la selezione in cima**, righe meta comprese: il deck non applica alcuna regola di mantenimento e non tenta di ritrovare l'elemento selezionato in precedenza.
- Su un terminale stretto il budget di larghezza **assegna lo spazio prima alla voce attiva**: sparisce un contatore, mai la voce che indica dove si trova l'utente.

## Installazione

```bash
npm install -g @lamemind/loom-deck   # comandi globali `loom-deck`, `loom-deck-spawn`, `loom-deck-close`, `loom-deck-headless`
# oppure senza install permanente:
npx @lamemind/loom-deck
```

## Requisiti runtime

- **Node.js ≥ 18** (dichiarato in `engines`).
- **[Ptyxis](https://gitlab.gnome.org/chergert/ptyxis)** (terminale GNOME), su Linux: è una **dipendenza di runtime, che npm non può risolvere**. Per lo spawn di una tab, `scripts/deck-run` invoca il binario `ptyxis`: l'**installazione riesce anche senza Ptyxis**, ma il comando fallisce al momento dello spawn. Il fallimento è gestito: l'handler `error` mantiene attiva la TUI, che mostra la nota. Senza una GUI GNOME con Ptyxis installato, il deck permette di navigare le task ma **non apre sessioni**.
- **[Claude Code](https://claude.com/claude-code)** nel `PATH`: la tab creata dallo spawn avvia `claude`.
- **`notify-send`**, su Linux, facoltativo: mostra in una notifica l'esito di una voce `launch` con `capture` e lo spawn richiesto da una conversazione e messo in coda. Se il binario manca, non succede **niente**: nessuna riga e nessun messaggio. L'assenza di un binario è una proprietà stabile della macchina, e segnalarla a ogni esito produrrebbe un rumore ripetuto su una funzione accessoria.

### Su Windows

Le tab vengono aperte in **Windows Terminal** (`wt.exe`, l'alias d'esecuzione che l'installazione dallo Store inserisce nel `PATH`), nella finestra usata per ultima: `wt.exe -w 0 new-tab -p loom-deck -d <root> --title <titolo> --suppressApplicationTitle -- <node> <dist/tab-wrapper.js>`. L'argv di `claude` (nome, flag e prompt) non compare su quella riga: viene passato come JSON nella variabile `LOOM_DECK_TAB_ARGV`, che la tab eredita dal processo che lancia `wt.exe`, e il wrapper lo passa a `claude` senza shell. Il prompt quindi non attraversa né il parser di `wt`, che interpreta `;` come separatore di sottocomandi in qualunque argomento, né cmd o PowerShell.

Le tab usano il profilo di Windows Terminal **`loom-deck`**, uno solo per tutti i progetti. Il deck non crea il profilo e non scrive `settings.json`: il profilo va aggiunto a mano in `%LOCALAPPDATA%\Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\settings.json`, sotto `profiles.list`, nascosto dal menu. Il profilo contiene solo le impostazioni che i flag di `wt` non possono esprimere; titolo, cartella e comando vengono passati dal deck e prevalgono su quelli del profilo:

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

`colorScheme` fissa i colori di tutte le tab del deck: il valore è il nome di uno schema predefinito di Windows Terminal o di uno schema dichiarato sotto `schemes` nello stesso `settings.json`. `commandline` è la shell aperta dal tasto `t`; nelle conversazioni il comando del deck la sostituisce. `closeOnExit` determina cosa resta della tab quando `claude` termina (il wrapper termina con l'exit code di `claude`). Senza il profilo la tab si apre comunque, con il profilo di default. Il nome del profilo si cambia con `LOOM_DECK_WT_PROFILE` (se la variabile è vuota, il deck non passa `-p`).

La tab eredita tutto l'env del deck, tranne i marker che una sessione Claude Code inietta nei processi child (`CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, …): con quei marker, una conversazione aperta da un deck lanciato dentro Claude Code non salverebbe il transcript. Se `CLAUDE_CODE_GIT_BASH_PATH` manca, il deck la aggiunge: con il `PATH` di Git Bash, `claude` eseguirebbe gli hook del plugin in PowerShell, e la task non arriverebbe nel contesto.

Gli script `.sh` del plugin (oggi `bump-gitlink.sh`, usato dall'indicatore del gitlink e da `^U`) vengono eseguiti con il bash di Git for Windows, che il deck trova in `CLAUDE_CODE_GIT_BASH_PATH` oppure risalendo da ogni `git.exe` del `PATH` fino a `bin\bash.exe`; il deck non usa mai il `bash` del `PATH`, che può essere il lanciatore di WSL. Senza quel bash l'indicatore mostra `gitlink n/d`, e `^U` risponde `bump del gitlink n/d su Windows: bash di Git non trovato`. Un run dura secondi e non centesimi di secondo, perché ogni sottoprocesso di Git Bash costa circa 150 ms: il run viene eseguito in un processo child, e il deck resta reattivo. Se i repo non cambiano, la firma non cambia e il run parte solo ogni 10 minuti.

Le voci `launch` di `.claude/loom-works.json` contengono il comando di Linux in `command` e quello di Windows in `windows`, e almeno uno dei due è presente: il file è committato e viene usato su entrambe le macchine. Su Windows il deck esegue `windows` nello stesso bash di Git, con `bash -lc`, quindi il comando si scrive nella sintassi di Linux (`code .`, `explorer .`, `git pull --ff-only`) e il suo exit code vale per `capture` e `noOutcome` come su Linux. Il bash viene avviato da un processo `node` detached: il comando sopravvive alla chiusura del deck, e i programmi console che lancia, come `git`, non aprono finestre. Una voce senza il comando della piattaforma resta nella riga launch e nella pagina `^L` con il marcatore `n/d`, e la sua cifra risponde `<label> n/d su Windows: manca il campo windows`; il deck la salta allo startup e alla scadenza, e all'apertura una nota elenca le voci saltate. Lo stesso vale su Linux per una voce che contiene solo `windows`. Senza il bash di Git le voci rispondono `voci launch n/d su Windows: bash di Git non trovato`.

Su Windows il resume di una conversazione e il restore (`^T`) restano disattivati, con un avviso, finché il deck non sa quali conversazioni sono vive: senza quell'informazione un resume può riaprire una conversazione già aperta in un'altra tab. Il fork resta attivo, perché apre un transcript nuovo.

## Uso (spike ①)

```bash
# dalla project dir con un tasks.md
scripts/deck-run T18
scripts/deck-run T18 --prompt-kind none|recap|preflight|run|checkpoint
scripts/deck-run T18 --prompt 'testo letterale del prompt'
```

Lo script apre una tab Ptyxis nella finestra attiva con `LOOM_TASK=T18 claude 'recap stato task T18'`. Il prompt iniziale è il terzo asse dello spawn, ortogonale al binding della task (`<TaskID>` vs `--no-task`) e alla continuità (sessione nuova vs `--resume`/`--fork`): senza flag il prompt resta `recap`, e `none` apre la sessione bound **senza** alcun prompt. `LOOM_DECK_ENTER_PROMPT` (placeholder `{TASK}`) resta un override che prevale sul kind, tranne su `none`, che richiede esplicitamente di non avere un prompt.

I testi del catalogo si trovano in `scripts/prompt-catalog` (formato `kind<TAB>template`, `{TASK}` interpolato) e non dentro lo script, perché li legge anche il deck per mostrare nel detail il prompt prima dello spawn. `--prompt` passa invece un testo **letterale** ed è esclusivo con `--prompt-kind`: le due opzioni esprimono la stessa cosa in due modi, e accettarle insieme richiederebbe di stabilire quale prevale. Lo script quota il testo per la shell nella tab, apici singoli compresi: è l'unico ingresso di testo libero in una riga che una shell interpreta.

La tab riceve anche `PTYXIS_PROFILE`, forzata sull'`id` del progetto letto da `.claude/loom-works.json`: è la chiave con cui loom-compass associa a un progetto lo stato annunciato dagli hook (running/ask/done). Il nome della variabile è storico e non contiene l'UUID di un profilo Ptyxis. Una tab `ptyxis --tab` senza la variabile porterebbe l'UUID del profilo di default, e l'annuncio verrebbe registrato su una chiave che nessun progetto dichiara: il badge resterebbe fermo, senza alcun errore visibile. Un `id` che non corrisponde a `^[A-Za-z0-9_-]+$` viene scartato con un avviso su stderr, perché il valore entra in una riga che una shell interpreta. La variabile si sovrascrive o si disattiva con `LOOM_DECK_STATE_PROFILE` (se è impostata a vuoto, nessuno stato viene annunciato); se il progetto non ha il file di config, non viene aggiunto alcun prefisso.

## Sviluppo (TUI Ink)

```bash
npm install
npm run dev      # tsx src/cli.tsx — lista tasks.md reale, ↑↓ naviga · ⏎ detail · ^K/^P/^R spawn · ^C chiude
npm run build    # tsc → dist/
npm test         # node:test sul core vista (src/view.ts), senza Ink né terminale
```

Il core di filtri e ordinamenti (`src/view.ts`) è **puro**: non importa nulla da Ink o da React e non esegue I/O. Per questo è testabile con `node:test` su array fixture, mentre la TUI resta un guscio sottile che lo usa.

Il deck legge la lista delle task da `$PWD/tasks/0-tasks.md`, con i task file in `$PWD/tasks/`, quando quel file esiste; altrimenti la legge da `$PWD/docs/tasks.md`, con i task file in `$PWD/docs/tasks/`. È la stessa cascata del plugin, e la sede non è configurabile. Il deck risolve la sede all'avvio: un deck aperto prima che le task venissero spostate in `tasks/` resta sulla sede vecchia fino al riavvio.

La lista si **auto-aggiorna** quando `tasks.md` cambia su disco (poll su `mtime`, ~1.5s): se un'altra sessione crea una task o ne esegue il checkpoint, il deck mostra la modifica senza riavvio.

## Licenza

MIT © 2026 lamemind
