import type { ReactNode } from "react";

import "./globals.css";

export const metadata = {
  title: "Radio Days",
  description: "Admin on the local home server",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
