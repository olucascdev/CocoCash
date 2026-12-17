import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Red_Hat_Display } from "next/font/google";
import "./globals.css";
import { SessionProvider } from "@/features/auth/SessionProvider";
import { Announcer } from "@/components/Announcer";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";

// Fonte baixada no build e servida localmente (funciona offline).
const sans = Instrument_Sans({ subsets: ["latin"], variable: "--font-instrument", display: "swap" });
const display = Red_Hat_Display({ subsets: ["latin"], variable: "--font-redhat", display: "swap" });

export const metadata: Metadata = {
  title: "CocoCash",
  description: "Registre suas vendas falando o valor.",
  applicationName: "CocoCash",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "CocoCash", statusBarStyle: "black-translucent" },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#12140c",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="pt-BR" className={`${sans.variable} ${display.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <Announcer>
          <SessionProvider>{children}</SessionProvider>
        </Announcer>
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
