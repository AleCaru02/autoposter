# Post Automatici

Piattaforma personale per la gestione automatizzata dei contenuti social di più attività indipendenti.

## Fonte di verità

Il branch `main` di questo repository è la fonte unica del codice di Post Automatici.

Flusso obbligatorio:

`GitHub main -> build verificata -> Vercel`

Runtime canonico: Vercel (`post-automatici-canonical`). Il Cloudflare Worker resta solo come fallback con scheduler disattivato (`WORKER_SCHEDULER_ENABLED=false`).

Lovable viene usato come editor/prototipatore collegato a questo repository; nessuna copia parallela deve diventare sorgente di produzione.

## Fase corrente

Prima priorità: versione personale stabile per Alessandro.

Fuori scope fino al completamento della versione personale:
- landing commerciale;
- pagamenti;
- piani SaaS;
- clienti esterni;
- multiutente commerciale.

## Requisiti fondamentali

- profili/attività illimitati e isolati;
- analisi sito pagina per pagina;
- generazione testi con OpenAI;
- immagini esclusivamente tramite modello OpenAI Images previsto dal progetto;
- Instagram, Facebook, LinkedIn e Google Business Profile;
- post, caroselli, storie e formati supportati progressivamente dalle API;
- frequenza configurabile per profilo;
- metriche reali, mai simulate in modalità reale;
- apprendimento basato su metriche reali;
- funzioni non collegate mostrate come non disponibili/da configurare;
- QA prioritario su iPhone e poi desktop.

## Sviluppo

Metodo: problema -> correzione -> verifica -> PASS -> problema successivo.

```bash
npm install
npm run dev
npm run build
```

Le variabili richieste sono documentate in `.env.example`. Non committare secret.

## Reel sul computer

In Reel Studio scegli **Sul computer · 0 € di API**, seleziona un contenuto e scarica il brief JSON. Il brief contiene il testo sorgente, le indicazioni editoriali e il brand dell’attività selezionata.

Con Ollama e `qwen3:8b` in locale, Python, FFmpeg e i file Kokoro `kokoro-v1.0.int8.onnx` e `voices-v1.0.bin`, avvia:

```powershell
npm run reel:locale -- "./autoposter-reel.json" "./reel-output"
```

Il generatore usa la voce italiana `if_sara` e crea sul PC un MP4 verticale, la copertina e il rapporto di verifica. La cartella predefinita per Kokoro è `%LOCALAPPDATA%/AutoposterLocal/kokoro`. Imposta `AUTOPOSTER_KOKORO_DIR` per usarne un’altra. Servono `kokoro-onnx`, NumPy ed `espeakng-loader` nella Python locale o nella sottocartella `libs`.

La modalità predefinita anima scene 3D con Blender 4.5 LTS sul computer. Imposta `AUTOPOSTER_BLENDER` se Blender è installato in un percorso personalizzato. `--rimonta=<cartella>` riutilizza il copione e la traccia Sara di una generazione precedente. `--solo-voce` genera soltanto il parlato. `--cinematografico` richiede il ComfyUI locale in ascolto su `127.0.0.1:8188` e i pesi Wan 2.1 T2V 1.3B BF16, UMT5 XXL FP8 e Wan VAE. I file si rivedono sul computer.
