import type { Metadata } from 'next';
import { getLocale, getMessages } from 'next-intl/server';
import { NextIntlClientProvider } from 'next-intl';
import { Toaster } from 'sonner';

import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Google Flow 视频工作台',
    template: '%s | Google Flow 视频工作台',
  },
  description:
    '基于 Open Canvas + gflow CLI/MCP 的本地优先 Google Flow 视频创作工作台，支持 Nano Banana 生图、Omni 1.2 / Veo 3.1 Lite 视频、Edge TTS 配音与本地 FFmpeg 无积分拼接。',
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  const messages = await getMessages();

  return (
    <html lang={locale}>
      <body className="bg-slate-50 text-slate-900">
        <NextIntlClientProvider messages={messages}>
          {children}
          <Toaster theme="light" richColors position="bottom-right" />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
