import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { sniffMimeType } from '@/lib/remote-media';
import { chatFileTypes, maxChatFileBytes, maxChatFileTotalBytes, maxChatFiles } from './chat-attachment-limits';

export const chatAttachmentSelect = {
  id: true, filename: true, mimeType: true, sizeBytes: true,
} satisfies Prisma.PlannerChatAttachmentSelect;

export const chatAttachmentSummary = {
  select: chatAttachmentSelect, orderBy: { position: 'asc' },
} satisfies Prisma.PlannerChatMessageInclude['attachments'];

export type ChatAttachmentSummary = Prisma.PlannerChatAttachmentGetPayload<{ select: typeof chatAttachmentSelect }>;

const fileExtensions: Record<string, RegExp> = {
  'application/pdf': /\.pdf$/i,
  'image/jpeg': /\.jpe?g$/i,
  'image/png': /\.png$/i,
  'image/webp': /\.webp$/i,
};
const expectedExtensions: Record<string, string> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
};

function normalizeName(name: string, mimeType: string) {
  const clean = name.split(/[\\/]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160);
  if (clean && fileExtensions[mimeType].test(clean)) return clean;
  const stem = clean?.replace(/\.[^.]*$/, '').trim() || 'attachment';
  return stem + '.' + expectedExtensions[mimeType];
}

function hasFileEnvelope(bytes: Buffer, mimeType: string): boolean {
  switch (mimeType) {
    case 'application/pdf':
      return /^%PDF-\d\.\d/.test(bytes.toString('latin1', 0, 8)) &&
        bytes.subarray(Math.max(0, bytes.length - 4096)).includes(Buffer.from('%%EOF'));
    case 'image/png':
      return bytes.length >= 45 && bytes.toString('latin1', 12, 16) === 'IHDR' &&
        bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0;
    case 'image/jpeg':
      return bytes.length >= 16 && bytes.includes(Buffer.from([0xff, 0xd9]), 3);
    case 'image/webp':
      return bytes.length >= 20 && bytes.readUInt32LE(4) + 8 === bytes.length;
    default:
      return false;
  }
}

const multipartLimit = maxChatFileTotalBytes + 64 * 1024;
const formSchema = z.object({ id: z.string().uuid(), text: z.string().trim().max(4000) });

export async function chatMultipart(request: Request) {
  const size = Number(request.headers.get('content-length'));
  if (size > multipartLimit) return { error: 'attachment_limit', status: 413 } as const;

  const reader = request.body?.getReader();
  if (!reader) return { error: 'invalid_request', status: 400 } as const;
  const chunks: Uint8Array[] = [];
  let length = 0;
  let form: FormData;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > multipartLimit) {
        await reader.cancel();
        return { error: 'attachment_limit', status: 413 } as const;
      }
      chunks.push(value);
    }
    form = await new Response(new Uint8Array(Buffer.concat(chunks, length)), {
      headers: { 'Content-Type': request.headers.get('content-type')! },
    }).formData();
  } catch {
    return { error: 'invalid_request', status: 400 } as const;
  } finally { reader.releaseLock(); }

  const parsed = formSchema.safeParse({ id: form.get('id'), text: form.get('text') ?? '' });
  const files = form.getAll('files');
  if (!parsed.success || !files.length || files.some((file) => !(file instanceof File))) {
    return { error: 'invalid_request', status: 400 } as const;
  }
  if (files.length > maxChatFiles) return { error: 'attachment_limit', status: 413 } as const;

  let total = 0;
  const attachments: Prisma.PlannerChatAttachmentCreateWithoutMessageInput[] = [];
  for (const [position, file] of (files as File[]).entries()) {
    total += file.size;
    if (file.size > maxChatFileBytes || total > maxChatFileTotalBytes) {
      return { error: 'attachment_limit', status: 413 } as const;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const mimeType = sniffMimeType(buffer);
    if (!mimeType || !chatFileTypes.includes(mimeType) || !hasFileEnvelope(buffer, mimeType)) {
      return { error: 'attachment_type', status: 415 } as const;
    }
    attachments.push({ filename: normalizeName(file.name, mimeType), mimeType, sizeBytes: file.size, bytes, position });
  }
  return { input: { ...parsed.data, type: 'message' as const }, attachments };
}

export function asOpenAiAttachment(attachment: { filename: string; mimeType: string; bytes: Uint8Array }) {
  const data = `data:${attachment.mimeType};base64,${Buffer.from(attachment.bytes).toString('base64')}`;
  if (attachment.mimeType === 'application/pdf') {
    // The provider uses the filename extension for format detection.
    const filename = /\.pdf$/i.test(attachment.filename) ? attachment.filename : attachment.filename + '.pdf';
    return { type: 'input_file', filename, file_data: data, detail: 'high' };
  }
  return { type: 'input_image', image_url: data, detail: 'high' };
}
