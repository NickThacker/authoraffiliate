import type { Metadata } from "next";
import { AuthCard } from "@/components/auth/auth-card";

export const metadata: Metadata = { title: "Workspace on hold", robots: { index: false, follow: false } };

export default function Suspended() {
  return (
    <AuthCard title="Your workspace is on hold">
      <p className="text-[13px] text-muted">
        We paused this workspace. Sales your partners already referred keep being tracked.
      </p>
      <p className="mt-3 text-[13px] text-muted">
        Write to{" "}
        <a className="text-accent-text hover:underline" href="mailto:partners@authoraffiliate.com">
          partners@authoraffiliate.com
        </a>{" "}
        and we will help you get it open again.
      </p>
    </AuthCard>
  );
}
