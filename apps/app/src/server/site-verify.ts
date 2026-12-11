import { resolveTxt } from "node:dns/promises";
import { program } from "@openpromoter/db";
import { and, eq } from "drizzle-orm";
import { hmacHex } from "@/lib/crypto";
import { siteHost } from "@/lib/site";
import { assertPublicUrl } from "./ai/brand";
import { db } from "./db";
import { isHosted } from "./env";
import { safeFetch } from "./safe-fetch";

type SiteProgram = {
  id: string;
  workspaceId: string;
  websiteUrl: string;
  siteVerifiedHost: string | null;
  hiddenAt?: Date | null;
};

export const SITE_TAG = "openpromoter-site-verification";

/** What the owner puts in a TXT record or a meta tag to prove the website is theirs. Stable per program. */
export function siteToken(programId: string) {
  const secret = process.env.BETTER_AUTH_SECRET ?? process.env.ENCRYPTION_KEY ?? "op";
  return hmacHex(secret, `site:${programId}`).slice(0, 32);
}

/** Self-host trusts its owner. Cloud opens a program's public pages once its website is proven, unless the admin hid them. */
export const siteVerified = (p: SiteProgram) =>
  !isHosted() || (!p.hiddenAt && !!p.siteVerifiedHost && p.siteVerifiedHost === siteHost(p.websiteUrl));

/** Another program in the same workspace already proved this host (a second program for the same product). */
export async function verifiedInWorkspace(workspaceId: string, host: string | null) {
  if (!host) return false;
  const [p] = await db()
    .select({ id: program.id })
    .from(program)
    .where(and(eq(program.workspaceId, workspaceId), eq(program.siteVerifiedHost, host)))
    .limit(1);
  return !!p;
}

/** Looks for the TXT record (on the host or its parent domain), then the meta tag on the home page. */
export async function findSiteProof(p: SiteProgram): Promise<boolean> {
  const host = siteHost(p.websiteUrl);
  if (!host) return false;
  const token = siteToken(p.id);
  const want = `${SITE_TAG}=${token}`;
  for (const name of new Set([host, host.split(".").slice(-2).join(".")])) {
    const records = await resolveTxt(name).catch(() => [] as string[][]);
    if (records.some((r) => r.join("").trim() === want)) return true;
  }
  try {
    const url = `https://${host}/`;
    await assertPublicUrl(url);
    const res = await safeFetch(url, {
      headers: { "User-Agent": "AuthorAffiliateBot/1.0 (+https://authoraffiliate.com)", Accept: "text/html" },
      timeoutMs: 8000,
      maxBytes: 500_000,
    });
    // a redirect to another site proves nothing about this one
    if (siteHost(res.url || url) !== host) return false;
    return (res.text.match(/<meta\s[^>]*>/gi) ?? []).some((t) => t.includes(SITE_TAG) && t.includes(token));
  } catch {
    return false;
  }
}
