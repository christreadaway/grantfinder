import type { Metadata } from "next";
import "./globals.css";

/** Applies the saved light theme (lib/theme.ts) before the first paint. The setup page and the writer are dark only. */
const THEME_SCRIPT = `try{if(localStorage.getItem('grantfinder_theme')==='light'&&/^\\/($|today|opportunities|projects|organization|correspondence|awards|dashboard|writer)/.test(location.pathname))document.documentElement.classList.add('light')}catch(e){}`;

/** Lets a form with unsaved typing see the Back button before the router does (watchBack in components/workspace/hooks.ts). Listeners on the window run in the order they were added, so this one has to be first. */
const BACK_SCRIPT = `addEventListener('popstate',function(e){if(window.grantfinderBack)window.grantfinderBack(e)});`;

export const metadata: Metadata = {
  title: "GrantFinder AI",
  description: "Intelligent grant discovery and matching platform for Catholic parishes and schools",
  keywords: ["grants", "Catholic", "parish", "school", "funding", "AI"],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT + BACK_SCRIPT }} />
      </head>
      <body className="antialiased min-h-screen">
        {children}
      </body>
    </html>
  );
}
