import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { Footer } from "@/components/Footer";
import { JsonLd, organizationSchema, websiteSchema } from "@/components/seo/JsonLd";
import { GlobalReporting } from "@/components/GlobalReporting";
import { MigrateFromLegacy } from "@/components/MigrateFromLegacy";
import { DeferredGtm } from "@/components/seo/DeferredGtm";
import { gtmInitSnippet } from "@/lib/gtmLoader";
import { APP_DESCRIPTION, APP_KEYWORDS, APP_NAME, APP_SUMMARY, APP_TAGLINE, BASE_APP_ID, ENVELOP_URL, GTM_ID, SITE_URL } from "@config/app";

// Redesign typography: Space Grotesk (display), Hanken Grotesk (body), JetBrains Mono (data).
//
// Файлы лежат в репозитории, а не тянутся с fonts.gstatic.com. Причина не эстетическая: с
// `next/font/google` шрифты скачиваются НА ЭТАПЕ СБОРКИ, и у Turbopack недоставленный .woff2
// деградирует не в предупреждение, а в `Module not found`. Один 404 у Google 2026-08-11 превратился
// в 18 ошибок и остановленную сборку — визуальный сьют не собрал приложение и молчал шесть суток,
// а тот же отказ роняет сборку образа в `deploy`. Успех сборки не должен зависеть от доступности
// чужого хоста.
//
// Все три файла — ВАРИАТИВНЫЕ, латиница: одно семейство = один файл на все веса, поэтому
// перечислять `weight` больше не нужно, а диапазон объявляется строкой. Взяты из `deck/src/fonts/`,
// где та же проблема была решена неделей раньше.
const display = localFont({
  src: "./fonts/space-grotesk-latin.woff2",
  weight: "400 700",
  display: "swap",
  variable: "--font-display",
});
const sans = localFont({
  src: "./fonts/hanken-grotesk-latin.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-sans",
});
const mono = localFont({
  src: "./fonts/jetbrains-mono-latin.woff2",
  weight: "100 800",
  display: "swap",
  variable: "--font-mono",
});

const TITLE = `${APP_NAME} — ${APP_TAGLINE}`;

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: TITLE, template: `%s — ${APP_NAME}` },
  description: APP_DESCRIPTION,
  applicationName: APP_NAME,
  keywords: APP_KEYWORDS,
  authors: [{ name: "Envelop", url: ENVELOP_URL }],
  creator: "iber.dev",
  alternates: { canonical: "/" },
  openGraph: { type: "website", siteName: APP_NAME, url: SITE_URL, title: TITLE, description: APP_DESCRIPTION },
  twitter: { card: "summary_large_image", title: TITLE, description: APP_SUMMARY },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1, "max-video-preview": -1 },
  },
  // app/icon.svg and app/apple-icon.png are picked up automatically; app/opengraph-image.png and twitter-image.png are the social cards (growth/brand/depilot in qa-workspace builds them).
  other: { "base:app_id": BASE_APP_ID },
};

export const viewport: Viewport = { themeColor: "#0C0F14", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      <body className="flex min-h-screen flex-col bg-bg font-sans text-tx antialiased">
        {/* dataLayer bootstrap first, so track() calls queue; gtm.js itself loads late (task_178). */}
        {GTM_ID && <script id="gtm-init" dangerouslySetInnerHTML={{ __html: gtmInitSnippet() }} />}
        {GTM_ID && <DeferredGtm gtmId={GTM_ID} />}
        <GlobalReporting />
        <MigrateFromLegacy />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-accent focus:px-3 focus:py-2 focus:text-[#03110C]"
        >
          Skip to content
        </a>
        {/* Header and <main> come from the route group: wallet providers only under (app). */}
        {children}
        <Footer />
        <JsonLd data={organizationSchema()} />
        <JsonLd data={websiteSchema()} />
      </body>
    </html>
  );
}
