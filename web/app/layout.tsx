import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import localFont from "next/font/local";
import "./globals.css";
import { Providers } from "@/components/Providers";

const display = localFont({ src: "../node_modules/@fontsource-variable/gabarito/files/gabarito-latin-wght-normal.woff2", variable: "--font-display", weight: "400 900", display: "swap" });
const reading = localFont({ src: "../node_modules/@fontsource-variable/literata/files/literata-latin-wght-normal.woff2", variable: "--font-reading", weight: "200 900", display: "swap", preload: false, adjustFontFallback: "Times New Roman" });
// Loaded from the geist package's file, because its own export always preloads and only Geist and Gabarito may.
const mono = localFont({ src: "../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2", variable: "--font-geist-mono", weight: "100 900", display: "swap", preload: false, adjustFontFallback: false, fallback: ["ui-monospace", "Menlo", "Consolas", "monospace"] });

export const metadata: Metadata = {
  title: "Pro-Dox",
  description: "Documentation your team and your AI assistants can trust",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "dark",
  themeColor: "#07080C",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${mono.variable} ${display.variable} ${reading.variable}`}>
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
