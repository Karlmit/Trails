import { NextRequest, NextResponse } from 'next/server';
import type { User } from '@prisma/client';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { associatePlannerRequest } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { serializeTimelineEntry } from '@/lib/serializers';
import { activityFieldsSchema } from '@/lib/entry-types/activity.schema';
import { blogPostFieldsSchema } from '@/lib/entry-types/blog-post.schema';
import { noteFieldsSchema } from '@/lib/entry-types/note.schema';
import { stayFieldsSchema } from '@/lib/entry-types/stay.schema';
import { transportFieldsSchema } from '@/lib/entry-types/transport.schema';
import { UPDATE_SCHEMAS } from '@/lib/entry-types';
import { importantInfoCreateSchema, importantInfoUpdateSchema } from '@/lib/important-info.schema';
import { linkCreateSchema } from '@/lib/links';
import { tagCreateSchema } from '@/lib/tags';
import * as schemas from '@/lib/validation';
import { plannerScopes } from './oauth';

import * as trips from '@/app/api/v1/trips/route';
import * as trip from '@/app/api/v1/trips/[tripId]/route';
import * as blogStats from '@/app/api/v1/trips/[tripId]/blog-statistics/route';
import * as entries from '@/app/api/v1/timeline-entries/route';
import * as entry from '@/app/api/v1/timeline-entries/[entryId]/route';
import * as publish from '@/app/api/v1/timeline-entries/[entryId]/publish/route';
import * as toIdea from '@/app/api/v1/timeline-entries/[entryId]/convert-to-idea/route';
import * as ideas from '@/app/api/v1/ideas/route';
import * as idea from '@/app/api/v1/ideas/[ideaId]/route';
import { publishIdea } from '@/lib/publish-idea';
import * as sections from '@/app/api/v1/sections/route';
import * as section from '@/app/api/v1/sections/[sectionId]/route';
import * as checklists from '@/app/api/v1/checklists/route';
import * as checklist from '@/app/api/v1/checklists/[checklistId]/route';
import * as checklistItems from '@/app/api/v1/checklist-items/route';
import * as checklistItem from '@/app/api/v1/checklist-items/[itemId]/route';
import * as important from '@/app/api/v1/important-info/route';
import * as importantItem from '@/app/api/v1/important-info/[itemId]/route';
import * as moveImportant from '@/app/api/v1/important-info/[itemId]/move/route';
import * as tags from '@/app/api/v1/tags/route';
import * as tag from '@/app/api/v1/tags/[tagId]/route';
import * as links from '@/app/api/v1/links/route';
import * as link from '@/app/api/v1/links/[linkId]/route';
import * as photos from '@/app/api/v1/photos/route';
import * as photo from '@/app/api/v1/photos/[photoId]/route';
import * as photoFile from '@/app/api/v1/photos/[photoId]/file/route';
import * as primaryPhoto from '@/app/api/v1/photos/[photoId]/primary/route';
import * as attachments from '@/app/api/v1/attachments/route';
import * as attachment from '@/app/api/v1/attachments/[attachmentId]/route';
import * as attachmentFile from '@/app/api/v1/attachments/[attachmentId]/file/route';

const uuid = z.string().uuid();
const tripId = { tripId: uuid };
const entryId = { entryId: uuid };
const ideaId = { ideaId: uuid };
const sectionId = { sectionId: uuid };
const checklistId = { checklistId: uuid };
const itemId = { itemId: uuid };
const photoId = { photoId: uuid };
const attachmentId = { attachmentId: uuid };
const ownerType = z.enum(['TIMELINE_ENTRY', 'IDEA', 'IMPORTANT_INFO']);
const attachmentOwnerType = z.enum(['TIMELINE_ENTRY', 'IMPORTANT_INFO']);
const owner = { ownerType, ownerId: uuid };
const mediaQuery = { ownerType: ownerType.optional(), ownerId: uuid.optional(), tripId: uuid.optional() };
const offset = z.number().int().nonnegative().optional().describe('Start index, defaults to 0.');
const limit = z.number().int().min(1).max(100).optional().describe('Page size, defaults to 25.');
const pageSchema = z.object({ offset, limit });

