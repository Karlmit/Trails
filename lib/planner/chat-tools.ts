import { z } from 'zod';
import { isCreatableEntryType, UPDATE_SCHEMAS } from '@/lib/entry-types';
import { prisma } from '@/lib/prisma';
import { isUuid } from '@/lib/uuid';
import { plannerTools } from './tools';

const targets = {
  update_timeline_entry: 'entryId', delete_timeline_entry: 'entryId',
  update_idea: 'ideaId', delete_idea: 'ideaId',
  update_section: 'sectionId', delete_section: 'sectionId',
  update_checklist: 'checklistId', delete_checklist: 'checklistId', create_checklist_item: 'checklistId',
  update_checklist_item: 'itemId', delete_checklist_item: 'itemId',
} as const;
export const addTimelineEntry = 'create_timeline_entry';
export const editTimelineEntry = 'update_timeline_entry';
const creates = [addTimelineEntry, 'create_idea', 'create_section', 'create_checklist'];
const writeNames = new Set([...creates, ...Object.keys(targets)]);
const planSections = ['timeline', 'ideas', 'sections', 'checklists'] as const;
const readSchema = z.object({
  area: z.enum(planSections),
  offset: z.number().int().min(0).max(10_000).optional(),
  checklistId: z.string().uuid().optional(),
}).strict();

export const chatActionSchema = z.object({
  name: z.string(),
  args: z.record(z.unknown()),
  target: z.string().optional(),
  version: z.string().optional(),
});
export type ChatAction = z.infer<typeof chatActionSchema>;

export const chatTools = [
  {
    type: 'function', name: 'read_trip_plan', strict: false,
    description: 'Read one area of this trip. For a checklist’s items use area checklists and its checklistId. Follow nextOffset to see more.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['area'],
      properties: {
        area: { type: 'string', enum: planSections },
        offset: { type: 'integer', minimum: 0 },
        checklistId: { type: 'string', format: 'uuid' },
      },
    },
  },
  ...[...writeNames].map((name) => {
    const { description, inputSchema } = plannerTools.get(name)!.definition;
    // The web server supplies the trip ID to create operations.
    const parameters = structuredClone(inputSchema);
    if (creates.includes(name)) {
      const data = parameters.properties?.data as Record<string, unknown> | undefined;
      function omitTripId(schema: Record<string, unknown> | undefined) {
        if (!schema) return;
        const properties = schema.properties as Record<string, unknown> | undefined;
        if (properties) delete properties.tripId;
        if (Array.isArray(schema.required)) schema.required = schema.required.filter((key) => key !== 'tripId');
        for (const variant of ['anyOf', 'oneOf', 'allOf']) {
          if (Array.isArray(schema[variant])) (schema[variant] as Record<string, unknown>[]).forEach(omitTripId);
        }
      }
      omitTripId(data);
    }
    return {
      type: 'function', name, parameters, strict: false,
      description: name === addTimelineEntry
        ? 'Add a shared Stay, Transport, Activity, or Note to the current trip immediately. Use only when the latest traveler explicitly requests the addition. Use local wall-clock times in YYYY-MM-DDTHH:mm format and a valid subtype such as ACTIVITY_OTHER for a generic activity.'
        : name === editTimelineEntry
          ? 'Propose editing a specific existing shared event the traveler asked to change. Its entry type stays fixed. Use an add tool for a separate event, even if another event is on the same day.'
          : description + ' Propose this change for a traveler to approve.',
    };
  }),
];

export async function readTripPlan(tripId: string, raw: unknown) {
  const request = readSchema.safeParse(raw);
  if (!request.success) return { error: 'Choose a valid planning area.' };
  const { area, offset = 0, checklistId } = request.data;
  const pageSize = 20;
  const page = { skip: offset, take: pageSize + 1 };
  let records;
  switch (area) {
    case 'timeline':
      records = await prisma.timelineEntry.findMany({
        ...page, where: { tripId, isPrivate: false, entryType: { not: 'BLOG_POST' } },
        orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
        select: { id: true, title: true, entryType: true, subtype: true, startAt: true, endAt: true,
          startTimezone: true, endTimezone: true, locationName: true },
      });
      break;
    case 'ideas':
      records = await prisma.idea.findMany({
        ...page, where: { tripId }, orderBy: { id: 'asc' },
        select: { id: true, title: true, locationName: true, priority: true, category: true, sectionId: true },
      });
      break;
    case 'sections':
      records = await prisma.section.findMany({
        ...page, where: { tripId }, orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, startDate: true, endDate: true },
      });
      break;
    case 'checklists':
      records = checklistId
        ? await prisma.checklistItem.findMany({
          ...page, where: { checklistId, checklist: { tripId, isPrivate: false } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, text: true, checked: true },
        })
        : await prisma.checklist.findMany({
          ...page, where: { tripId, isPrivate: false }, orderBy: { id: 'asc' },
          select: { id: true, title: true },
        });
      break;
  }
  return { items: records.slice(0, pageSize), nextOffset: records.length > pageSize ? offset + pageSize : null };
}

