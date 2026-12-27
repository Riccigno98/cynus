# Cynus Companion

Web app (PWA) per iPhone che si collega al robot **Manya Cynus** via Bluetooth e offre:

- **Avversari umani** — 10 personaggi (400–2250) che giocano come persone: aperture proprie, errori realistici, tempi di riflessione naturali, abbandonano le partite perse.
- **L'allievo** — un'IA che parte da principiante e impara partita dopo partita: analizza i propri errori, ricorda le posizioni e le aperture viste, tiene un diario.
- **Lichess** — partite con persone reali, bot Maia (umani) o Stockfish di Lichess, tramite la Board API ufficiale. Tu muovi sulla scacchiera, il robot muove per l'avversario.

## Giocatori e livello

- Più giocatori sullo stesso telefono (tocca l'iniziale in alto a destra nella home): ognuno ha livello, partite, allievo e account Lichess suoi.
- Il livello si aggiorna dopo ogni partita offline con almeno 5 mosse per parte (sistema Glicko: si muove molto all'inizio, poi si stabilizza). Dopo la partita viene calcolata anche la precisione delle mosse.
- Con "Adatta al mio livello" gli avversari mantengono il loro stile ma giocano alla tua forza.

## Riconoscimento dei pezzi

- Ogni lettura della scacchiera è fatta 2–3 volte e confrontata; una casa vista occupata anche una sola volta non viene mai considerata vuota.
- Se la telecamera continua a leggere male una casa (es. cavallo in b8), l'app lo propone ("b8 è un cavallo nero?") o si tocca la casa per correggere; la correzione vale finché quel pezzo non si sposta.
- Le due donne di riserva per la promozione stanno sui cerchi Q e B fuori dalla scacchiera e non vengono mai contate.

## Requisiti

- Robot Cynus con firmware **1.4.2 o successivo** (protocollo BLE v3.9).
- Su iPhone: il browser **[Bluefy](https://apps.apple.com/app/id1492822055)** (gratuito). Safari e Chrome per iOS non supportano Web Bluetooth.
- L'app deve essere servita in **HTTPS** (es. GitHub Pages, Netlify, Cloudflare Pages).

## Pubblicazione

La cartella è un sito statico: nessuna build. Copia il contenuto su un hosting HTTPS.
Escludi i file `._*` che macOS crea sui dischi esterni. A ogni aggiornamento aumenta `VERSION` in `sw.js`.

## Test

```
node tests/run.mjs          # logica: rilevamento mosse, protocollo, libro aperture, motore, allievo
node tests/run.mjs --sim    # partite simulate tra livelli (lento)
node tests/e2e.mjs <percorso puppeteer-core> <cartella screenshot>            # app nel browser con robot simulato
LICHESS=1 node tests/e2e.mjs <percorso puppeteer-core> <cartella screenshot>  # flusso Lichess simulato
```

## Struttura

| File | Ruolo |
|---|---|
| `js/ble.js` | Trasporto BLE (servizio 0xFFF0, caratteristica 0xFFF1, righe ASCII) |
| `js/cynus.js` | Comandi del robot (protocollo v3.9) |
| `js/game.js` | Sessione di gioco: turni, orologi, riconoscimento mosse, Lichess |
| `js/human.js`, `js/personas.js`, `js/book.js` | Modello di gioco umano |
| `js/pupil.js` | IA che impara |
| `js/lichess.js` | Board API di Lichess (OAuth PKCE) |
| `js/engine.js` | Stockfish 17.1 WASM |

Licenze: Stockfish GPLv3, chess.js BSD-2, pezzi "cburnett" CC BY-SA 3.0.
App non ufficiale, non affiliata a Manya, Lichess o Chess.com.