const startAt = schemas.dateTimeField.describe('Local wall-clock date and time, for example 2026-12-10T16:30.');
const stay = stayFieldsSchema.extend({ entryType: z.literal('STAY'), startAt });
const transport = transportFieldsSchema.extend({ entryType: z.literal('TRANSPORT'), startAt });
const activity = activityFieldsSchema.extend({ entryType: z.literal('ACTIVITY'), startAt });
const note = noteFieldsSchema.extend({ entryType: z.literal('NOTE'), startAt });
const blog = blogPostFieldsSchema.extend({ entryType: z.literal('BLOG_POST'), startAt });

const entryCreate = z.discriminatedUnion('entryType', [
  stay.extend(tripId), transport.extend(tripId), activity.extend(tripId), note.extend(tripId), blog.extend(tripId),
]);
// The existing handler selects the schema using the stored entry type.
const entryUpdate = z.union([
  UPDATE_SCHEMAS.STAY, UPDATE_SCHEMAS.TRANSPORT, UPDATE_SCHEMAS.ACTIVITY,
  UPDATE_SCHEMAS.NOTE, UPDATE_SCHEMAS.BLOG_POST,
]);

type Handler<P> = (request: NextRequest, context: { params: Promise<P> }) => Response | Promise<Response>;
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Shape = Record<string, z.ZodType<string>>;
type PlannerTool = {
  definition: Tool;
  call: (user: User, origin: string, input: Record<string, unknown>) => Promise<CallToolResult>;
};

export function toolResult(result: unknown, isError = false): CallToolResult {
  return { isError, content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: { result } };
}

async function downloadResult(response: Response, url: URL): Promise<CallToolResult> {
  const size = Number(response.headers.get('content-length'));
  const mimeType = response.headers.get('content-type') ?? 'application/octet-stream';
  const details = { url: url.toString(), sizeBytes: size, mimeType };
  // Large files and videos use the normal authenticated Trails download.
  if (!size || size > fileInlineLimit || (!mimeType.startsWith('image/') && mimeType !== 'application/pdf')) {
    await response.body?.cancel();
    return toolResult(details);
  }
  const data = Buffer.from(await response.arrayBuffer()).toString('base64');
  const result = toolResult(details);
  if (mimeType.startsWith('image/')) {
    result.content.push({ type: 'image', data, mimeType });
  } else {
    result.content.push({ type: 'resource', resource: { uri: url.toString(), mimeType, blob: data } });
  }
  return result;
}

const fileInlineLimit = 2 * 1024 * 1024;

function operation<S extends Shape = Record<string, never>>(
  name: string, description: string, method: Method, path: string,
  handler: Handler<{ [K in keyof S]: string }>,
  options: { params?: S; query?: z.ZodRawShape; body?: z.ZodTypeAny; paged?: boolean;
    download?: boolean; destructive?: boolean; fixedQuery?: Record<string, string> } = {},
): PlannerTool {
  const paramSchema = z.object(options.params ?? {});
  const querySchema = z.object(options.query ?? {});
  const inputSchema = z.object({
    ...paramSchema.shape,
    ...querySchema.shape,
    ...(options.paged && pageSchema.shape),
    ...(options.body && { data: z.record(z.unknown()) }),
  }).strict();
  const advertised = zodToJsonSchema(z.object({
    ...inputSchema.shape,
    ...(options.body && { data: options.body }),
  }).strict(), { target: 'jsonSchema7', effectStrategy: 'input', $refStrategy: 'none' });
  const annotations = method === 'GET'
    ? { readOnlyHint: true, openWorldHint: false }
    : { readOnlyHint: false, destructiveHint: options.destructive ?? method !== 'POST',
      openWorldHint: name.startsWith('import_') || name === 'publish_blog_post' };

  return {
    definition: {
      name, description, annotations, inputSchema: advertised as Tool['inputSchema'],
      outputSchema: { type: 'object', properties: { result: {} }, required: ['result'] },
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: plannerScopes }] },
    },
    async call(user, origin, input) {
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) return toolResult({
        error: 'Invalid arguments',
        issues: parsed.error.issues.map(({ path, message }) => ({ path, message })),
      }, true);

      const routeParams = paramSchema.parse(parsed.data) as { [K in keyof S]: string };
      const target = new URL('/api/v1/' + path.replace(/\{(\w+)\}/g,
        (_part, key: keyof S) => encodeURIComponent(routeParams[key])), origin);
      const query = { ...querySchema.parse(parsed.data), ...options.fixedQuery };
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) target.searchParams.set(key, String(value));
      }
      const body = parsed.data.data === undefined ? undefined : JSON.stringify(parsed.data.data);
      const request = new NextRequest(target, {
        method, body, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      });
      associatePlannerRequest(request, user);
      const response = await handler(request, { params: Promise.resolve(routeParams) });
      if (options.download && response.ok) return downloadResult(response, target);
      if (response.status === 204) return toolResult({ success: true });
      const result: unknown = await response.json();
      if (options.paged && Array.isArray(result)) {
        const { offset = 0, limit = 25 } = pageSchema.parse(parsed.data);
        const end = offset + limit;
        return toolResult({ items: result.slice(offset, end), total: result.length,
          nextOffset: end < result.length ? end : null });
      }
      return toolResult(result, !response.ok);
    },
  };
}

