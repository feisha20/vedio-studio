import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';

import {
  guessMimeTypeFromPath,
  resolveSafeLocalMediaPath,
} from '@/lib/storage/local';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function parseByteRange(rangeHeader: string | null, totalSize: number) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return null;
  }

  const raw = rangeHeader.slice('bytes='.length).split(',')[0].trim();
  const [startStr, endStr] = raw.split('-');
  if (!startStr && !endStr) {
    return null;
  }

  let start = 0;
  let end = totalSize - 1;

  if (!startStr && endStr) {
    const suffixLength = Number(endStr);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return 'invalid' as const;
    }
    start = Math.max(0, totalSize - suffixLength);
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
  }

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end >= totalSize ||
    start > end
  ) {
    return 'invalid' as const;
  }

  return { start, end };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const segments = (await params).path || [];
    const relPath = segments.map((part) => decodeURIComponent(part)).join('/');
    const { absPath } = resolveSafeLocalMediaPath(relPath);
    const info = await stat(absPath).catch(() => null);

    if (!info || !info.isFile()) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const mimeType = guessMimeTypeFromPath(absPath);
    const range = parseByteRange(request.headers.get('range'), info.size);

    if (range === 'invalid') {
      return new NextResponse(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${info.size}`,
          'Accept-Ranges': 'bytes',
        },
      });
    }

    if (range) {
      const chunkSize = range.end - range.start + 1;
      const nodeStream = createReadStream(absPath, {
        start: range.start,
        end: range.end,
      });
      const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

      return new NextResponse(webStream, {
        status: 206,
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(chunkSize),
          'Content-Range': `bytes ${range.start}-${range.end}/${info.size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=3600',
        },
      });
    }

    const nodeStream = createReadStream(absPath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

    return new NextResponse(webStream, {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(info.size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Invalid path' }, { status: 400 });
  }
}
