"use client";
// ?code= / ?ticket= in the URL (the DJ's demo-ticket QR) verifies the ticket session on arrival.
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { parseTicket } from "@/components/QrScanner";
import { toast } from "@/components/ui";
import { api } from "./api";
import { useCopy } from "./store";

export const hasTicketParam = (p: URLSearchParams) => ["claim", "code", "ticket", "ticketCode"].some((k) => p.has(k));

export function useTicketFromUrl(onVerified?: () => void) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const t = useCopy();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const claim = params.get("claim");
    const raw = params.get("code") ?? params.get("ticket") ?? params.get("ticketCode");
    const code = raw ? parseTicket(raw) : null;
    if (!claim && !code) return;
    setBusy(true);
    const rest = new URLSearchParams(params.toString());
    ["code", "ticket", "ticketCode", "claim"].forEach((k) => rest.delete(k));
    (claim ? api.claimTicket(claim) : api.ticket(code!))
      .then(() => {
        toast(t.fan.ticketOk);
        onVerified?.();
      })
      .catch(() => toast(t.fan.ticketBad))
      .finally(() => {
        setBusy(false);
        router.replace(rest.toString() ? `${path}?${rest}` : path, { scroll: false });
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return busy;
}
