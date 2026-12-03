# Piano Social

La landing è su `/servizio`. I piani mensili sono Essenziale, Crescita e Studio. Il cliente crea un accesso, paga su Stripe Checkout e configura sito, brand e social in Autoposter dopo la conferma del pagamento.

## Ambiente di prova

1. Applica la catena delle migrazioni a un database isolato, inclusa `20261203_commercial_billing.sql`.
2. Usa una sandbox Stripe. Crea un prodotto e un prezzo ricorrente mensile in EUR per ogni piano. Configura il Customer Portal per aggiornare il metodo di pagamento e cancellare l’abbonamento. La modifica del piano va abilitata soltanto per i prezzi già mappati.
3. Configura sul server `COMMERCIAL_BILLING_MODE=test`, `COMMERCIAL_APP_ORIGIN`, `STRIPE_BILLING_KEY`, `STRIPE_PRICE_ESSENZIALE`, `STRIPE_PRICE_CRESCITA`, `STRIPE_PRICE_STUDIO` e `STRIPE_BILLING_WEBHOOK_SECRET`. Conserva chiave e firma solo nell’ambiente del server.
4. Configura come destinazione webhook `/api/billing?action=webhook` per gli eventi seguenti.

| Eventi Stripe | Uso |
|---|---|
| `checkout.session.completed`, `checkout.session.async_payment_succeeded` | Conferma del Checkout pagato |
| `invoice.paid`, `invoice.payment_failed` | Attivazione o sospensione dopo il rinnovo |
| `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted` | Sincronizzazione dello stato e delle quote |
| `charge.refunded`, `charge.dispute.created`, `radar.early_fraud_warning.created` | Blocco dell’accesso commerciale fino alla verifica |

5. Apri la landing, scegli un piano, registrati con un account di test e completa il pagamento nella sandbox. Dopo la conferma, crea il profilo e verifica il limite del piano. Dal portale prova la cancellazione e verifica che l’assegnazione aggiorni i permessi.

Per un preventivo, il cliente invia la richiesta dalla landing. In **Amministrazione → Preventivi** collega il prezzo mensile già creato su Stripe. Il prezzo appare nell’account del cliente. Il preventivo usa le quote di Studio, mentre il canone dipende dal prezzo associato.

## Apertura commerciale

Prima di attivare `live`, conferma nome, importi, presentazione IVA, dati del venditore, condizioni di abbonamento e configurazione del Customer Portal. Configura la riscossione dell’imposta secondo le registrazioni applicabili. [Stripe Tax per abbonamenti](https://docs.stripe.com/billing/taxes/collect-taxes).

La landing può essere pubblicata senza prezzi. In assenza di una configurazione completa, Stripe Checkout rimane disattivato. Gli account personali già attivi conservano il percorso esistente. Le connessioni e la pubblicazione dipendono dai permessi dei singoli provider e dal Safe Mode dell’istanza.
