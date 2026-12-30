import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PWAProvider } from "@/components/pwa-provider";
import { SyncProvider } from "@/components/sync-provider";
import { InstallPrompt } from "@/components/install-prompt";

export const metadata: Metadata = {
  title: "Munuki link Bar POS",
  description: "Munuki link Bar POS — Inventory, Sales, Purchases, Expenses, HR & More",
  generator: "Munuki link Bar POS",
  creator: "Munuki link Bar",
  manifest: "/manifest.json",
  icons: {
    icon: ["/icons/icon-192.png", "/icons/icon.svg"],
    apple: "/icons/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Munuki link Bar POS",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#04050c" },
    { media: "(prefers-color-scheme: dark)", color: "#04050c" },
  ],
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
        <link rel="icon" href="/icons/icon.svg" type="image/svg+xml" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
      </head>
      <body className="antialiased min-h-screen bg-background text-foreground">
        <PWAProvider>
          <SyncProvider />
          {children}
        </PWAProvider>
        <InstallPrompt />
      </body>
    </html>
  );
}
