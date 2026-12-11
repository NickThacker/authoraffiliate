import { commission, program } from "@openpromoter/db";
import { and, eq } from "drizzle-orm";
import type Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { normalizeStripe } from "@/server/billing/stripe";
import { referralFromCookie } from "@/server/billing-plans";
import { db } from "@/server/db";
import { ingest } from "@/server/ingest";
import { recordClick, recordLead } from "@/server/tracking";
import { addPartner, fixture } from "./helpers";

// OpenPromoter's own partner program, end to end, with Stripe events shaped like the platform's real ones:
// a partner's link -> the op_ref cookie -> plan Checkout metadata -> invoice.paid -> a commission.
let n = 0;
const stripeEvt = (type: string, object: Record<string, unknown>) =>
  normalizeStripe({
    id: `evt_dog_${++n}`,
    type,
    livemode: true,
    data: { object },
  } as unknown as Stripe.Event);

/** What checkoutUrl() writes on the subscription, as invoice.paid carries it (API 2025-03+ shape). */
const planInvoice = (o: {
  id: string;
  customer: string;
  email: string;
  amount: number;
  meta: Record<string, string>;
  price?: string;
  product?: string;
}) => ({
  id: o.id,
  customer: o.customer,
  customer_email: o.email,
  currency: "usd",
  amount_paid: o.amount,
  total_taxes: [],
  status_transitions: { paid_at: Math.floor(Date.now() / 1000) },
  parent: { subscription_details: { subscription: `sub_${o.customer}`, metadata: o.meta } },
  payments: { data: [{ payment: { payment_intent: `pi_${o.id}` } }] },
  lines: {
    data: [
      {
        description: "OpenPromoter Growth",
        pricing: { price_details: { price: o.price ?? "price_growth", product: o.product ?? "prod_op" } },
        price: { recurring: { interval: "month", interval_count: 1 } },
      },
    ],
  },
});

async function ourProgram() {
  // the real program: 25% for 12 months, 60-day cookie
  const f = await fixture({
    commissionValue: 2500,
    commissionMonths: 12,
    cookieDays: 60,
    holdBrowserLeads: true,
  });
  const p = await addPartner(f.program.id, f.ws.id);
  const c = await recordClick({
    programId: f.program.id,
    code: p.code,
    landingUrl: `https://openpromoter.com/?via=${p.code}`,
    userAgent: "Mozilla/5.0",
    ip: "5.6.7.8",
  });
  return { ...f, partner: p, click: c! };
}

const sales = (programId: string) =>
  db()
    .select()
    .from(commission)
    .where(and(eq(commission.programId, programId), eq(commission.kind, "sale")))
    .orderBy(commission.createdAt);

