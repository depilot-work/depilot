"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { Address } from "viem";
import { useAccount } from "wagmi";
import { useManagerRole } from "@/hooks/useManagerRole";
import { Notice } from "@/components/ui/Notice";

/**
 * A manager sub-page that only the owner (`allow="owner"`) or the owner and its operators
 * (`allow="operate"`) can use (task_248). Anyone else gets a short line and a way back instead of a form
 * whose every button would revert. No redirect: the address stays shareable and says what is there.
 *
 * Nothing renders while the role is being read — not the form, not the refusal — and the form is not
 * mounted for a visitor at all, so none of its reads run on someone else's behalf.
 */
export function RoleGate({
  chainId,
  manager,
  allow,
  what,
  children,
}: {
  chainId: number;
  manager: Address;
  allow: "owner" | "operate";
  /** The verb phrase: "withdraw from this manager". */
  what: string;
  children: ReactNode;
}) {
  const { address } = useAccount();
  const { role, loading } = useManagerRole(chainId, manager);
  if (loading) return null;
  if (role === "owner" || (allow === "operate" && role === "operator")) return <>{children}</>;
  const who = allow === "owner" ? "the owner" : "the owner or an operator";
  return (
    <div data-testid="role-gate" className="mx-auto max-w-[560px]">
      <Notice title={`Only ${who} can ${what}`}>
        {address
          ? allow === "owner"
            ? "The connected wallet is not this manager's owner."
            : "The connected wallet is neither this manager's owner nor one of its operators."
          : `Connect ${allow === "owner" ? "the owner's wallet" : "the owner's or an operator's wallet"} to continue.`}{" "}
        <Link href={`/manager/${chainId}/${manager}`} className="text-accent underline underline-offset-2">
          Back to the portfolio
        </Link>
      </Notice>
    </div>
  );
}
