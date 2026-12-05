import type { NextRequest } from 'next/server';
import { getUserFromApiRequest } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { isUuid } from '@/lib/uuid';

export async function GET(request: NextRequest, context: {
  params: Promise<{ tripId: string; attachmentId: string }>;
}) {
  if (!await getUserFromApiRequest(request)) return new Response(null, { status: 401 });
  const { tripId, attachmentId } = await context.params;
  if (!isUuid(tripId) || !isUuid(attachmentId)) return new Response(null, { status: 404 });

  const file = await prisma.plannerChatAttachment.findFirst({
    where: { id: attachmentId, message: { tripId } },
  });
  if (!file) return new Response(null, { status: 404 });
  const name = encodeURIComponent(file.filename.toWellFormed()).replace(/['()*]/g,
    (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase());
  const disposition = file.mimeType.startsWith('image/') ? 'inline' : 'attachment';
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'Content-Type': file.mimeType,
      'Content-Length': String(file.sizeBytes),
      'Content-Disposition': `${disposition}; filename*=UTF-8''${name}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
