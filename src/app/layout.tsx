import type { Metadata, Viewport } from "next";
import { Space_Grotesk, Hanken_Grotesk, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { Providers } from "./providers";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { JsonLd, organizationSchema, websiteSchema } from "@/components/seo/JsonLd";
import { GoogleTagManager } from "@next/third-parties/google";
import { APP_DESCRIPTION, APP_KEYWORDS, APP_NAME, APP_SUMMARY, APP_TAGLINE, BASE_APP_ID, ENVELOP_URL, GTM_ID, SITE_URL } from "@config/app";

// Redesign typography: Space Grotesk (display), Hanken Grotesk (body), JetBrains Mono (data).
const display = Space_Grotesk({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-display" });
const sans = Hanken_Grotesk({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-sans" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-mono" });

const TITLE = `${APP_NAME} — ${APP_TAGLINE}`;

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: TITLE, template: `%s — ${APP_NAME}` },
  description: APP_DESCRIPTION,
  applicationName: APP_NAME,
  keywords: APP_KEYWORDS,
  authors: [{ name: "Envelop", url: ENVELOP_URL }],
  creator: "Envelop",
  alternates: { canonical: "/" },
  openGraph: { type: "website", siteName: APP_NAME, url: SITE_URL, title: TITLE, description: APP_DESCRIPTION },
  twitter: { card: "summary_large_image", title: TITLE, description: APP_SUMMARY },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1, "max-video-preview": -1 },
  },
  // app/icon.svg and app/apple-icon.tsx are picked up automatically; app/opengraph-image.tsx supplies OG/Twitter images.
  other: { "base:app_id": BASE_APP_ID },
};

export const viewport: Viewport = { themeColor: "#0C0F14", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      {GTM_ID && <GoogleTagManager gtmId={GTM_ID} />}
      <body className="flex min-h-screen flex-col bg-bg font-sans text-tx antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-accent focus:px-3 focus:py-2 focus:text-[#03110C]"
        >
          Skip to content
        </a>
        <Providers>
          <Header />
          <main id="main" className="mx-auto w-full max-w-[1160px] flex-1 px-7 py-12">
            {children}
          </main>
          <Footer />
        </Providers>
        <JsonLd data={organizationSchema()} />
        <JsonLd data={websiteSchema()} />
      </body>
    </html>
  );
}
