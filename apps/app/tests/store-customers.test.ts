import { apiKey, billingCustomer, prospect } from "@openpromoter/db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { sha256 } from "@/lib/crypto";
import { createId } from "@/lib/id";
import { findCustomerProspects } from "@/server/ai/recruiter";
import { authenticate, match } from "@/server/api";
import { db } from "@/server/db";
import { fixture } from "./helpers";

// Author Affiliate: a store without a built-in integration (WooCommerce) sends its customers through the API.
// Author Affiliate: a WooCommerce store sends its customers through the API, and PayPal can be sent by hand.

async function keyFor(workspaceId: string, scopes: string[]) {
  const raw = `op_sk_${createId("key")}`;
  await db()
    .insert(apiKey)
    .values({
      id: createId("key"),
      workspaceId,
      name: "woo",
      prefix: raw.slice(0, 12),
      hash: sha256(raw),
      scopes,
    });
  return authenticate(new Request("http://x", { headers: { authorization: `Bearer ${raw}` } }));
}

const customers = (programId: string, list: Record<string, unknown>[]) => {
  const m = match("POST", "/customers")!;
  return {
    m,
    input: { params: m.params, query: {}, body: { programId, source: "woocommerce", customers: list } },
  };
};

describe("POST /customers", () => {
  it("adds and updates store customers, and the recruiter ranks them", async () => {
    const f = await fixture();
    const ctx = await keyFor(f.ws.id, ["tracking:write"]);
    const first = customers(f.program.id, [
      {
        id: "12",
        email: "Ava@Example.com",
        name: "Ava Writer",
        lifetimeValue: 45000,
        currency: "USD",
        customerSince: "2025-01-10T00:00:00.000Z",
      },
      { id: "guest:bo@example.com", email: "bo@example.com", lifetimeValue: 3000, currency: "usd" },
    ]);
    const parsed = first.m.route.body!.parse(first.input.body);
    await expect(first.m.route.handler(ctx, { ...first.input, body: parsed })).resolves.toEqual({
      upserted: 2,
    });

    // a second sync updates the same rows instead of adding new ones
    const again = customers(f.program.id, [
      { id: "12", email: "ava@example.com", name: "Ava Writer", lifetimeValue: 60000, currency: "usd" },
    ]);
    await again.m.route.handler(ctx, { ...again.input, body: again.m.route.body!.parse(again.input.body) });

    const rows = await db().select().from(billingCustomer).where(eq(billingCustomer.workspaceId, f.ws.id));
    expect(rows).toHaveLength(2);
    const ava = rows.find((r) => r.externalId === "woocommerce:12")!;
    expect(ava).toMatchObject({ provider: "woocommerce", email: "ava@example.com", lifetimeValue: 60000 });

    expect(await findCustomerProspects(f.program)).toBe(2);
    const ranked = await db().select().from(prospect).where(eq(prospect.programId, f.program.id));
    expect(ranked.map((p) => p.email).sort()).toEqual(["ava@example.com", "bo@example.com"]);
  });

  it("refuses another workspace's program and keys without the tracking scope", async () => {
    const a = await fixture();
    const b = await fixture();
    const ctx = await keyFor(a.ws.id, ["tracking:write"]);
    const other = customers(b.program.id, [{ id: "1", lifetimeValue: 100, currency: "usd" }]);
    await expect(
      other.m.route.handler(ctx, { ...other.input, body: other.m.route.body!.parse(other.input.body) }),
    ).rejects.toMatchObject({ status: 404 });
    expect(other.m.route.scope).toBe("tracking:write");
  });
});

