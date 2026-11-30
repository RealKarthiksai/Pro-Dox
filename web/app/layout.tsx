import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import "./globals.css";
import { Providers } from "@/components/Providers";

export const metadata: Metadata = {
  title: "Pro-Dox",
  description: "Documentation your team and your AI assistants can trust",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <div aria-hidden="true" className="bg-dots pointer-events-none fixed inset-x-0 top-0 -z-10 h-[28rem]" />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
