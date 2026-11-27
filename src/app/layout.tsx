import type { Metadata } from "next";
import { DM_Sans } from "next/font/google";
import "@/styles/tokens.css";
import "@/styles/globals.css";

const dmSans = DM_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-dm-sans",
});

export const metadata: Metadata = {
  title: "StitchTrack | Every detail, beautifully together",
  description:
    "A simpler way for independent tailors and small fashion studios to organize their work. StitchTrack is in development.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={dmSans.variable}>
      <body>{children}</body>
    </html>
  );
}