describe("OpenPromoter's own partner program", () => {
  it("pays 25% on the first plan invoice and on each renewal, from the click in the checkout metadata", async () => {
    const s = await ourProgram();
    // op.js wrote this cookie on .openpromoter.com; the billing action reads it at Checkout
    const ref = referralFromCookie(
      encodeURIComponent(JSON.stringify({ c: s.click.clickId, v: s.click.visitorId, p: s.partner.code })),
    );
    expect(ref.click).toBe(s.click.clickId);
    const meta = {
      workspace_id: "ws_founder",
      plan: "growth",
      op_click: ref.click!,
      op_visitor: ref.visitor!,
    };

    // Checkout itself names the founder's workspace in client_reference_id: that must not count as a click
    await ingest(
      s.ws.id,
      "stripe",
      await stripeEvt("checkout.session.completed", {
        id: "cs_1",
        mode: "subscription",
        customer: "cus_F",
        subscription: "sub_cus_F",
        client_reference_id: "ws_founder",
        customer_details: { email: "founder@newco.test" },
        metadata: {},
      }),
    );
    await ingest(
      s.ws.id,
      "stripe",
      await stripeEvt(
        "invoice.paid",
        planInvoice({ id: "in_1", customer: "cus_F", email: "founder@newco.test", amount: 7900, meta }),
      ),
    );
    await ingest(
      s.ws.id,
      "stripe",
      await stripeEvt(
        "invoice.paid",
        planInvoice({ id: "in_2", customer: "cus_F", email: "founder@newco.test", amount: 7900, meta }),
      ),
    );
    const rows = await sales(s.program.id);
    expect(rows.map((r) => [r.partnerId, r.amount, r.status])).toEqual([
      [s.partner.id, 1975, "pending"],
      [s.partner.id, 1975, "pending"],
    ]);
  });

  it("a browser signup followed by a checkout carrying its click is not held", async () => {
    const s = await ourProgram();
    const lead = await recordLead({
      programId: s.program.id,
      email: "lead@newco.test",
      clickId: s.click.clickId,
      browser: true,
    });
    expect(lead?.partnerId).toBe(s.partner.id);
    await ingest(
      s.ws.id,
      "stripe",
      await stripeEvt(
        "invoice.paid",
        planInvoice({
          id: "in_L",
          customer: "cus_L",
          email: "lead@newco.test",
          amount: 2900,
          meta: { workspace_id: "ws_l", plan: "starter", op_click: s.click.clickId },
        }),
      ),
    );
    const [c] = await sales(s.program.id);
    expect(c?.amount).toBe(725);
    expect(c?.status).not.toBe("held");
  });

  it("a plan bought with no partner click earns nobody", async () => {
    const s = await ourProgram();
    await ingest(
      s.ws.id,
      "stripe",
      await stripeEvt(
        "invoice.paid",
        planInvoice({
          id: "in_N",
          customer: "cus_N",
          email: "direct@newco.test",
          amount: 7900,
          meta: { workspace_id: "ws_n", plan: "growth" },
        }),
      ),
    );
    expect(await sales(s.program.id)).toHaveLength(0);
  });

  it("a refund of a plan invoice reverses the commission", async () => {
    const s = await ourProgram();
    const meta = { workspace_id: "ws_r", plan: "growth", op_click: s.click.clickId };
    await ingest(
      s.ws.id,
      "stripe",
      await stripeEvt(
        "invoice.paid",
        planInvoice({ id: "in_R", customer: "cus_R", email: "r@newco.test", amount: 7900, meta }),
      ),
    );
    await ingest(
      s.ws.id,
      "stripe",
      await stripeEvt("charge.refunded", {
        id: "ch_R",
        payment_intent: "pi_in_R",
        amount: 7900,
        amount_refunded: 7900,
      }),
    );
    const [c] = await sales(s.program.id);
    expect(c?.status).toBe("reversed");
  });

  it("another product sold on the same Stripe account to a referred customer", async () => {
    // The plans share a Stripe account with DevDiggers' plugins: a referred founder who later buys a plugin
    // as the same Stripe customer. By default every product earns; "only listed products" stops it.
    const run = async (onlyListed: boolean) => {
      const s = await ourProgram();
      await db()
        .update(program)
        .set({
          onlyListedProducts: onlyListed,
          productRates: [{ id: "prod_op", label: "OpenPromoter plans", type: "percent", value: 2500 }],
        })
        .where(eq(program.id, s.program.id));
      const c = `cus_P${onlyListed}`;
      const meta = { workspace_id: "ws_p", plan: "growth", op_click: s.click.clickId };
      await ingest(
        s.ws.id,
        "stripe",
        await stripeEvt(
          "invoice.paid",
          planInvoice({ id: `in_P1${onlyListed}`, customer: c, email: "p@newco.test", amount: 7900, meta }),
        ),
      );
      await ingest(
        s.ws.id,
        "stripe",
        await stripeEvt(
          "invoice.paid",
          planInvoice({
            id: `in_P2${onlyListed}`,
            customer: c,
            email: "p@newco.test",
            amount: 9900,
            meta: {},
            price: "price_plugin",
            product: "prod_plugin",
          }),
        ),
      );
      return (await sales(s.program.id)).map((r) => r.amount);
    };
    expect(await run(false)).toEqual([1975, 2475]);
    expect(await run(true)).toEqual([1975]);
  });
});
