import type { Metadata } from 'next';

import { LandingPage } from '@/components/landing-page';
import { resolveAppLocale } from '@/config/locale';

const metadataByLocale = {
  en: {
    title: 'Google Flow 视频工作台',
    description:
      '基于 Open Canvas 与 gflow CLI/MCP 的浅色紧凑 Google Flow 视频创作工作台。',
  },
  zh: {
    title: 'Google Flow 视频工作台',
    description:
      '基于 Open Canvas 与 gflow CLI/MCP 的浅色紧凑 Google Flow 视频创作工作台。',
  },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale: rawLocale } = await params;
  const locale = resolveAppLocale(rawLocale);
  const metadata = metadataByLocale[locale];

  return {
    title: metadata.title,
    description: metadata.description,
  };
}

export default async function HomePage() {
  return <LandingPage />;
}
