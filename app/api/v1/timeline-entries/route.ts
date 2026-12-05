import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getUserFromApiRequest } from '@/lib/auth';
import { Errors } from '@/lib/api-errors';
import { createTimelineEntry } from '@/lib/create-timeline-entry';
import { timelineVisibleEntryWhere } from '@/lib/entry-types';
import { serializeTimelineEntry } from '@/lib/serializers';
import { isUuid } from '@/lib/uuid';

// FR-11-FR-15, AD-1: TimelineEntry CRUD, mirroring app/api/v1/sections'
// Route Handler conventions exactly (UUID checks, error handling,
// revalidatePath for the Timeline). AD-1: `entry_type` selects exactly one
// Zod schema (lib/entry-types/*.schema.ts) that validates the whole body,
// shared fields and type_details alike -- no shape is inferred here.

export async function GET(request: NextRequest) {
  const user = await getUserFromApiRequest(request);
  if (!user) return Errors.unauthorized();

  const tripId = request.nextUrl.searchParams.get('tripId');
  if (!tripId) return Errors.validation('tripId query parameter is required');
  if (!isUuid(tripId)) return Errors.validation('tripId query parameter must be a valid UUID');

  const entries = await prisma.timelineEntry.findMany({
    // AD-10: a Draft Blog Post (`publishedAt IS NULL`) is unconditionally
    // excluded from this list, for every authenticated User -- not just
    // Guests. `timelineVisibleEntryWhere()` is the one shared predicate for
    // this (see its definition), also used by the Timeline Server
    // Component, so the two read paths can't drift.
    where: { tripId, ...timelineVisibleEntryWhere() },
    orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
  });
  return NextResponse.json(entries.map(serializeTimelineEntry));
}

export async function POST(request: NextRequest) {
  const user = await getUserFromApiRequest(request);
  if (!user) return Errors.unauthorized();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Errors.validation('Request body must be valid JSON');
  }

  return createTimelineEntry(body);
}
