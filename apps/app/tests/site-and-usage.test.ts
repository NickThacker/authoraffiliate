import { commission, emailLog } from "@openpromoter/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@/lib/id";
import { brandOf, programSite } from "@/lib/site";
import { subdomainable } from "@/lib/subdomain";
import { usageLevel, warnUsage } from "@/server/billing-plans";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { applyToProgram } from "@/server/partners";
import { siteVerified } from "@/server/site-verify";
import { addPartner, fixture } from "./helpers";

const prev = env.HOSTED_MODE;
beforeAll(() => {
  (env as { HOSTED_MODE?: string }).HOSTED_MODE = "true";
});
afterAll(() => {
  (env as { HOSTED_MODE?: string }).HOSTED_MODE = prev;
});

describe("program websites", () => {
  it("refuses big brands, as a website and as a subdomain", () => {
    expect(brandOf("accounts.google.com")).toBe("google");
    expect(brandOf("google.co.in")).toBe("google");
    expect(brandOf("scrapier.io")).toBeNull();
    expect(brandOf("apple.myshop.com")).toBeNull();
    expect(() => programSite("https://www.google.com/")).toThrow(/another company/);
    expect(() => programSite("accounts.google.com/v3/signin")).toThrow(/another company/);
    expect(subdomainable("gmail")).toBe(false);
    expect(subdomainable("scrapier")).toBe(true);
  });

  it("refuses what isn't a web address and tidies what is", () => {
    for (const bad of [
      "https://TikTok.. @lunguhalloficons",
      "not a site",
      "ftp://x.com",
      "https://1.2.3.4",
      "https://u:p@x.com",
    ])
      expect(() => programSite(bad), bad).toThrow(/like yourapp\.com/);
    expect(programSite(" scrapier.io/offers ")).toBe("https://scrapier.io/offers");
  });

  it("opens public pages on Cloud only for the proven host", () => {
    const p = {
      id: "prg_x",
      workspaceId: "ws_x",
      websiteUrl: "https://www.acme.com/",
      siteVerifiedHost: null,
    };
    expect(siteVerified(p)).toBe(false);
    expect(siteVerified({ ...p, siteVerifiedHost: "acme.com" })).toBe(true);
    expect(siteVerified({ ...p, siteVerifiedHost: "other.com" })).toBe(false);
  });
});

describe("unverified programs", () => {
  it("take no partners and send no invites on Cloud", async () => {
    const f = await fixture({ siteVerifiedHost: null });
    await expect(
      applyToProgram(f.program, { email: "x@partner.test", name: "X", source: "invite" }, true),
    ).rejects.toThrow(/Verify your website/);
  });
});

describe("plan limit emails", () => {
  it("picks the notice by share of the limit", () => {
    expect(usageLevel(79_999, 100_000)).toBe(0);
    expect(usageLevel(80_000, 100_000)).toBe(80);
    expect(usageLevel(100_000, 100_000)).toBe(80);
    expect(usageLevel(100_001, 100_000)).toBe(100);
  });

  it("mails the owner once at 80% and once past the limit, per month", async () => {
    const f = await fixture();
    const pt = await addPartner(f.program.id, f.ws.id);
    const sale = (saleAmount: number) => {
      const id = createId("com");
      return db().insert(commission).values({
        id,
        programId: f.program.id,
        workspaceId: f.ws.id,
        partnerId: pt.id,
        kind: "sale",
        sourceKey: id,
        amount: 1000,
        saleAmount,
        currency: "usd",
        status: "approved",
      });
    };
    const mails = async () =>
      (
        await db().select({ subject: emailLog.subject }).from(emailLog).where(eq(emailLog.to, f.user.email))
      ).map((m) => m.subject);
    await sale(85_000); // $850 of Free's $1,000
    await warnUsage();
    await warnUsage();
    expect((await mails()).filter((s) => s.includes("close to"))).toHaveLength(1);
    await sale(20_000);
    await warnUsage();
    await warnUsage();
    const all = await mails();
    expect(all.filter((s) => s.includes("passed"))).toHaveLength(1);
    expect(all.filter((s) => s.includes("close to"))).toHaveLength(1);
  });
});
