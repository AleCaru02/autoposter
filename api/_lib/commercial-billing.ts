import { createHash, randomUUID } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import Stripe from "stripe";
import { isPlanKey, plans, type PlanKey } from "../../src/features/billing/plans.js";

type CommercialAccount = {
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_status: string | null;
  plan_key: PlanKey | null;
  hold_reason: string | null;
  active: boolean;
};

const priceKeys = {
  essenziale: "STRIPE_PRICE_ESSENZIALE",
  crescita: "STRIPE_PRICE_CRESCITA",
  studio: "STRIPE_PRICE_STUDIO",
} as const;

export function billingMode() {
  return process.env.COMMERCIAL_BILLING_MODE === "live" ? "live"
    : process.env.COMMERCIAL_BILLING_MODE === "test" ? "test" : null;
}

export function billingConfig() {
  const mode = billingMode();
  const apiKey = process.env.STRIPE_BILLING_KEY;
  const database = process.env.DATABASE_URL;
  const origin = process.env.COMMERCIAL_APP_ORIGIN;
  const webhookSecret = process.env.STRIPE_BILLING_WEBHOOK_SECRET;
  if (!mode || !apiKey?.match(new RegExp(`^(?:rk|sk)_${mode}_`)) || !database || !origin || !webhookSecret?.startsWith("whsec_")) return null;
  const url = new URL(origin);
  if (url.protocol !== "https:" && !(mode === "test" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) return null;
  return {
    sql: neon(database),
    stripe: new Stripe(apiKey, { maxNetworkRetries: 2, timeout: 8000 }),
    mode, origin: url.origin, webhookSecret,
  };
}

type Billing = NonNullable<ReturnType<typeof billingConfig>>;

export async function commercialAccount(sql: Billing["sql"], userId: string): Promise<CommercialAccount | undefined> {
  const rows = await sql`
    SELECT stripe_customer_id, stripe_subscription_id, stripe_status, plan_key, hold_reason,
      (stripe_status = 'active' AND paid_through > now() AND hold_reason IS NULL) IS TRUE AS active
    FROM public.commercial_accounts WHERE auth_user_id = ${userId}
  ` as CommercialAccount[];
  return rows[0];
}

export async function hasExistingWorkspace(sql: Billing["sql"], userId: string) {
  const rows = await sql`
    SELECT EXISTS (SELECT 1 FROM public.profiles WHERE owner_auth_user_id = ${userId})
      OR EXISTS (SELECT 1 FROM public.user_provisioning_package_defaults WHERE auth_user_id = ${userId}) AS existing
  ` as Array<{ existing: boolean }>;
  return rows[0]?.existing === true;
}

export async function availablePrice(config: Billing, key: PlanKey) {
  return monthlyStripePrice(config, process.env[priceKeys[key]]);
}

export async function monthlyStripePrice(config: Billing, id: string | null | undefined) {
  if (!id || !/^price_[a-zA-Z0-9]+$/.test(id)) return null;
  const price = await config.stripe.prices.retrieve(id);
  if (!price.active || price.livemode !== (config.mode === "live") || price.currency !== "eur"
    || price.recurring?.interval !== "month" || price.recurring.interval_count !== 1
    || price.billing_scheme !== "per_unit" || !price.unit_amount || price.unit_amount < 1) return null;
  return price;
}

export async function customOffer(config: Billing, userId: string) {
  const rows = await config.sql`SELECT custom_price_id FROM public.commercial_quotes WHERE auth_user_id = ${userId}` as Array<{ custom_price_id: string | null }>;
  return monthlyStripePrice(config, rows[0]?.custom_price_id);
}

export async function createCommercialCheckout(config: Billing, userId: string, key: PlanKey | "su-misura") {
  const price = key === "su-misura" ? await customOffer(config, userId) : await availablePrice(config, key);
  if (!price) throw new Error("PLAN_UNAVAILABLE");
  const { sql, stripe, origin } = config;
  const initial = await commercialAccount(sql, userId);
  if (!initial && await hasExistingWorkspace(sql, userId)) throw new Error("WORKSPACE_ALREADY_EXISTS");
  await sql`INSERT INTO public.commercial_accounts (auth_user_id) VALUES (${userId}) ON CONFLICT DO NOTHING`;
  const account = await commercialAccount(sql, userId);
  if (account?.hold_reason || (account?.stripe_subscription_id && !["canceled", "incomplete_expired"].includes(account.stripe_status ?? ""))) {
    throw new Error("USE_BILLING_PORTAL");
  }

  const customerKey = createHash("sha256").update(userId).digest("hex");
  const customer = account?.stripe_customer_id ?? (await stripe.customers.create({}, { idempotencyKey: `piano-social-user-${customerKey}` })).id;
  await sql`UPDATE public.commercial_accounts SET stripe_customer_id = ${customer} WHERE auth_user_id = ${userId} AND stripe_customer_id IS NULL`;
  const attempts = await sql`
    UPDATE public.commercial_accounts SET
      checkout_attempt = CASE WHEN checkout_until > now() THEN checkout_attempt ELSE ${randomUUID()}::uuid END,
      checkout_plan = CASE WHEN checkout_until > now() THEN checkout_plan ELSE ${key} END,
      checkout_price_id = CASE WHEN checkout_until > now() THEN checkout_price_id ELSE ${price.id} END,
      checkout_until = CASE WHEN checkout_until > now() THEN checkout_until ELSE date_trunc('second', now()) + interval '40 minutes' END
    WHERE auth_user_id = ${userId} AND hold_reason IS NULL
      AND (stripe_subscription_id IS NULL OR stripe_status IN ('canceled', 'incomplete_expired'))
    RETURNING checkout_attempt, checkout_plan, checkout_price_id, extract(epoch from checkout_until)::bigint::text AS expires
  ` as Array<{ checkout_attempt: string; checkout_plan: string; checkout_price_id: string; expires: string }>;
  const attempt = attempts[0];
  if (!attempt) throw new Error("USE_BILLING_PORTAL");
  if (attempt.checkout_plan !== key || attempt.checkout_price_id !== price.id) throw new Error("CHECKOUT_ALREADY_OPEN");
  const suffix = attempt.checkout_attempt.replace(/[^a-f]/g, "").padEnd(8, "a").slice(0, 8);
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    line_items: [{ price: price.id, quantity: 1 }],
    expires_at: Number(attempt.expires),
    integration_identifier: `piano-social-${suffix}`,
    success_url: `${origin}/abbonamento?esito=ritorno`,
    cancel_url: `${origin}/abbonamento?piano=${key}`,
  }, { idempotencyKey: `piano-social-attempt-${attempt.checkout_attempt}` });
  if (!session.url) throw new Error("CHECKOUT_UNAVAILABLE");
  return session.url;
}

