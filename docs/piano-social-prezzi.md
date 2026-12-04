# Prezzi di lancio di Piano Social

Stima del 4 dicembre 2026. Canone mensile per account, IVA esclusa. Le quote si rinnovano ogni mese. Una variante per un canale usa un’unità del formato. Ogni slide generata usa una delle immagini incluse. I Reel sono da 30 secondi.

| Piano | Canone | Attività | Post | Caroselli | Storie | Reel | Immagini |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Essenziale | €39 | 1 | 8 | 2 | 4 | 2 | 22 |
| Crescita | €89 | 2 | 24 | 6 | 12 | 8 | 66 |
| Studio | €189 | 3 | 48 | 12 | 24 | 30 | 132 |

La tabella somma le quote a profili pieni. Crescita concede 12 post, 3 caroselli, 6 storie e 4 Reel per attività. Studio concede 16 post, 4 caroselli, 8 storie e 10 Reel per attività. Su misura usa le stesse unità, aggiunge il supporto richiesto e dimensiona i limiti prima di definire il canone.

## Economia a quota piena

Il modello usa €0,15 per copy, €0,24 per immagine finale e €0,74 per Reel. Un carosello con cinque immagini costa €1,35 prima della riserva. Il tetto WaveSpeed nel codice è $0,62, compresa la riserva per voce e script. Trenta Reel sommano $18,60 come tetto applicativo di sola generazione. L’ipotesi in euro incorpora margine per cambio e costi non attribuiti dal provider. Applico poi una riserva del 25% sui costi di produzione per tentativi e variazioni di consumo. L’hosting per cliente e il supporto sono stanziamenti da verificare con i primi abbonati. [OpenAI API](https://developers.openai.com/api/docs/pricing) · [WaveSpeed](https://wavespeed.ai/models/wavespeed-ai/wan-2.2/t2v-720p-ultra-fast) · [Vercel Blob](https://vercel.com/docs/vercel-blob/usage-and-pricing)

| Piano | Produzione con riserva | Infrastruttura | Supporto | Incasso e abbonamenti | Costi stimati | Margine di contribuzione |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Essenziale | €11,08 | €2 | €7 | €1,30 | €21,37 | €17,63 (45%) |
| Crescita | €35,08 | €4 | €12 | €2,64 | €53,71 | €35,29 (40%) |
| Studio | €83,10 | €7 | €22 | €5,32 | €117,42 | €71,58 (38%) |

Le somme usano i valori prima dell’arrotondamento. Simulo una carta SEE a 1,5% + €0,25 e Stripe Billing allo 0,7%, con una base di incasso pari a 1,22 volte il prezzo netto per questo scenario. Il margine di contribuzione precede acquisizione clienti, costi fissi e imposte. [Stripe Payments Italia](https://stripe.com/it/pricing) · [Stripe Billing Italia](https://stripe.com/it/billing/pricing)

## Confronto di mercato

- Metricool espone Starter a partire da €20/mese e Advanced da €54/mese con fatturazione mensile. Il confronto riguarda calendario, analisi e approvazioni. [Metricool](https://metricool.com/pricing/)
- Buffer espone Essentials a $5 per canale al mese con pagamento annuale. La tariffa per canale è rilevante quando il cliente collega più social. [Buffer](https://buffer.com/pricing)
- Predis usa 1.300, 3.200 e 10.000 crediti mensili. Nelle schede annuali espone $19, $40 e $212 al mese, con listini di riferimento $32, $79 e $249. La durata del video e il modello determinano i crediti consumati. Piano Social espone direttamente il numero di contenuti per formato. [Prezzi Predis](https://predis.ai/pricing/) · [Crediti Predis](https://help.predis.ai/knowledgebase/en/article/understanding-the-credit-system-on-predisai)

## Modelli

GPT‑6.1 Terra è la prima scelta per il copy italiano in base alle capacità dichiarate e al listino standard, $1 input e $5 output per milione di token. GPT‑6.2 Sol a $2/$10 è la seconda scelta per brief complessi. GPT‑6.2 Astra a $8/$40 incide su riscritture frequenti e va riservato ai casi che dimostrano un beneficio. Il motore attuale ha generato il post in Revisione con GPT‑5.6 Terra a $2/$12. Il cambio di default richiede accesso del progetto ai nuovi modelli e una prova comparativa sullo stesso brief con fatti, vincoli e tono valutati alla cieca. [Modelli e prezzi OpenAI](https://developers.openai.com/api/docs/models)
