"use client";

import { Badge, Button, Card, CardBody, CardHeader, cn, Field, Input, Textarea } from "@openpromoter/ui";
import { Bank, CheckCircle2 } from "@openpromoter/ui/icons";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { BRANDS, BrandIcon } from "@/components/brand";
import { useAction } from "@/components/use-action";
import { payoutMethodAction, stripeOnboardingAction } from "../../portal-actions";

const LABEL: Record<string, string> = {
  stripe: "Bank account (Stripe)",
  paypal: "PayPal",
  wise: "Wise",
  manual: "Paid by the team",
};
const SHORT: Record<string, string> = {
  stripe: "Stripe",
  paypal: "PayPal",
  wise: "Wise",
  manual: "By hand",
};
const HINT: Record<string, string> = {
  stripe: "To your bank through Stripe. Stripe also collects your tax form.",
  paypal: "To your PayPal email",
  wise: "To your Wise account",
  manual: "Bank transfer, PayPal or UPI sent by hand",
};

export function PayoutMethod({
  slug,
  methods,
  current,
  paypal,
  wise,
  details,
  stripeReady,
  stripeStarted,
  min,
}: {
  slug: string;
  methods: string[];
  current: string | null;
  paypal: string | null;
  wise: string | null;
  details: string | null;
  stripeReady: boolean;
  stripeStarted: boolean;
  min: string;
}) {
  const [m, setM] = useState(current ?? methods[0]!);
  const { pending, run } = useAction();
  const [going, start] = useTransition();
  return (
    <Card>
      <CardHeader
        title="How you get paid"
        description={`Payouts go out once you're owed at least ${min}.`}
        action={
          current ? (
            <Badge tone="success" dot>
              {SHORT[current] ?? current}
            </Badge>
          ) : (
            <Badge tone="warning" dot>
              Not set
            </Badge>
          )
        }
      />
      <CardBody className="flex flex-col gap-5">
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Payout method">
          {methods.map((x) => {
            return (
              <label
                key={x}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 transition-colors",
                  m === x
                    ? "border-accent bg-accent-soft shadow-[0_0_0_1px_var(--primary)]"
                    : "border-border hover:border-border-strong",
                )}
              >
                <input
                  type="radio"
                  name="method"
                  checked={m === x}
                  onChange={() => setM(x)}
                  className="sr-only"
                />
                {/* a plain glyph with no tile; the card shows the selection */}
                <span className="flex h-5 shrink-0 items-center text-fg">
                  {BRANDS[x] ? <BrandIcon brand={x} size={16} /> : <Bank className="size-4" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] leading-5 font-medium text-fg">{LABEL[x]}</span>
                  <span className="block text-xs leading-4 text-subtle">{HINT[x]}</span>
                </span>
              </label>
            );
          })}
        </div>
        {m === "stripe" ? (
          <div className="flex flex-col gap-2">
            <p className="text-[13px] leading-5 text-muted">
              Stripe verifies your identity, collects your tax form (W-9 or W-8BEN) and pays straight to your
              bank.
            </p>
            {stripeReady ? (
              <Badge tone="success" icon={CheckCircle2} className="self-start">
                Ready for payouts
              </Badge>
            ) : (
              <Button
                variant="primary"
                className="self-start"
                loading={going}
                onClick={() =>
                  start(async () => {
                    const r = await stripeOnboardingAction(slug);
                    if (!r.ok) return void toast.error(r.error);
                    window.location.href = r.data!;
                  })
                }
              >
                {stripeStarted ? "Finish Stripe setup" : "Set up with Stripe"}
              </Button>
            )}
          </div>
        ) : m === "manual" ? (
          <form
            className="flex flex-col gap-3"
            action={(f) =>
              run(() =>
                payoutMethodAction(slug, { method: "manual", details: String(f.get("details") ?? "") }),
              )
            }
          >
            <Field
              label="Payout details"
              htmlFor="payout-details"
              hint="Only the team running this program can see this."
            >
              <Textarea
                id="payout-details"
                name="details"
                maxLength={500}
                defaultValue={details ?? ""}
                placeholder="Your PayPal email, bank details or UPI ID"
              />
            </Field>
            <Button type="submit" variant="primary" className="self-start" loading={pending}>
              Save details
            </Button>
          </form>
        ) : (
          <form
            className="flex flex-col gap-2 sm:flex-row"
            action={(f) =>
              run(() => payoutMethodAction(slug, { method: m as "paypal", email: String(f.get("email")) }))
            }
          >
            <Input
              name="email"
              type="email"
              defaultValue={m === "paypal" ? (paypal ?? "") : (wise ?? "")}
              placeholder={`${LABEL[m]} email`}
              aria-label={`${LABEL[m]} email`}
              required
            />
            <Button type="submit" variant="primary" loading={pending}>
              Save {SHORT[m]}
            </Button>
          </form>
        )}
      </CardBody>
    </Card>
  );
}
