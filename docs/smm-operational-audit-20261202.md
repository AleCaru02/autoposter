# Audit operativo del social media manager · 2 dicembre 2026

## Aggiornamento operativo del 2 dicembre

- La sessione reale del titolare ha confermato il login Google. Ho riconvalidato Instagram, Facebook e LinkedIn, poi rinnovato il consenso Google Business Profile e riselezionato la stessa sede. Google ha confermato la lettura dei post e l’accesso alla Performance API. Le metriche personali LinkedIn richiedono l’autorizzazione del provider.
- Nella schermata Analytics di produzione sono visibili metriche storiche dei post con acquisizioni dello stesso giorno. Il contatore del cron di pubblicazione riguarda i job di Post Automatici e non misura l’import storico.
- Analytics ora può leggere i KPI della sede GBP per gli ultimi 30 giorni completi disponibili, tramite la [Performance API ufficiale](https://developers.google.com/my-business/reference/performance/rest/v1/locations/fetchMultiDailyMetricsTimeSeries). Il server controlla l’accesso al profilo e riusa l’autorizzazione esistente. Un giorno senza risposta si distingue da un valore zero restituito da Google. Nessuna migrazione è richiesta.
- I test del candidato verificano la pubblicazione LinkedIn e GBP con risposte simulate, la rivalidazione del contenuto approvato prima della scrittura e la gestione dell’esito incerto senza ripetere l’invio. Il Safe Mode di produzione sospende le pubblicazioni esterne.

## Produzione verificata

- Il commit `b46aeea` di GitHub `main` è il deploy di produzione READY su [Vercel](https://vercel.com/ales-projects-b8ec22ac/post-automatici-canonical/GLAVX7YRpgcAsF5Vd1DhMUqneJw1). La [pagina web](https://post-automatici-canonical.vercel.app) e [l’health check](https://post-automatici-canonical.vercel.app/api/health) rispondono con HTTP 200. L’health check conferma `ready=true` e `database=postgres_ready`.
- Social, libreria, render e cron rispondono 401 senza autenticazione. Content QA e apprendimento rifiutano GET con 405. Il backoffice risponde 404 su `/api/admin/me` nel runtime canonico. Le API admin esistono nel Worker Cloudflare.
- Nei log delle 24 ore ho rilevato 24 esecuzioni orarie e 288 del cron social. Le cinque esecuzioni social esaminate avevano pubblicazione disattivata, analytics attive, zero job metrici elaborati e zero pubblicazioni. Due cicli orari mostravano Autopilot in pausa e zero import di metriche storiche. Questi contatori descrivono le esecuzioni esaminate.
- La configurazione Vercel espone `SAFE_MODE=true` e abilita le bozze GBP. La presenza delle variabili per OAuth, database, OpenAI e archivio Blob conferma la configurazione disponibile. Il connettore Neon richiede una nuova autenticazione per verificare righe e stati correnti.

## Confronto fra piano, codice e collaudo

| Flusso | Evidenza | Chiusura operativa |
| --- | --- | --- |
| Accesso e profili indipendenti | Neon Auth, onboarding, controlli per profilo e regression test di isolamento. Il test browser con API di prova copre anche il collegamento Google e gli errori. | Verificare su account titolare il login Google successivo al collegamento, il reset password completo e il cambio fra due profili reali. |
| Brand, sito e piano | Flussi di persistenza, analisi pagina per pagina, profilo editoriale e planner con fonti. I test coprono crawler, contratti del planner e isolamento. | Confermare i dati sorgente e la scansione pagina per pagina sulle attività reali. |
| Testi, immagini, caroselli | Generazione con metering, QA, libreria, asset per profilo e revisione. Build e test locali coprono i percorsi ammessi e i blocchi di costo. | Verificare il risultato reale di testo e immagine, il relativo asset e il costo contabilizzato su un profilo autorizzato. |
| Approvazione e calendario | QA e approvazione vincolati al contenuto; viste mese, settimana e giorno; modifiche server-side e programma GBP con revisione obbligatoria. | Completare il percorso autenticato su dati reali, dalla revisione alla riprogrammazione. |
| Connessioni social | OAuth e selezione esplicita per Instagram, Facebook, LinkedIn e GBP. Il piano precedente contiene prove su un ambiente QA; i log correnti mostrano zero verifiche nel campione. | Riconvalidare account, scope e scadenze per profilo. Controllare permessi e rinnovo OAuth sul provider specifico. |
| Pubblicazioni | Il processore dispone di QA, approvazione, gestione degli esiti incerti e blocchi di sicurezza. La produzione ha l’invio automatico disattivato. | LinkedIn e GBP richiedono un canale valido, un contenuto approvato e autorizzazione al test reale. La pubblicazione Meta resta `pending_simulated`. |
| Analytics e apprendimento | I flussi usano metriche provenienti dai provider, con deduplicazione delle rilevazioni dello stesso post e soglie minime. L’import storico riguarda Instagram e Facebook; la raccolta per post supporta anche LinkedIn con i permessi concessi. | Verificare l’ingestione reale e il campione minimo per profilo. I KPI GBP sono a livello di sede e richiedono una pipeline dedicata. |
| Reel e avatar | Studio, upload privato, consenso, dry run e rendering tecnico sono implementati. I test verificano il confine dei provider a pagamento. | Manca una prova live del percorso con media AI, riproduzione autenticata e costi effettivi. |
| Mobile | WebKit con profilo iPhone e Chromium con dati di prova su 1440, 1280, 390 e 360 px. | Serve la verifica su un iPhone fisico con sessione reale. |
| Backoffice e SaaS | Codice admin presente nel Worker. I documenti di progetto pospongono piani, pagamenti, clienti esterni e lancio commerciale alla versione personale. | Il backoffice su Vercel richiede API canoniche e verifica del perimetro di autorizzazione prima di un rilascio commerciale. |

## Correzioni del candidato

- Mantiene la lettura delle metriche quando Safe Mode blocca la pubblicazione, se la funzione analytics è abilitata. Il retry usa la pausa indicata dal provider e un valore prudente per header assenti o malformati.
- Fa proseguire verifiche e apprendimento nel cron orario anche quando manca la chiave OpenAI. Il cron segnala separatamente il blocco della generazione. Elimina la ricorrenza annuale del canary storico.
- Impedisce di usare un conteggio di engagement come tasso o un insieme vuoto di contatori come osservazione a zero. Il retry del QA AI rispetta la finestra del provider.
- Blocca le scritture Meta prima della chiamata HTTP, incluse creazione e caricamento dei Reel. Dashboard, calendario e collegamenti distinguono la simulazione dall’invio.
- Ripristina la regressione CI del pilot Instagram con il caso GBP esplicito, aggiunge i controlli GBP e canary al gate e rende i test admin compatibili con le terminazioni di riga Windows.

## Lavoro progettato su GitHub

- [PR #376](https://github.com/AleCaru02/autoposter/pull/376) contiene le correzioni per cron social e retry, riprese nel candidato con la loro regressione.
- [PR #377](https://github.com/AleCaru02/autoposter/pull/377) contiene le correzioni di apprendimento e retry QA, riprese nel candidato. Il workspace multicanale per Ads, email, SEO e GEO resta una proposta separata.
- [PR #378](https://github.com/AleCaru02/autoposter/pull/378) propone un’anteprima per piano editoriale e catalogo video. Restano da verificare catalogo e prezzi live, memoria approvata, caricamento di registrazioni e distribuzione dei video.
- [PR #325](https://github.com/AleCaru02/autoposter/pull/325) proponeva riscritture verso il Worker per libreria, QA e apprendimento. Le route Vercel corrispondenti sono già presenti in `main`.

## Criterio di rilascio

Il collaudo finale locale ha superato 151 comandi di regressione su 151, la build da lockfile e il bundle Cloudflare in dry run. Le prove browser Chromium e WebKit includono login con fixture, dashboard, revisione, calendario, collegamenti social, analytics e profili. La simulazione di collegamento Google ha coperto successo, rifiuto, esito non confermato e ripetizione del caricamento.

Su PostgreSQL 17 locale e isolato ho eseguito tutte le 51 migrazioni e superato le verifiche di creazione del database, calendario e onboarding. Ventiquattro richieste concorrenti sullo stesso job Reel hanno prodotto una sola presa in carico. Anche il rinnovo del lease e il rifiuto del token precedente sono passati.

Al rilascio del candidato si applicano il gate GitHub e la verifica su un ambiente isolato. L’approvazione del proprietario riguarda push e PR in bozza. Merge, deploy canonico e prove live con spesa o scritture esterne richiedono un’autorizzazione separata. Il [rapporto precedente](./personal-completion-audit-20261118.md) documenta anche le segnalazioni sulle dipendenze Neon Auth, da verificare con il fornitore e con test di compatibilità.
