import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import "@fontsource-variable/inter";
import "./globals.css";
import "./screens.css";
import { Shell } from "@/components/Shell";
import { APP_NAME } from "@/lib/copy";

export const metadata: Metadata = {
  title: APP_NAME,
  description: "Descoperă muzică nouă după sunet.",
  appleWebApp: { capable: true, title: APP_NAME, statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#050505",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const stored = (await cookies()).get("encore_role")?.value;
  const initialRole = stored === "artist" || stored === "label" ? stored : "fan";
  return (
    <html lang="ro">
      <body>
        <Shell initialRole={initialRole}>{children}</Shell>
      </body>
    </html>
  );
}