async function listBlogPosts(request: NextRequest) {
  const tripId = request.nextUrl.searchParams.get('tripId')!;
  const posts = await prisma.timelineEntry.findMany({
    where: { tripId, entryType: 'BLOG_POST' },
    orderBy: [{ startAt: 'desc' }, { id: 'asc' }],
  });
  return NextResponse.json(posts.map(serializeTimelineEntry));
}

const schedule = ' Use local wall-clock times. For transport legs, provide each leg’s IANA timezone when applicable.';
const catalog = [
  operation('list_trips', 'Find Trips and their IDs, dates, visibility, and timezones.', 'GET', 'trips', trips.GET, { paged: true }),
  operation('get_trip', 'Read settings and details for a Trip.', 'GET', 'trips/{tripId}', trip.GET, { params: tripId }),
  operation('create_trip', 'Create a Trip.', 'POST', 'trips', trips.POST, { body: schemas.tripCreateSchema }),
  operation('update_trip', 'Edit a Trip, including dates and visibility.', 'PATCH', 'trips/{tripId}', trip.PATCH, { params: tripId, body: schemas.tripUpdateSchema }),
  operation('delete_trip', 'Permanently delete a Trip and its contents.', 'DELETE', 'trips/{tripId}', trip.DELETE, { params: tripId }),

  operation('list_timeline_entries', 'List itinerary entries and recorded expenses, including published Blog Posts.', 'GET', 'timeline-entries', entries.GET, { query: tripId, paged: true }),
  operation('get_timeline_entry', 'Read one timeline entry or Blog Post by ID.', 'GET', 'timeline-entries/{entryId}', entry.GET, { params: entryId }),
  operation('create_timeline_entry', 'Add a Stay, Transport, Activity, Note, or a draft Blog Post.' + schedule, 'POST', 'timeline-entries', entries.POST, { body: entryCreate }),
  operation('update_timeline_entry', 'Edit an entry, Blog Post, or its budget fields. Fetch its type before editing.' + schedule, 'PATCH', 'timeline-entries/{entryId}', entry.PATCH, { params: entryId, body: entryUpdate }),
  operation('delete_timeline_entry', 'Remove an entry or Blog Post and its related content.', 'DELETE', 'timeline-entries/{entryId}', entry.DELETE, { params: entryId }),
  operation('list_blog_posts', 'List draft and published Blog Posts for a Trip.', 'GET', 'timeline-entries', listBlogPosts, { query: tripId, paged: true }),
  operation('publish_blog_post', 'Publish an existing draft. This can notify Trails subscribers.', 'PUT', 'timeline-entries/{entryId}/publish', publish.PUT, { params: entryId, fixedQuery: { resume: 'true' } }),
  operation('unpublish_blog_post', 'Return a published Blog Post to drafts.', 'DELETE', 'timeline-entries/{entryId}/publish', publish.DELETE, { params: entryId }),
  operation('get_blog_statistics', 'Read Trip Blog viewing statistics.', 'GET', 'trips/{tripId}/blog-statistics', blogStats.GET, { params: tripId }),

  operation('list_ideas', 'Find Ideas for a Trip, with optional filters.', 'GET', 'ideas', ideas.GET, {
    query: { ...tripId, sectionId: uuid.optional(), category: z.string().optional(),
      priority: z.enum(schemas.IDEA_PRIORITIES).optional(), weatherSuitability: z.enum(schemas.WEATHER_SUITABILITIES).optional() },
    paged: true,
  }),
  operation('create_idea', 'Save a new Idea for the Trip.', 'POST', 'ideas', ideas.POST, { body: schemas.ideaCreateSchema }),
  operation('update_idea', 'Edit a saved Idea.', 'PATCH', 'ideas/{ideaId}', idea.PATCH, { params: ideaId, body: schemas.ideaUpdateSchema }),
  operation('delete_idea', 'Remove a saved Idea.', 'DELETE', 'ideas/{ideaId}', idea.DELETE, { params: ideaId }),
  operation('schedule_idea', 'Put a saved Idea on the timeline as an Activity and keep it in Ideas.', 'POST', 'ideas/{ideaId}/publish',
    (request, context) => publishIdea(request, context, true, true), {
      params: ideaId, body: z.object({ startAt, isPrivate: z.boolean().optional() }).strict(),
    }),
  operation('convert_idea_to_entry', 'Create a timeline entry from an unscheduled Idea and keep the original Idea.' + schedule,
    'POST', 'ideas/{ideaId}/convert', (request, context) => publishIdea(request, context, false, true), {
      params: ideaId, body: z.discriminatedUnion('entryType', [stay, transport, activity, note]),
    }),
  operation('convert_activity_to_idea', 'Move an Activity from the timeline back to Ideas.', 'POST', 'timeline-entries/{entryId}/convert-to-idea', toIdea.POST, {
    params: entryId, body: schemas.ideaFieldsSchema, destructive: true,
  }),

  operation('list_sections', 'Read Trip sections, dates and IDs.', 'GET', 'sections', sections.GET, { query: tripId, paged: true }),
  operation('create_section', 'Add a dated section to a Trip.', 'POST', 'sections', sections.POST, { body: schemas.sectionCreateSchema }),
  operation('update_section', 'Edit a section.', 'PATCH', 'sections/{sectionId}', section.PATCH, { params: sectionId, body: schemas.sectionUpdateSchema }),
  operation('delete_section', 'Remove a Trip section.', 'DELETE', 'sections/{sectionId}', section.DELETE, { params: sectionId }),

  operation('list_checklists', 'Find packing lists and other checklists for a Trip.', 'GET', 'checklists', checklists.GET, { query: tripId, paged: true }),
  operation('create_checklist', 'Create a checklist.', 'POST', 'checklists', checklists.POST, { body: schemas.checklistCreateSchema }),
  operation('update_checklist', 'Edit a checklist’s name, emoji or privacy.', 'PATCH', 'checklists/{checklistId}', checklist.PATCH, { params: checklistId, body: schemas.checklistUpdateSchema }),
  operation('delete_checklist', 'Remove a checklist and all of its items.', 'DELETE', 'checklists/{checklistId}', checklist.DELETE, { params: checklistId }),
  operation('list_checklist_items', 'Read items and checked status for a checklist.', 'GET', 'checklist-items', checklistItems.GET, { query: checklistId, paged: true }),
  operation('create_checklist_item', 'Add an item to a checklist.', 'POST', 'checklist-items', checklistItems.POST, { body: schemas.checklistItemCreateSchema }),
  operation('update_checklist_item', 'Edit or check off a checklist item.', 'PATCH', 'checklist-items/{itemId}', checklistItem.PATCH, { params: itemId, body: schemas.checklistItemUpdateSchema }),
  operation('delete_checklist_item', 'Remove an item from a checklist.', 'DELETE', 'checklist-items/{itemId}', checklistItem.DELETE, { params: itemId }),

  operation('list_important_info', 'List Trip reference information such as insurance, contacts or visa details.', 'GET', 'important-info', important.GET, { query: tripId, paged: true }),
  operation('create_important_info', 'Add Trip reference information.', 'POST', 'important-info', important.POST, { body: importantInfoCreateSchema }),
  operation('update_important_info', 'Edit Trip reference information.', 'PATCH', 'important-info/{itemId}', importantItem.PATCH, { params: itemId, body: importantInfoUpdateSchema }),
  operation('move_important_info', 'Move a Trip reference item up or down by one position.', 'PUT', 'important-info/{itemId}/move', moveImportant.PUT, {
    params: itemId, body: z.object({ direction: z.enum(['up', 'down']) }),
  }),
  operation('delete_important_info', 'Remove Trip reference information.', 'DELETE', 'important-info/{itemId}', importantItem.DELETE, { params: itemId }),

  operation('list_tags', 'Read tags on an entry, idea, or important info item.', 'GET', 'tags', tags.GET, { query: owner, paged: true }),
  operation('create_tag', 'Add a tag to an entry, idea, or important info item.', 'POST', 'tags', tags.POST, { body: tagCreateSchema }),
  operation('delete_tag', 'Remove a tag.', 'DELETE', 'tags/{tagId}', tag.DELETE, { params: { tagId: uuid } }),
  operation('list_links', 'Read links on an entry, idea, or important info item.', 'GET', 'links', links.GET, { query: owner, paged: true }),
  operation('create_link', 'Add a link to an entry, idea, or important info item.', 'POST', 'links', links.POST, { body: linkCreateSchema }),
  operation('delete_link', 'Remove a link.', 'DELETE', 'links/{linkId}', link.DELETE, { params: { linkId: uuid } }),

  operation('list_photos', 'List photos by tripId, or by ownerType and ownerId.', 'GET', 'photos', photos.GET, { query: mediaQuery, paged: true }),
  operation('get_photo', 'Read a photo. Large images and videos return a Trails download link.', 'GET', 'photos/{photoId}/file', photoFile.GET, { params: photoId, download: true }),
  operation('import_photo', 'Import a photo from a public image URL.', 'POST', 'photos', photos.POST, {
    body: z.object({ ...owner, sourceUrl: z.string().url(), isPrivate: z.boolean().optional() }),
  }),
  operation('update_photo', 'Change photo privacy.', 'PATCH', 'photos/{photoId}', photo.PATCH, { params: photoId, body: z.object({ isPrivate: z.boolean() }) }),
  operation('set_primary_photo', 'Set a photo as the cover of its entry, idea, or important info item.', 'PUT', 'photos/{photoId}/primary', primaryPhoto.PUT, { params: photoId }),
  operation('delete_photo', 'Delete a photo.', 'DELETE', 'photos/{photoId}', photo.DELETE, { params: photoId }),

  operation('list_attachments', 'List documents by tripId, or by ownerType and ownerId.', 'GET', 'attachments', attachments.GET, {
    query: { ...mediaQuery, ownerType: attachmentOwnerType.optional() }, paged: true,
  }),
  operation('get_attachment', 'Read a document. Large or unsupported files return a Trails download link.', 'GET', 'attachments/{attachmentId}/file', attachmentFile.GET, { params: attachmentId, download: true }),
  operation('import_attachment', 'Import a document from a public URL.', 'POST', 'attachments', attachments.POST, {
    body: z.object({ ...owner, ownerType: attachmentOwnerType, sourceUrl: z.string().url() }),
  }),
  operation('delete_attachment', 'Delete an attached document.', 'DELETE', 'attachments/{attachmentId}', attachment.DELETE, { params: attachmentId }),
];

export const plannerTools = new Map(catalog.map((tool) => [tool.definition.name, tool]));
