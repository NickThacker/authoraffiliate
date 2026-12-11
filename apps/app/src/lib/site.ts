/**
 * The website a program is for. No server imports: subdomain.ts (and so proxy.ts) uses BRANDS too.
 */

/** Big brands nobody may run a program as: never a free subdomain, never a program's website. */
export const BRANDS = new Set(
  (
    "google gmail youtube android apple icloud microsoft outlook office hotmail msn bing yahoo amazon aws " +
    "paypal stripe visa mastercard amex facebook meta instagram whatsapp messenger twitter linkedin tiktok " +
    "snapchat netflix spotify github gitlab shopify coinbase binance chase wellsfargo hsbc bankofamerica " +
    "venmo cashapp zelle zoom slack dropbox adobe openai chatgpt anthropic claude telegram discord reddit " +
    "pinterest ebay walmart"
  ).split(" "),
);

// ponytail: a few common second levels (google.co.in, amazon.com.au), not the full public suffix list
const SECOND_LEVEL = /^(co|com|org|net|gov|ac|edu)$/;
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** "google" for accounts.google.com or google.co.in, null for any site that isn't a listed brand. */
export function brandOf(host: string): string | null {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  labels.pop();
  if (labels.length > 1 && SECOND_LEVEL.test(labels.at(-1)!)) labels.pop();
  const name = labels.at(-1);
  return name && BRANDS.has(name) ? name : null;
}

/** The host a program is verified for: lower case, without www. */
export function siteHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** A founder's typed website, checked: a real public domain over http(s) that no big brand owns. */
export function programSite(raw: string): string {
  const s = raw.trim();
  const full = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  let u: URL | null = null;
  try {
    u = new URL(full);
  } catch {}
  const host = u?.hostname.toLowerCase() ?? "";
  // local test runs use the app itself as the founder's site
  const local = process.env.NODE_ENV !== "production" && (host === "localhost" || host === "127.0.0.1");
  if (u && local) return full;
  if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || !HOST.test(host))
    throw new Error("Enter your website's address, like yourapp.com");
  if (brandOf(host))
    throw new Error(`Use your own website. ${host.replace(/^www\./, "")} belongs to another company.`);
  return full; // as typed: checked, never rewritten
}
