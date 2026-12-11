import { beforeEach, describe, expect, it, vi } from "vitest";

const dns = vi.hoisted(() => ({ txt: {} as Record<string, string[][]> }));
const web = vi.hoisted(() => ({ url: "", text: "" }));
vi.mock("node:dns/promises", () => ({
  resolveTxt: async (name: string) => {
    if (dns.txt[name]) return dns.txt[name];
    throw Object.assign(new Error("ENODATA"), { code: "ENODATA" });
  },
}));
vi.mock("@/server/safe-fetch", () => ({ safeFetch: async () => web }));
vi.mock("@/server/ai/brand", () => ({ assertPublicUrl: async (u: string) => new URL(u) }));

const { findSiteProof, siteToken, SITE_TAG } = await import("@/server/site-verify");

const p = {
  id: "prg_proof",
  workspaceId: "ws_x",
  websiteUrl: "https://app.acme.com/x",
  siteVerifiedHost: null,
};
const token = siteToken(p.id);

beforeEach(() => {
  dns.txt = {};
  web.url = "https://app.acme.com/";
  web.text = "<html><head><title>Acme</title></head></html>";
});

describe("website proof", () => {
  it("finds nothing on a plain site", async () => {
    expect(await findSiteProof(p)).toBe(false);
  });

  it("accepts the TXT record on the host or its parent domain, split or whole", async () => {
    dns.txt["app.acme.com"] = [[`${SITE_TAG}=${token}`]];
    expect(await findSiteProof(p)).toBe(true);
    dns.txt = { "acme.com": [["v=spf1 -all"], [`${SITE_TAG}=`, token]] };
    expect(await findSiteProof(p)).toBe(true);
  });

  it("refuses another program's token", async () => {
    dns.txt["acme.com"] = [[`${SITE_TAG}=${siteToken("prg_other")}`]];
    expect(await findSiteProof(p)).toBe(false);
  });

  it("accepts the meta tag in either attribute order", async () => {
    web.text = `<head><meta content="${token}" name="${SITE_TAG}"></head>`;
    expect(await findSiteProof(p)).toBe(true);
  });

  it("ignores a tag on a page the site redirected away to", async () => {
    web.url = "https://someone-else.com/";
    web.text = `<meta name="${SITE_TAG}" content="${token}">`;
    expect(await findSiteProof(p)).toBe(false);
  });
});
