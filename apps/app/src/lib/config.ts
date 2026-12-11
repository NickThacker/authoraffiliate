/** Single source of truth for product naming. */
export const PRODUCT = {
  name: "Author Affiliate",
  domain: "authoraffiliate.com",
  github: "https://github.com/NickThacker/authoraffiliate",
  /** npm packages and the op.js API keep upstream OpenPromoter's names, so installs keep working. */
  npm: "openpromoter",
  mcpPackage: "openpromoter-mcp",
  tagline: "Affiliate programs for author tools",
  supportEmail: "partners@authoraffiliate.com",
  /** AGPL-3.0 fork credit, shown as plain text (no link). */
  upstream: { name: "OpenPromoter" },
} as const;
