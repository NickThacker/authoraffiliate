import { describe, expect, it } from "vitest";
import { hintsFromStripe } from "@/server/attribution";
import { referralFromCookie } from "@/server/billing-plans";

const cookie = (v: unknown) => encodeURIComponent(JSON.stringify(v));

describe("partner click on plan checkout", () => {
  it("keeps well-formed click and visitor ids from the op_ref cookie", () => {
    expect(referralFromCookie(cookie({ c: "clk_abc123", v: "vis_xyz789", p: "jane" }))).toEqual({
      click: "clk_abc123",
      visitor: "vis_xyz789",
    });
  });

  it("drops anything else, so a crafted cookie can't write into Stripe metadata", () => {
    expect(referralFromCookie(cookie({ c: "x; drop", v: 5 }))).toEqual({
      click: undefined,
      visitor: undefined,
    });
    expect(referralFromCookie("not json")).toEqual({});
    expect(referralFromCookie(undefined)).toEqual({});
  });

  it("the keys we write are the ones attribution reads from an invoice", () => {
    const h = hintsFromStripe({ metadata: { op_click: "clk_abc123", op_visitor: "vis_xyz789" } });
    expect(h.clickId).toBe("clk_abc123");
    expect(h.visitorId).toBe("vis_xyz789");
  });
});
