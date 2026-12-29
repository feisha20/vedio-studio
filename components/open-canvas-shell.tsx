'use client';

import { StudioWorkspace } from '@/components/studio/studio-workspace';
import type { CanvasDocumentRecord } from '@/shared/lib/canvas/types';

export function OpenCanvasShell({
  initialCanvas,
}: {
  initialCanvas: CanvasDocumentRecord;
}) {
  return <StudioWorkspace initialCanvas={initialCanvas} />;
}
