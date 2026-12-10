import './globals.css';
import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { ThemeProvider } from '@/lib/theme-context';
import { SidebarProvider } from '@/lib/sidebar-context';
import { AuthProvider } from '@/lib/auth-context';
import AppShell from '@/components/AppShell';
import AppChrome from '@/components/AppChrome';
import ClarityScript from '@/components/ClarityScript';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Ocreda: You don\'t look for notes, they come to you',
  description: 'You shouldn\'t have to struggle to remember your own knowledge',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var p=localStorage.getItem('theme-pref');var t=p==='light'?'light':p==='dark'?'dark':window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.classList.add(t);}catch(e){document.documentElement.classList.add('dark');}})();`,
          }}
        />
      </head>
      {/* data-clarity-mask: Microsoft Clarity records no text from any page (see ClarityScript). */}
      <body className={inter.className} data-clarity-mask="True">
        <ThemeProvider>
          <AuthProvider>
            <SidebarProvider>
              <AppChrome>
                <AppShell>{children}</AppShell>
              </AppChrome>
            </SidebarProvider>
          </AuthProvider>
        </ThemeProvider>
        <ClarityScript />
      </body>
    </html>
  );
}
