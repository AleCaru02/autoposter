# Riferimenti per i Reel di Autoposter

Analisi di quattro video verticali ricevuti il 4 dicembre 2026. Sono riferimenti di regia. I file originali restano nella cartella locale `%LOCALAPPDATA%/Autoposter/riferimenti-reel/2026-12-04`. Per i Reel si producono assets originali e si usa la voce italiana configurata per il progetto.

| Esempio | Cosa funziona | Cosa trasferire |
|---|---|---|
| 01 · 37 s | Demo di prodotto. Clic, conferme e cambio di stato su schede scure. La voce francese scandisce i passaggi. | Aprire sull’azione e mostrare subito la risposta dell’interfaccia. Far ricomparire colori, icone e componenti tra le scene. |
| 02 · 71 s | Cartone con personaggi ricorrenti. Due opzioni affiancate, una terza soluzione e un grafico finale. Voce italiana. | Rendere il confronto leggibile in parallelo. Animare il gesto e mostrarne la conseguenza usando gli stessi personaggi e oggetti. |
| 03 · 35 s | Omini, percorsi, porte e grafici animati con il ritmo della musica. La trascrizione locale rileva musica. | Usare simboli semplici e tracce disegnate per far capire un processo anche a volume spento. Nei Reel del progetto resta la narrazione italiana. |
| 04 · 70 s | Infografica animata ad alto contrasto. Cifre, barre, icone e scelte si rivelano in sequenza mentre la voce italiana spiega il calcolo. | Durante una spiegazione, costruire un singolo dato o passaggio alla volta. Usare testi editabili e verificare ogni cifra rispetto alla fonte. |

Tutti i video sono H.264 verticali a 30 fps. Elementi come schede, cursori, contatori, icone e testo sembrano compositati su livelli separati. La struttura è riproducibile con grafica vettoriale, keyframe e montaggio su timeline. I metadati dei file ricevuti non identificano il software originale né la provenienza delle voci. Il terzo esempio ha un livello molto più alto degli altri (-8,1 LUFS integrati contro circa -14/-15 LUFS). In Autoposter il parlato è normalizzato intorno a -14 LUFS e resta in primo piano.

## Regole creative

1. Partire dal piano editoriale e dal contenuto scelto. Conservare scopo, tono e invito all’azione del profilo. Usare colori, nome e stile del brand quando pertinenti.
2. Mantenere la stessa direzione nei Reel del profilo. Il Brand Kit può indicare cartone, interfaccia o infografica. In assenza di una scelta esplicita, il progetto usa il cartone 2D.
3. Aprire entro due secondi con una domanda o un contrasto visibile. Ogni scena mostra cosa cambia e perché. Far coincidere il dettaglio rivelato con la battuta che lo spiega. Mantenere leggibile il risultato prima dello stacco.
4. Disegnare testi e sottotitoli durante il montaggio. Usare accenti brevi, verificare i numeri alla fonte e controllare che le interfacce illustrate non promettano funzioni inesistenti. Conservare margini per i controlli social.
5. Parlare in italiano naturale, con enfasi sulle parole chiave e pause legate al senso. Tenere eventuali effetti in secondo piano. Durata editoriale ordinaria di 30–60 secondi, entro il limite della modalità scelta. Il profilo WaveSpeed economico monta 30 secondi.
6. In Revisione controllare il Reel con e senza audio. Controllare orientamento e integrità degli oggetti, raccordi, leggibilità sul telefono, pronuncia, stacchi e rispetto dell’identità del profilo.

## Grafica animata online

OpenAI produce il copione, le etichette delle scene e la voce. Le interpolazioni Remotion animano le forme vettoriali sul worker di Autoposter. Resvg e FFmpeg compongono il file. Il confronto opzionale sintetizza Sara dallo stesso testo nel worker, usando Kokoro 82M e la fonetica italiana eSpeak NG. Le richieste ai servizi a pagamento si limitano a OpenAI. Il worker usa le quote di calcolo e spazio di Vercel.

I limiti Reel degli abbonamenti si applicano prima del copione e della voce. Il costo in Revisione è espresso in USD e comprende il consumo misurato del copione e la stima documentata della voce. Il limite prima di avviare un Reel è 0,21 USD.

La [licenza gratuita Remotion](https://www.remotion.dev/docs/license/faq) include l’automazione commerciale per un operatore individuale o un team idoneo fino a tre persone. Il modello Kokoro è distribuito con [licenza Apache 2.0](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX), il componente eSpeak NG è [GPL-3.0](https://github.com/echogarden-project/espeak-ng-emscripten) ed è usato nel worker.
