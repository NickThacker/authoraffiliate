ALTER TABLE "program" ADD COLUMN "site_verified_host" text;--> statement-breakpoint
-- programs already in use (partners, or a connected billing account) keep their public pages: their host counts as verified
UPDATE "program" SET "site_verified_host" = lower(regexp_replace(substring("website_url" from '^https?://([^/:?#]+)'), '^www\.', ''))
WHERE EXISTS (SELECT 1 FROM "partner" WHERE "partner"."program_id" = "program"."id")
   OR EXISTS (SELECT 1 FROM "billing_connection" WHERE "billing_connection"."workspace_id" = "program"."workspace_id");
