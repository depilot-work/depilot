import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { Providers } from "./providers";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { APP_NAME, APP_TAGLINE } from "@config/app";

// Envelop brand font (vendored from design/main-app-wrapper).
const acherus = localFont({
  src: [
    { path: "./fonts/AcherusFeral-Light.woff2", weight: "300", style: "normal" },
    { path: "./fonts/AcherusFeral-Bold.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: `${APP_NAME} — ${APP_TAGLINE}`,
  description: APP_TAGLINE,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={acherus.variable}>
      <body className="flex min-h-screen flex-col bg-bg font-sans text-fg antialiased">
        <Providers>
          <Header />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">{children}</main>
          <Footer />
        </Providers>
      </body>
    </html>
  );
}
