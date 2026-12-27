import { Barlow_Condensed, Inter } from "next/font/google";
import PwaRegister from "@/components/PwaRegister";
import "./globals.css";

const barlowCondensed = Barlow_Condensed({
  variable: "--font-display",
  subsets: ["latin"],
  weight: ["600", "700"],
});

const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata = {
  title: "Krikbuzz Live · AI Cricket Match Centre",
  description:
    "Real-time ball-by-ball cricket match centre with AI commentary, over predictions, fan chat, and offline scorecard.",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon-192.svg",
    apple: "/icon-192.svg",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Krikbuzz Live",
  },
};

export const viewport = {
  themeColor: "#1d4ed8",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }) {
  return (
    <html
      lang="en"
      className={`${barlowCondensed.variable} ${inter.variable} h-full antialiased`}
    >
      <body className="min-h-full bg-[#F8FAFC] text-[#0F172A] selection:bg-blue-500/20">
        {children}
        <PwaRegister />
      </body>
    </html>
  );
}
