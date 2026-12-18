import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppHeader } from "@/components/app-header";
import { BillDrawer } from "@/components/bill-drawer";
import { Notices } from "@/components/notices";
import { SessionProvider } from "@/components/session-provider";
import { StatusBanners } from "@/components/status-banners";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Bill Bouncer: stops fake supplier bills before anyone pays them",
  description:
    "Bill Bouncer checks every supplier bill, stops the fake ones, and lines up the real ones for the owner to sign. A demo for a fictional HVAC business; no real money moves.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <SessionProvider>
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:shadow"
          >
            Skip to content
          </a>
          <AppHeader />
          <StatusBanners />
          <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
            {children}
          </main>
          <footer className="border-t border-slate-200 py-6 text-center text-xs text-slate-500">
            Kettle Creek Heating &amp; Air is a made-up business. Payments go to a sandbox bank; no real money moves.
          </footer>
          <BillDrawer />
          <Notices />
        </SessionProvider>
      </body>
    </html>
  );
}
