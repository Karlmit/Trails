import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse, type NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/prisma';
import { getUserFromApiRequest } from '@/lib/auth';
import { Errors } from '@/lib/api-errors';
import {
  ALLOWED_MIME_TYPES,
  buildUploadPath,
  isAllowedMimeType,
  isBlogVideoMimeType,
  isPhotoOwnerType,
  MAX_MULTIPART_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  PHOTO_OWNER_TYPES,
  type PhotoOwnerType,
} from '@/lib/photos';
import { fetchRemoteFile } from '@/lib/remote-media';
import { serializePhoto } from '@/lib/serializers';
import { isForeignKeyViolationError } from '@/lib/db-errors';
import { isUuid } from '@/lib/uuid';
import { entryDetailHref, timelineVisibleEntryWhere } from '@/lib/entry-types';

// Same generous cap on the stored, unsanitized original filename as
// app/api/v1/attachments/route.ts.
const MAX_ORIGINAL_FILENAME_LENGTH = 255;

// FR-3/FR-15/FR-16/FR-26/FR-28, spec-tags-links-photos: Photo upload
// (multipart) + list, mirroring app/api/v1/attachments' Route Handler shape
// closely (same auth/validation/disk-write/revalidate conventions), with
// two differences: (1) the image-only MIME allowlist (lib/photos.ts) and
// (2) IDEA is a valid ownerType here (Attachments deliberately exclude it
// per FR-16; Photos don't). This GET/POST pair stays ordinary
// requireAuth -- never added to proxy.ts's Guest allowlist. Only
// [photoId]/file/route.ts (streaming actual bytes for an <img src>) needs
// that exception; the two Guest-eligible pages
// (app/(web)/trips/[tripId]/entries/[entryId]/page.tsx,
// blog/[entryId]/page.tsx) query Photos directly via Prisma and pass an
// already-`filterForViewer`-filtered list into PhotoGallery as
// `initialPhotos`, so PhotoGallery never needs to call this GET itself when
// rendered for a Guest.

/**
 * Resolves `tripId` from the owner row per AD-5. `entryType` is only
 * meaningful for a TIMELINE_ENTRY owner (same as
 * app/api/v1/attachments/route.ts's identically-named helper) -- Idea/
 * ImportantInfo have no entryType concept, so that field is simply omitted.
 */
async function resolveOwnerTripId(
  ownerType: PhotoOwnerType,
  ownerId: string,
): Promise<{ tripId: string; entryType?: string } | null> {
  if (ownerType === 'TIMELINE_ENTRY') {
    const entry = await prisma.timelineEntry.findUnique({ where: { id: ownerId } });
    if (!entry) return null;
    return { tripId: entry.tripId, entryType: entry.entryType };
  }
  if (ownerType === 'IDEA') {
    const idea = await prisma.idea.findUnique({ where: { id: ownerId } });
    if (!idea) return null;
    return { tripId: idea.tripId };
  }
  if (ownerType === 'IMPORTANT_INFO') {
    const item = await prisma.importantInfo.findUnique({ where: { id: ownerId } });
    if (!item) return null;
    return { tripId: item.tripId };
  }
  return null;
}

function revalidateForOwner(tripId: string, ownerType: PhotoOwnerType, ownerId: string, entryType?: string) {
  if (ownerType === 'TIMELINE_ENTRY' && entryType) {
    revalidatePath(entryDetailHref(tripId, entryType, ownerId));
    // A Cover Photo also renders as a thumbnail on BlogPostCard (spec's
    // "Scope of 'list view thumbnail'") -- the Blog list is the only
    // card-shaped list view TimelineEntry-owned Photos can affect.
    if (entryType === 'BLOG_POST') revalidatePath(`/trips/${tripId}/blog`);
  }
  if (ownerType === 'IDEA') {
    revalidatePath(`/trips/${tripId}/ideas`);
  }
  if (ownerType === 'IMPORTANT_INFO') {
    revalidatePath(`/trips/${tripId}/important-info`);
  }
}

