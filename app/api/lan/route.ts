// LAN address for the QR code, so phones on the same Wi-Fi can open /vote.
import { NextResponse } from "next/server";
import { networkInterfaces } from "node:os";
import { enforceRateLimit } from "@/server/security/api-response";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  const limited = enforceRateLimit(req, "lan:get", 60, 60_000);
  if (limited) return limited;
  const port = new URL(req.url).port || "3000";
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((n) => n && n.family === "IPv4" && !n.internal)
    .map((n) => n!.address);
  const preferred = ips.find((ip) => ip.startsWith("192.168.")) ?? ips.find((ip) => ip.startsWith("10.")) ?? ips[0];
  return NextResponse.json({ origin: preferred ? `http://${preferred}:${port}` : null });
}
