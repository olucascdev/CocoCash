import type { Metadata, Viewport } from "next";
import "./globals.css";
import { SessionProvider } from "@/features/auth/SessionProvider";
import { Announcer } from "@/components/Announcer";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";

export const metadata: Metadata = {
  title: "CocoCash",
  description: "Registre suas vendas falando o valor.",
  applicationName: "CocoCash",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "CocoCash", statusBarStyle: "default" },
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
  themeColor: "#17612d",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="pt-BR" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <Announcer>
          <SessionProvider>{children}</SessionProvider>
        </Announcer>
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