export async function GET(request: NextRequest) {
  const user = await getUserFromApiRequest(request);
  if (!user) return Errors.unauthorized();

  const tripId = request.nextUrl.searchParams.get('tripId');
  const ownerType = request.nextUrl.searchParams.get('ownerType');
  const ownerId = request.nextUrl.searchParams.get('ownerId');

  // Two supported query shapes, mirroring app/api/v1/attachments/route.ts:
  // `?tripId=` (a Trip-wide aggregate -- the mobile client's offline-caching
  // enumeration path) or `?ownerType=&ownerId=` (a single owner's Photo list,
  // deliberately unfiltered so a Draft Blog Post's own editing surface can
  // still see and manage its Photos before publishing).
  if (tripId) {
    if (!isUuid(tripId)) return Errors.validation('tripId query parameter must be a valid UUID');
    // Same AD-10 stable-API-surface reasoning as Attachments' tripId branch:
    // never leak a Draft Blog Post's Photos through this aggregate. Only
    // TIMELINE_ENTRY-owned Photos can belong to a Blog Post -- IDEA/
    // IMPORTANT_INFO-owned Photos have no draft/publish state and pass
    // through untouched.
    const visibleEntryIds = (
      await prisma.timelineEntry.findMany({
        where: { tripId, ...timelineVisibleEntryWhere() },
        select: { id: true },
      })
    ).map((entry) => entry.id);
    const photos = await prisma.photo.findMany({
      where: {
        tripId,
        OR: [
          { ownerType: { not: 'TIMELINE_ENTRY' } },
          { ownerType: 'TIMELINE_ENTRY', ownerId: { in: visibleEntryIds } },
        ],
      },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
    });
    return NextResponse.json(photos.map(serializePhoto));
  }

  if (!ownerType || !ownerId) {
    return Errors.validation(
      'Either a tripId query parameter, or both ownerType and ownerId query parameters, are required',
    );
  }
  if (!isPhotoOwnerType(ownerType)) {
    return Errors.validation(`ownerType must be one of: ${PHOTO_OWNER_TYPES.join(', ')}`);
  }
  if (!isUuid(ownerId)) return Errors.validation('ownerId query parameter must be a valid UUID');

  const photos = await prisma.photo.findMany({
    where: { ownerId, ownerType: ownerType === 'TIMELINE_ENTRY' ? { in: ['TIMELINE_ENTRY', 'IDEA'] } : ownerType },
    orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
  });
  return NextResponse.json(photos.map(serializePhoto));
}

/**
 * The shared tail every intake path ends in: resolve the owner's Trip, write
 * the bytes at AD-5's path shape, insert the row, revalidate. Extracted when
 * URL import was added (below) so the multipart and the URL paths cannot
 * drift on the disk layout, the orphan-file cleanup, or which pages get
 * revalidated -- they differ only in *where the bytes came from*.
 */
async function createPhotoFromBytes(input: {
  ownerType: PhotoOwnerType;
  ownerId: string;
  bytes: Buffer;
  mimeType: string;
  originalFilename: string;
  isPrivate: boolean;
}) {
  const { ownerType, ownerId, bytes, mimeType, originalFilename, isPrivate } = input;

  const owner = await resolveOwnerTripId(ownerType, ownerId);
  if (!owner) return Errors.notFound('Owner not found');
  if (isBlogVideoMimeType(mimeType) && owner.entryType !== 'BLOG_POST') {
    return Errors.validation('Videos can only be uploaded to blog posts');
  }

  const filePath = buildUploadPath(owner.tripId, ownerType, ownerId, originalFilename);

  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, bytes);

  try {
    const photo = await prisma.photo.create({
      data: {
        tripId: owner.tripId,
        ownerType,
        ownerId,
        filePath,
        mimeType,
        sizeBytes: BigInt(bytes.byteLength),
        originalFilename,
        isPrivate,
      },
    });

    revalidateForOwner(owner.tripId, ownerType, ownerId, owner.entryType);

    return NextResponse.json(serializePhoto(photo), { status: 201 });
  } catch (err) {
    // Same orphan-file cleanup as app/api/v1/attachments/route.ts: the owner
    // row existed at the lookup above but was deleted before this insert
    // committed.
    await unlink(filePath).catch(() => {});
    if (isForeignKeyViolationError(err)) return Errors.notFound('Owner not found');
    throw err;
  }
}

/**
 * User-requested: "make it so anywhere I can upload a photo it's also
 * possible to just post an image URL, that way the user does not have to
 * actually download the photo first."
 *
 * A second intake shape on this same endpoint, selected by Content-Type
 * (`application/json` here, `multipart/form-data` below) rather than a
 * separate route -- the two produce an identical Photo row, and every caller
 * (PhotoGallery's URL field, RichTextEditor's blog images, the Android
 * clients) already knows this URL. The remote bytes are fetched *server*-
 * side and stored like any upload; see lib/remote-media.ts for why this is
 * an import rather than a stored third-party reference, and for the SSRF
 * guard that outbound fetch needs.
 */
