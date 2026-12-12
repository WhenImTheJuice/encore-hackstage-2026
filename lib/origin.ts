"use client";
// Public base URL for QR codes: NEXT_PUBLIC_APP_BASE_URL (LAN / tunnel) or the laptop's LAN IP.
import { useEffect, useState } from "react";

export function usePublicOrigin() {
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    const env = process.env.NEXT_PUBLIC_APP_BASE_URL;
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    if (!local) return setOrigin(location.origin);
    if (env && !/localhost|127\.0\.0\.1/.test(env)) return setOrigin(env.replace(/\/+$/, ""));
    fetch("/api/lan", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { origin: string | null }) => setOrigin(d.origin ?? location.origin))
      .catch(() => setOrigin(location.origin));
  }, []);
  return origin;
}
