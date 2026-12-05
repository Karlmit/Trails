import type { Prisma, TimelineEntry } from '@prisma/client';
import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { ZodError } from 'zod';
import { Errors } from '@/lib/api-errors';
import { isForeignKeyViolationError } from '@/lib/db-errors';
import {
  applyEntryLegTimezones,
  CREATABLE_ENTRY_TYPES,
  CREATE_SCHEMAS,
  entryOutsideTripRangeError,
  isCreatableEntryType,
  toEntryCreateData,
  type ParsedEntryFields,
} from '@/lib/entry-types';
import { clearOrphanedExpenseDependents } from '@/lib/entry-types/shared-fields.schema';
import { prisma } from '@/lib/prisma';
import { serializeTimelineEntry } from '@/lib/serializers';

export async function createTimelineEntry(
  body: unknown,
  receipt?: (entry: TimelineEntry) => Omit<Prisma.PlannerChatMessageUncheckedCreateInput, 'tripId'>,
) {
  if (typeof body !== 'object' || body === null) {
    return Errors.validation('Request body must be a JSON object');
  }

  // `entryType` is the schema discriminator (AD-1), not itself a field any
  // per-type schema validates -- pulled out before parsing so it can't trip
  // Note's `.strict()` shape on an unrecognized key.
  const { entryType, ...rest } = body as Record<string, unknown>;
  if (typeof entryType !== 'string' || !isCreatableEntryType(entryType)) {
    return Errors.validation(`entryType must be one of: ${CREATABLE_ENTRY_TYPES.join(', ')}`);
  }

  let parsed: ParsedEntryFields;
  try {
    parsed = CREATE_SCHEMAS[entryType].parse(rest) as ParsedEntryFields;
  } catch (err) {
    if (err instanceof ZodError) {
      return Errors.validation(err.issues[0]?.message ?? 'Invalid request body');
    }
    throw err;
  }

  const legError = applyEntryLegTimezones(entryType, parsed);
  if (legError) return Errors.validation(legError);

  const tripId = parsed.tripId as string;
  const trip = await prisma.trip.findUnique({ where: { id: tripId } });
  if (!trip) return Errors.notFound('Trip not found');

  const rangeError = entryOutsideTripRangeError(
    trip,
    parsed.startAt as Date,
    parsed.endAt ?? null,
    parsed.startTimezone ?? null,
    parsed.endTimezone ?? null,
  );
  if (rangeError) return Errors.validation(rangeError);

  // FR-22: an Expense amount+currency pair passed `hasExpensePair` above
  // (schema-level refine) if both were absent -- but a stray payment
  // status/note supplied with no pair at all would otherwise be stored
  // orphaned from the start. Clears it defensively before the insert.
  clearOrphanedExpenseDependents(parsed, {
    expenseAmount: parsed.expenseAmount ?? null,
    expenseCurrency: parsed.expenseCurrency ?? null,
  });

  try {
    const data = toEntryCreateData(entryType, parsed);
    const entry = receipt ? await prisma.$transaction(async (tx) => {
      const saved = await tx.timelineEntry.create({ data });
      await tx.plannerChatMessage.create({ data: { ...receipt(saved), tripId } });
      return saved;
    }) : await prisma.timelineEntry.create({ data });

    // AD-12: revalidate the Timeline this Entry now renders on (a Draft
    // Blog Post never actually changes what the Timeline shows, per AD-10,
    // but revalidating unconditionally here matches every other type and
    // costs nothing). A Blog Post also needs its own list page revalidated.
    revalidatePath(`/trips/${tripId}/timeline`);
    if (entryType === 'BLOG_POST') revalidatePath(`/trips/${tripId}/blog`);

    return NextResponse.json(serializeTimelineEntry(entry), { status: 201 });
  } catch (err) {
    if (isForeignKeyViolationError(err)) {
      // The parent Trip existed at the check above but was deleted by
      // another request before this insert committed.
      return Errors.notFound('Trip not found');
    }
    throw err;
  }
}
