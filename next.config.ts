import type { NextConfig } from "next";
import { networkInterfaces } from "node:os";

// Phones on the same Wi-Fi open the app by the laptop's LAN IP (QR on /radar and /break-screen).
const lan = Object.values(networkInterfaces())
  .flat()
  .filter((n) => n && n.family === "IPv4" && !n.internal)
  .map((n) => n!.address);

const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  // Release artwork comes from the platforms (YouTube / SoundCloud / Spotify / Apple Music CDNs).
  "img-src 'self' data: blob: https:",
  // Only the four official players may be embedded.
  "frame-src https://www.youtube-nocookie.com https://www.youtube.com https://w.soundcloud.com https://open.spotify.com https://embed.music.apple.com",
  "media-src 'self' blob: data: https:",
  "connect-src 'self' https:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
];

const config: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  devIndicators: false,
  reactStrictMode: true,
  poweredByHeader: false,
  allowedDevOrigins: lan,
  images: { unoptimized: true },
  serverExternalPackages: ["pg"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default config;
