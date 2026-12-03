import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Shell } from "@/components/shell";
import { countOwned, listAthletes, type AthleteRow } from "@/lib/db";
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
  title: {
    default: "the garage",
    template: "%s · tg",
  },
  description: "CrossFit for your garage gym.",
  applicationName: "the garage",
  appleWebApp: {
    capable: true,
    title: "tg",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eef2ef" },
    { media: "(prefers-color-scheme: dark)", color: "#070c12" },
  ],
  colorScheme: "light dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const THEME_SCRIPT = `
(function () {
  try {
    var saved = localStorage.getItem("tg-theme");
    var theme = saved === "light" || saved === "dark"
      ? saved
      : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    var color = theme === "dark" ? "#070c12" : "#eef2ef";
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var index = 0; index < metas.length; index += 1) metas[index].setAttribute("content", color);
  } catch (error) {
    document.documentElement.dataset.theme = "light";
  }
})();
`;

export const dynamic = "force-dynamic";

export default function RootLayout({ children }: LayoutProps<"/">) {
  let owned = 0;
  let members: AthleteRow[] = [];
  try {
    owned = countOwned();
    members = listAthletes();
  } catch {
    owned = 0;
    members = [];
  }
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <Shell owned={owned} members={members}>
          {children}
        </Shell>
      </body>
    </html>
  );
}
