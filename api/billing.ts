import type { VercelRequest, VercelResponse } from "@vercel/node";
import { neon } from "@neondatabase/serverless";
import { plans } from "../src/features/billing/plans.js";
import {
  availablePrice, billingConfig, commercialAccount, createCommercialCheckout, customOffer,
  hasExistingWorkspace, isPlanKey, monthlyStripePrice, processBillingEvent,
} from "./_lib/commercial-billing.js";
import { bearerValue, verifiedCustomerAuthUserId } from "./_lib/verified-customer-auth.js";
import { requireSuperAdmin } from "../cloudflare/platform-rbac.js";

export const config = { maxDuration: 30, api: { bodyParser: false } };

async function rawBody(req: VercelRequest, limit: number) {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > limit) throw new Error("REQUEST_TOO_LARGE");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const action = req.query.action;
  res.setHeader("Cache-Control", "no-store");
  try {
    const billing = billingConfig();
    if (action === "catalog" && req.method === "GET") {
      if (!billing) return res.status(200).json({ mode: null, prices: {} });
      const results = await Promise.allSettled(plans.map(async ({ key }) => {
        const price = await availablePrice(billing, key);
        return [key, price?.unit_amount] as const;
      }));
      const prices = Object.fromEntries(results.flatMap((result) =>
        result.status === "fulfilled" && result.value[1] ? [result.value] : []));
      res.setHeader("Cache-Control", "public, max-age=60, s-maxage=300");
      return res.status(200).json({ mode: billing.mode, prices });
    }

    if (action === "webhook" && req.method === "POST") {
      if (!billing) return res.status(503).json({ error: "BILLING_UNAVAILABLE" });
      const signature = req.headers["stripe-signature"];
      if (typeof signature !== "string") return res.status(400).json({ error: "INVALID_SIGNATURE" });
      const bytes = await rawBody(req, 1024 * 1024);
      let event;
      try {
        event = billing.stripe.webhooks.constructEvent(bytes, signature, billing.webhookSecret);
      } catch {
        return res.status(400).json({ error: "INVALID_SIGNATURE" });
      }
      await processBillingEvent(billing, event);
      return res.status(200).json({ received: true });
    }

    const database = process.env.DATABASE_URL;
    if (!database) return res.status(503).json({ error: "BILLING_UNAVAILABLE" });
    const token = bearerValue(req.headers.authorization);
    if ((action === "admin-quotes" && req.method === "GET") || (action === "admin-offer" && req.method === "POST")) {
      if (!token) return res.status(401).json({ error: "UNAUTHENTICATED" });
      const request = new Request("https://billing.internal/quotes", { headers: { authorization: `Bearer ${token}` } });
      const auth = await requireSuperAdmin(request, { DATABASE_URL: database });
      if (!auth.ok) return res.status(auth.response.status).json({ error: "FORBIDDEN" });
      const sql = neon(database);
      if (action === "admin-offer") {
        if (!billing) return res.status(503).json({ error: "BILLING_UNAVAILABLE" });
        const body = JSON.parse((await rawBody(req, 8192)).toString()) as { userId?: unknown; priceId?: unknown };
        if (typeof body.userId !== "string" || body.userId.length > 200 || typeof body.priceId !== "string") {
          return res.status(400).json({ error: "OFFER_INVALID" });
        }
        const price = await monthlyStripePrice(billing, body.priceId.trim());
        if (!price) return res.status(400).json({ error: "OFFER_INVALID" });
        const rows = await sql`
          UPDATE public.commercial_quotes SET custom_price_id = ${price.id} WHERE auth_user_id = ${body.userId}
          RETURNING auth_user_id
        `;
        return rows.length ? res.status(200).json({ saved: true }) : res.status(404).json({ error: "QUOTE_NOT_FOUND" });
      }
      const quotes = await sql`
        SELECT q.auth_user_id, u.name, u.email, q.brief, q.custom_price_id, q.updated_at
        FROM public.commercial_quotes q JOIN neon_auth.user u ON u.id::text = q.auth_user_id
        ORDER BY q.updated_at DESC LIMIT 100
      `;
      return res.status(200).json({ quotes });
    }
    const userId = token && await verifiedCustomerAuthUserId(token, database);
    if (!userId) return res.status(401).json({ error: "UNAUTHENTICATED" });
    const sql = neon(database);
    if (action === "status" && req.method === "GET") {
      const account = await commercialAccount(sql, userId);
      const quote = await sql`SELECT 1 FROM public.commercial_quotes WHERE auth_user_id = ${userId}`;
      const offer = billing && quote.length ? await customOffer(billing, userId) : null;
      return res.status(200).json({
        plan: account?.plan_key ?? null, active: account?.active ?? false,
        canManage: Boolean(account?.stripe_subscription_id),
        existingWorkspace: !account && await hasExistingWorkspace(sql, userId),
        requestedQuote: Boolean(quote.length), offerCents: offer?.unit_amount ?? null,
      });
    }

    if (action === "quote" && req.method === "POST") {
      const body = JSON.parse((await rawBody(req, 8192)).toString()) as { brief?: unknown };
      const brief = typeof body.brief === "string" ? body.brief.trim() : "";
      if (brief.length < 20 || brief.length > 2000) return res.status(400).json({ error: "QUOTE_BRIEF_INVALID" });
      await sql`
        INSERT INTO public.commercial_quotes (auth_user_id, brief) VALUES (${userId}, ${brief})
        ON CONFLICT (auth_user_id) DO UPDATE SET brief = EXCLUDED.brief, custom_price_id = NULL, updated_at = now()
        WHERE commercial_quotes.brief IS DISTINCT FROM EXCLUDED.brief
      `;
      return res.status(200).json({ saved: true });
    }

    if (!billing) return res.status(503).json({ error: "BILLING_UNAVAILABLE" });
    if (action === "checkout" && req.method === "POST") {
      const body = JSON.parse((await rawBody(req, 8192)).toString()) as { plan?: unknown };
      if (!isPlanKey(body.plan) && body.plan !== "su-misura") return res.status(400).json({ error: "PLAN_INVALID" });
      const url = await createCommercialCheckout(billing, userId, body.plan);
      return res.status(200).json({ url });
    }

    if (action === "portal" && req.method === "POST") {
      const account = await commercialAccount(sql, userId);
      if (!account?.stripe_customer_id || !account.stripe_subscription_id) return res.status(404).json({ error: "SUBSCRIPTION_MISSING" });
      const session = await billing.stripe.billingPortal.sessions.create({
        customer: account.stripe_customer_id, return_url: `${billing.origin}/abbonamento`,
      });
      return res.status(200).json({ url: session.url });
    }

    return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
  } catch (reason) {
    const code = reason instanceof Error ? reason.message : "";
    if (code === "REQUEST_TOO_LARGE") return res.status(413).json({ error: code });
    if (reason instanceof SyntaxError) return res.status(400).json({ error: "INVALID_JSON" });
    if (["PLAN_UNAVAILABLE", "WORKSPACE_ALREADY_EXISTS", "USE_BILLING_PORTAL", "CHECKOUT_ALREADY_OPEN"].includes(code)) {
      return res.status(409).json({ error: code });
    }
    console.error("commercial-billing", { action: typeof action === "string" ? action.slice(0, 30) : "", error: "BILLING_REQUEST_FAILED" });
    return res.status(500).json({ error: "BILLING_REQUEST_FAILED" });
  }
}