export async function prepareChatAction(tripId: string, name: string, input: unknown): Promise<{ action: ChatAction; error?: never } | { action?: never; error: string }> {
  const unavailable = { error: 'The record or operation is unavailable in this trip’s shared chat.' };
  const parsed = z.record(z.unknown()).safeParse(input);
  if (!writeNames.has(name) || !parsed.success) return unavailable;
  const args = parsed.data;
  const data = z.record(z.unknown()).safeParse(args.data);
  if (args.data !== undefined && !data.success) return unavailable;
  if (data.success && (data.data.isPrivate === true || data.data.entryType === 'BLOG_POST')) return unavailable;
  const sectionId = data.success ? data.data.sectionId : undefined;
  if (name !== addTimelineEntry && sectionId != null && (typeof sectionId !== 'string' || !isUuid(sectionId) ||
      !await prisma.section.findFirst({ where: { id: sectionId, tripId }, select: { id: true } }))) return unavailable;

  if (creates.includes(name)) {
    if (!data.success) return unavailable;
    const fields: Record<string, unknown> = { ...data.data, tripId };
    if (name === addTimelineEntry) {
      // Some existing proposals use the entry type itself as the generic subtype.
      const { entryType, subtype, category } = data.data;
      if (typeof category === 'string') {
        delete fields.category;
        if (subtype == null) fields.subtype = category;
      }
      const selectedSubtype = fields.subtype;
      if ((entryType === 'ACTIVITY' || entryType === 'STAY' || entryType === 'TRANSPORT') &&
          (selectedSubtype == null || selectedSubtype === entryType || selectedSubtype === 'OTHER')) {
        fields.subtype = entryType + '_OTHER';
      }
      for (const key of ['startAt', 'endAt'] as const) {
        const value = data.data[key];
        if (typeof value === 'string') {
          fields[key] = value.trim().replace(/^(\d{4}-\d{2}-\d{2}) (?=\d{2}:\d{2})/, '$1T');
        }
      }
    }
    return { action: { name, args: { ...args, data: fields } } };
  }

  const key = targets[name as keyof typeof targets];
  const id = name === "create_checklist_item" && data.success ? data.data.checklistId : args[key];
  if (typeof id !== 'string' || !isUuid(id)) return unavailable;

  const select = { title: true, updatedAt: true };
  const where = { id, tripId };
  const record =
    key === 'entryId' ? await prisma.timelineEntry.findFirst({
      where: { ...where, isPrivate: false, entryType: { not: 'BLOG_POST' } },
      select: { ...select, entryType: true },
    }) :
    key === 'ideaId' ? await prisma.idea.findFirst({ where, select }) :
    key === 'sectionId' ? await prisma.section.findFirst({ where, select: { name: true, updatedAt: true } }) :
    key === 'checklistId' ? await prisma.checklist.findFirst({ where: { ...where, isPrivate: false }, select }) :
    await prisma.checklistItem.findFirst({
      where: { id, checklist: { tripId, isPrivate: false } }, select: { text: true, updatedAt: true },
    });
  if (!record) return unavailable;
  if (name === editTimelineEntry && 'entryType' in record && typeof record.entryType === 'string' &&
      'title' in record && isCreatableEntryType(record.entryType)) {
    if (!data.success) return { error: 'Provide the fields to change on the existing timeline entry.' };
    const { entryType, tripId: _tripId, ...patch } = data.data;
    if (Object.keys(patch).length === 0 && (entryType === undefined || entryType === record.entryType)) {
      return { error: 'Provide at least one field to change on the existing timeline entry.' };
    }
    const valid = UPDATE_SCHEMAS[record.entryType].safeParse(patch);
    const reason = entryType !== undefined && entryType !== record.entryType
      ? 'The entry type is fixed.'
      : valid.success ? null : valid.error.issues[0]?.message ?? 'Invalid timeline fields.';
    if (reason) {
      return {
        error: `“${record.title}” is an existing ${record.entryType} entry. ${reason} Use an add tool for a separate event.`,
      };
    }
  }
  return { action: { name, args, version: record.updatedAt.toISOString(),
    target: 'title' in record ? record.title : 'name' in record ? record.name : record.text } };
}
