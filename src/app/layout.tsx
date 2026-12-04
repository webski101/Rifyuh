import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Rifyuh — which dollar should your agent pay in?",
  description:
    "Rifyuh reads CoinMarketCap's x402 payment menu and uses CoinMarketCap's own data to pick the safest stablecoin before an AI agent signs.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
