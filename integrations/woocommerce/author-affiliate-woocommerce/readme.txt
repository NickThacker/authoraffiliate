=== Author Affiliate for WooCommerce ===
Requires at least: 6.2
Tested up to: 7.1
Requires PHP: 7.4
WC tested up to: 11.3
License: AGPL-3.0-or-later

Credits WooCommerce sales to Author Affiliate partners, reverses commissions on refunds and sends your
customers to the recruiter so you can invite them.

== Setup ==

1. In Author Affiliate, open the store's program. Go to Settings > API & webhooks and create a key with the
   "Read" and "Record clicks, leads and conversions" permissions. Copy the program ID from the address bar
   (the part after /app/).
2. In WordPress, upload this plugin (Plugins > Add New > Upload) and activate it.
3. Go to WooCommerce > Author Affiliate. Paste the key and program ID, save, then click Test connection.
4. Click Sync customers now. Customers then sync once a day and after each paid order.

Leave "Add the Author Affiliate script to every page" on unless op.js is already in your theme.
Don't also connect the store's Stripe account in Author Affiliate: the plugin already reports every sale.

== What it sends ==

* A paid order (processing or completed): products after discounts, without tax, shipping or fees.
  Sent once per order as wc_order_<id>, with the partner's click id, partner code and first coupon code.
* A refund: the running total refunded, so the commission shrinks or reverses.
* Customers: email, name, lifetime spend (net of refunds) and first purchase date.

Calls run in the background with Action Scheduler and retry with backoff if Author Affiliate can't be
reached. Errors are logged under WooCommerce > Status > Logs, source "author-affiliate".
