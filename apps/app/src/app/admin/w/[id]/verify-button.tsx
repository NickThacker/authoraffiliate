"use client";

import { Button } from "@openpromoter/ui";
import { useRouter } from "next/navigation";
import { useAction } from "@/components/use-action";
import { verifySiteAction } from "./actions";

export function VerifyButton({ programId }: { programId: string }) {
  const { pending, run } = useAction();
  const router = useRouter();
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      loading={pending}
      onClick={() =>
        run(
          () => verifySiteAction(programId),
          undefined,
          () => router.refresh(),
        )
      }
    >
      Mark verified
    </Button>
  );
}