async function postFromUrl(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Errors.validation('Request body must be valid JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return Errors.validation('Request body must be a JSON object');
  }
  const { ownerType, ownerId, sourceUrl, isPrivate } = body as Record<string, unknown>;

  if (typeof ownerType !== 'string' || !isPhotoOwnerType(ownerType)) {
    return Errors.validation(`ownerType must be one of: ${PHOTO_OWNER_TYPES.join(', ')}`);
  }
  if (typeof ownerId !== 'string' || !isUuid(ownerId)) {
    return Errors.validation('ownerId must be a valid UUID');
  }
  if (typeof sourceUrl !== 'string' || sourceUrl.trim().length === 0) {
    return Errors.validation('sourceUrl is required');
  }

  const fetched = await fetchRemoteFile(sourceUrl, {
    allowedMimeTypes: ALLOWED_MIME_TYPES,
    maxBytes: MAX_UPLOAD_BYTES,
    fallbackBasename: 'photo',
  });
  if (!fetched.ok) return Errors.validation(fetched.message);

  return createPhotoFromBytes({
    ownerType,
    ownerId,
    bytes: fetched.bytes,
    mimeType: fetched.mimeType,
    // `filenameFromUrl` already caps its own length well under this limit,
    // so no MAX_ORIGINAL_FILENAME_LENGTH check is needed on this path.
    originalFilename: fetched.filename,
    isPrivate: isPrivate === true,
  });
}

export async function POST(request: NextRequest) {
  const user = await getUserFromApiRequest(request);
  if (!user) return Errors.unauthorized();

  if ((request.headers.get('content-type') ?? '').includes('application/json')) {
    return postFromUrl(request);
  }

  // Same declared-Content-Length pre-check as app/api/v1/attachments/route.ts.
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_MULTIPART_UPLOAD_BYTES) {
    return Errors.validation(`Request exceeds the maximum upload size of ${MAX_UPLOAD_BYTES} bytes`);
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Errors.validation('Request body must be multipart/form-data');
  }

  const ownerTypeValue = formData.get('ownerType');
  const ownerIdValue = formData.get('ownerId');
  const fileValue = formData.get('file');
  const isPrivateValue = formData.get('isPrivate');

  if (typeof ownerTypeValue !== 'string' || !isPhotoOwnerType(ownerTypeValue)) {
    return Errors.validation(`ownerType must be one of: ${PHOTO_OWNER_TYPES.join(', ')}`);
  }
  if (typeof ownerIdValue !== 'string' || !isUuid(ownerIdValue)) {
    return Errors.validation('ownerId must be a valid UUID');
  }
  if (!(fileValue instanceof File)) {
    return Errors.validation('A file part is required');
  }

  const ownerType = ownerTypeValue;
  const ownerId = ownerIdValue;
  const file = fileValue;
  // Optional at upload time (defaults false) -- there's no separate
  // "mark private" route (unlike the dedicated primary/route.ts for
  // isPrimary), so PATCH .../[photoId] also accepts isPrivate for toggling
  // it after upload.
  const isPrivate = isPrivateValue === 'true';

  // I/O matrix: "Upload a Photo -- Valid JPEG/PNG -- 201 ... Unsupported
  // format -- Rejected before any write, 400, same as Attachments."
  if (!isAllowedMimeType(file.type) && !isBlogVideoMimeType(file.type)) {
    return Errors.validation(
      `Unsupported file type "${file.type || 'unknown'}". Allowed types: ${ALLOWED_MIME_TYPES.join(', ')}`,
    );
  }
  if (file.size === 0) {
    return Errors.validation('Uploaded file is empty');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return Errors.validation(`File exceeds the maximum upload size of ${MAX_UPLOAD_BYTES} bytes`);
  }
  if (file.name.length > MAX_ORIGINAL_FILENAME_LENGTH) {
    return Errors.validation(`Filename exceeds the maximum length of ${MAX_ORIGINAL_FILENAME_LENGTH} characters`);
  }

  return createPhotoFromBytes({
    ownerType,
    ownerId,
    bytes: Buffer.from(await file.arrayBuffer()),
    mimeType: file.type,
    originalFilename: file.name,
    isPrivate,
  });
}