function objectId(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

function invoiceSubscription(invoice: Stripe.Invoice) {
  return objectId(invoice.parent?.subscription_details?.subscription);
}

async function subscriptionForCharge(config: Billing, charge: Stripe.Charge) {
  const intent = objectId(charge.payment_intent);
  if (!intent || !charge.customer) return undefined;
  const rows = await config.sql`SELECT 1 FROM public.commercial_accounts WHERE stripe_customer_id = ${objectId(charge.customer)}`;
  if (!rows.length) return undefined;
  const invoicePayments = await config.stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: intent }, limit: 10 });
  for (const payment of invoicePayments.data) {
    const invoice = await config.stripe.invoices.retrieve(objectId(payment.invoice)!);
    const subscription = invoiceSubscription(invoice);
    if (subscription) return subscription;
  }
}

async function syncSubscription(config: Billing, subscriptionId: string, hold: string | null = null) {
  const started = (await config.sql`SELECT clock_timestamp()::text AS started` as Array<{ started: string }>)[0].started;
  const subscription = await config.stripe.subscriptions.retrieve(subscriptionId, { expand: ["latest_invoice"] });
  const item = subscription.items.data[0];
  if (subscription.livemode !== (config.mode === "live")) return;
  const customer = objectId(subscription.customer);
  const matching = plans.filter((plan) => item?.price.id === process.env[priceKeys[plan.key]]);
  const custom = matching.length === 0 && item?.price.id
    ? await config.sql`
        SELECT 1 FROM public.commercial_accounts a
        LEFT JOIN public.commercial_quotes q ON q.auth_user_id = a.auth_user_id
        WHERE a.stripe_customer_id = ${customer} AND (
          (a.checkout_plan = 'su-misura' AND a.checkout_price_id = ${item.price.id})
          OR q.custom_price_id = ${item.price.id}
        )
      ` : [];
  const plan = subscription.items.data.length === 1 ? matching.length === 1 ? matching[0].key : custom.length ? "studio" : null : null;
  const invoice = typeof subscription.latest_invoice === "object" ? subscription.latest_invoice : null;
  const paidThrough = plan && invoice?.status === "paid" ? new Date(item.current_period_end * 1000).toISOString() : null;
  await config.sql`
    SELECT public.sync_commercial_subscription(
      ${customer}, ${subscription.id}, ${item?.price.id ?? null}, ${plan}, ${subscription.status}, ${paidThrough}::timestamptz,
      ${hold}, ${started}::timestamptz
    )
  `;
}

export async function processBillingEvent(config: Billing, event: Stripe.Event) {
  if (event.livemode !== (config.mode === "live")) throw new Error("STRIPE_MODE_MISMATCH");
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object;
      if (session.mode === "subscription" && session.payment_status === "paid") {
        const id = objectId(session.subscription);
        if (id) await syncSubscription(config, id);
      }
      return;
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      const id = invoiceSubscription(event.data.object);
      if (id) await syncSubscription(config, id);
      return;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await syncSubscription(config, event.data.object.id);
      return;
    case "charge.refunded":
    case "charge.dispute.created":
    case "radar.early_fraud_warning.created": {
      const charge = event.type === "charge.refunded"
        ? event.data.object : await config.stripe.charges.retrieve(objectId(event.data.object.charge)!);
      const id = await subscriptionForCharge(config, charge);
      if (id) await syncSubscription(config, id, event.type);
    }
  }
}

export { isPlanKey };
