import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as download } from '@/app/api/v1/trips/[tripId]/planner-chat/files/[attachmentId]/route';
import { GET, POST } from '@/app/api/v1/trips/[tripId]/planner-chat/route';
import { issueSession } from '@/lib/session';
import { googleCalendarConfig, saveGoogleCalendarConnection } from '@/lib/google-calendar';
import { hasTestDatabase, resetDb, testPrisma } from '../helpers/db';

async function fixture() {
  const prisma = testPrisma();
  const [karl, klara] = await Promise.all(['karl', 'klara'].map(async (username) => {
    const user = await prisma.user.create({ data: { username, passwordHash: 'unused' } });
    return { ...user, token: (await issueSession(user.id)).token };
  }));
  const data = {
    name: 'Stockholm', startDate: new Date('2027-01-10'), endDate: new Date('2027-01-14'),
    timezone: 'Europe/Stockholm',
  };
  const trip = await prisma.trip.create({ data });
  const otherTrip = await prisma.trip.create({ data: { ...data, name: 'Other trip' } });
  return { prisma, trip, otherTrip, karl, klara };
}

async function connectCalendar(tripId: string, userId: string) {
  vi.stubEnv('TRAILS_GOOGLE_CALENDAR_ORIGIN', 'https://trails.test');
  vi.stubEnv('TRAILS_GOOGLE_CALENDAR_CLIENT_ID', 'test-client');
  vi.stubEnv('TRAILS_GOOGLE_CALENDAR_CLIENT_SECRET', 'test-secret');
  vi.stubEnv('TRAILS_GOOGLE_CALENDAR_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64url'));
  await saveGoogleCalendarConnection(googleCalendarConfig()!, tripId, userId, 'test-refresh-token');
  await testPrisma().tripGoogleCalendarConnection.update({
    where: { tripId }, data: { calendarId: 'trip-calendar@group.calendar.google.com', calendarName: 'Our travel plans' },
  });
}

function request(tripId: string, token?: string, data?: object) {
  const context = { params: Promise.resolve({ tripId }) };
  const input = new NextRequest('https://trails.test/api/v1/trips/' + tripId + '/planner-chat', {
    method: data ? 'POST' : 'GET',
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(data ? { 'content-type': 'application/json' } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  return data ? POST(input, context) : GET(input, context);
}

function onePagePdf() {
  const page = 'BT /F1 14 Tf 50 100 Td (Booking confirmation) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + page.length + ' >>\nstream\n' + page + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return offset.toString().padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  return pdf + 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}

function outputText(text: string) {
  return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] });
}

function tool(name: string, args: object) {
  return Response.json({ status: 'completed', output: [{
    type: 'function_call', call_id: 'call_' + randomUUID(), name, arguments: JSON.stringify(args),
  }] });
}

describe.skipIf(!hasTestDatabase)('shared planner chat', () => {
  beforeEach(async () => { await resetDb(); vi.stubEnv('TRAILS_CHAT_OPENAI_API_KEY', 'local-test-key'); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  afterAll(() => testPrisma().$disconnect());

  it('uses the account name and shares conversation only inside the signed-in trip', async () => {
    const { trip, otherTrip, karl, klara } = await fixture();
    let captured: { input: { content: string }[] } | undefined;
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      captured = JSON.parse(init.body);
      return outputText('I can help with that.');
    }));
    expect((await request(trip.id)).status).toBe(401);
    expect((await request(trip.id, karl.token, { type: 'message', id: randomUUID(), text: 'Start here.' })).status).toBe(200);
    expect((await request(trip.id, klara.token, { type: 'message', id: randomUUID(), text: 'My turn.', author: 'karl' })).status).toBe(200);
    expect(captured).toMatchObject({ store: false });
    expect(JSON.parse(captured!.input[0].content)).toMatchObject({
      latestMessageFrom: 'klara', transcript: expect.arrayContaining([
        { speaker: 'karl', text: 'Start here.' }, { speaker: 'klara', text: 'My turn.' },
      ]),
    });
    const read = await (await request(trip.id, karl.token)).json();
    expect(read.messages.filter(({ role }: { role: string }) => role === 'USER').map(({ author }: { author: string }) => author))
      .toEqual(['karl', 'klara']);
    expect((await (await request(otherTrip.id, klara.token)).json()).messages).toEqual([]);
  });

  it('reads only shared checklists, then applies an approved change exactly once', async () => {
    const { prisma, trip, otherTrip, karl, klara } = await fixture();
    const [shared, privateList, foreign] = await Promise.all([
      prisma.checklist.create({ data: { title: 'Packing', tripId: trip.id, createdByUserId: karl.id } }),
      prisma.checklist.create({ data: { title: 'Private list', tripId: trip.id, isPrivate: true, createdByUserId: karl.id } }),
      prisma.checklist.create({ data: { title: 'Other trip packing', tripId: otherTrip.id, createdByUserId: karl.id } }),
    ]);
    const provider = vi.fn()
      .mockImplementationOnce(async () => tool('read_trip_plan', { area: 'checklists' }))
      .mockImplementationOnce(async (_url, init) => {
        const { input } = JSON.parse(init.body);
        const snapshot = JSON.parse(input.at(-1).output);
        expect(snapshot.items).toEqual([{ id: shared.id, title: shared.title }]);
        return tool('create_checklist_item', { data: { checklistId: privateList.id, text: 'Private' } });
      })
      .mockImplementationOnce(async (_url, init) => {
        expect(JSON.parse(JSON.parse(init.body).input.at(-1).output).error).toBeTruthy();
        return tool('create_checklist_item', { data: { checklistId: foreign.id, text: 'Foreign' } });
      })
      .mockImplementationOnce(async (_url, init) => {
        expect(JSON.parse(JSON.parse(init.body).input.at(-1).output).error).toBeTruthy();
        return tool('create_checklist_item', { data: { checklistId: shared.id, text: 'Umbrella' } });
      })
      .mockImplementationOnce(async () => outputText('I proposed adding an umbrella.'));
    vi.stubGlobal('fetch', provider);
    const prompt = await request(trip.id, karl.token, { type: 'message', id: randomUUID(), text: 'Add an umbrella.' });
    expect(prompt.status).toBe(200);
    const proposal = await prisma.plannerChatMessage.findFirstOrThrow({ where: { role: 'CHANGE' } });
    expect(await prisma.checklistItem.count()).toBe(0);
    const action = { type: 'apply', id: proposal.id };
    expect((await request(otherTrip.id, klara.token, action)).status).toBe(409);
    const responses = await Promise.all([request(trip.id, klara.token, action), request(trip.id, klara.token, action)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await prisma.checklistItem.findMany({ select: { checklistId: true, text: true } }))
      .toEqual([{ checklistId: shared.id, text: 'Umbrella' }]);
    expect(await prisma.plannerChatMessage.findUnique({ where: { id: proposal.id } }))
      .toMatchObject({ status: 'APPLIED', authorId: klara.id });
  });

  it('adds a requested activity immediately and reports its saved ID without duplicating it', async () => {
    const { prisma, trip, karl, klara } = await fixture();
    const data = {
      entryType: 'ACTIVITY', subtype: 'ACTIVITY', title: 'Market',
      locationName: 'Market', startAt: '2027-01-11 08:00', endAt: '2027-01-11 09:30',
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => tool('create_timeline_entry', { data }))
      .mockImplementationOnce(async (_url, init) => {
        expect(JSON.parse(JSON.parse(init.body).input.at(-1).output))
          .toMatchObject({ applied: true, entryId: expect.any(String) });
        return tool('create_timeline_entry', { data: { ...data, subtype: 'ACTIVITY_OTHER' } });
      })
      .mockImplementationOnce(async (_url, init) => {
        expect(JSON.parse(JSON.parse(init.body).input.at(-1).output))
          .toMatchObject({ applied: true, duplicate: true });
        return outputText('I added the market.');
      }));
    const response = await request(trip.id, karl.token, {
      type: 'message', id: randomUUID(), text: 'Add the market to the timeline.',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ timelineAdded: 1 });
    expect(await prisma.timelineEntry.findMany({ where: { tripId: trip.id } }))
      .toMatchObject([{ title: 'Market', subtype: 'ACTIVITY_OTHER',
        startAt: new Date('2027-01-11T08:00:00Z'), endAt: new Date('2027-01-11T09:30:00Z') }]);
    const read = await (await request(trip.id, klara.token)).json();
    expect(read.messages.filter(({ role }: { role: string }) => role === 'CHANGE'))
      .toMatchObject([{ body: 'create_timeline_entry', status: 'APPLIED', author: 'karl',
        action: { addedEntryId: expect.any(String) } }]);
  });

  it('rejects a market edit targeting a flight, then adds a separate activity without confirmation', async () => {
    const { prisma, trip, karl } = await fixture();
    const flight = await prisma.timelineEntry.create({
      data: { tripId: trip.id, entryType: 'TRANSPORT', subtype: 'FLIGHT', title: 'Krabi to Chiang Mai',
        startAt: new Date('2027-01-11T07:00:00Z'), endAt: new Date('2027-01-11T08:30:00Z') },
    });
    const data = {
      subtype: 'MARKET', title: 'Jing Jai Market Visit', locationName: 'Jing Jai Market',
      startAt: '2027-01-11T08:00:00.000Z', endAt: '2027-01-11T09:30:00.000Z',
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => tool('update_timeline_entry', { entryId: flight.id, data }))
      .mockImplementationOnce(async (_url, init) => {
        expect(JSON.parse(JSON.parse(init.body).input.at(-1).output).error)
          .toMatch(/Krabi to Chiang Mai.*TRANSPORT.*add tool/);
        return tool('update_timeline_entry', { entryId: flight.id, data: {} });
      })
      .mockImplementationOnce(async (_url, init) => {
        expect(JSON.parse(JSON.parse(init.body).input.at(-1).output).error).toContain('at least one field');
        return tool('add_timeline_entries', { entries: [{ ...data, entryType: 'ACTIVITY' }] });
      })
      .mockImplementationOnce(async () => outputText('I changed the flight and added five events.')));
    const response = await request(trip.id, karl.token, {
      type: 'message', id: randomUUID(), text: 'Update the timeline with the market visit from the PDF.',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ timelineAdded: 1 });
    expect(await prisma.timelineEntry.findUnique({ where: { id: flight.id } })).toEqual(flight);
    expect(await prisma.timelineEntry.findFirst({ where: { tripId: trip.id, entryType: 'ACTIVITY' } }))
      .toMatchObject({ title: 'Jing Jai Market Visit', subtype: 'MARKET' });
    const read = await (await request(trip.id, karl.token)).json();
    expect(read.messages.filter(({ role }: { role: string }) => role === 'CHANGE'))
      .toMatchObject([{ body: 'create_timeline_entry', status: 'APPLIED' }]);
    expect(read.messages.find(({ role }: { role: string }) => role === 'ASSISTANT').body)
      .toBe('Lade till 1 händelse på tidslinjen: Jing Jai Market Visit.\n\n' +
        'Trails avvisade en ogiltig ändring av en befintlig händelse på tidslinjen.');
  });

  it('reports an incompatible old approval clearly and still allows genuine edits to the flight', async () => {
    const { prisma, trip, karl, klara } = await fixture();
    const flight = await prisma.timelineEntry.create({
      data: { tripId: trip.id, entryType: 'TRANSPORT', subtype: 'FLIGHT', title: 'Krabi to Chiang Mai',
        startAt: new Date('2027-01-11T07:00:00Z'), endAt: new Date('2027-01-11T08:30:00Z') },
    });
    const bad = await prisma.plannerChatMessage.create({
      data: { tripId: trip.id, role: 'CHANGE', body: 'update_timeline_entry', status: 'PENDING',
        action: { name: 'update_timeline_entry', args: { entryId: flight.id, data: { entryType: 'ACTIVITY',
          title: 'Jing Jai Market Visit' } }, version: flight.updatedAt.toISOString() } },
    });
    const rejected = await request(trip.id, klara.token, { type: 'apply', id: bad.id });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: 'change_failed', detail: expect.stringContaining('The entry type is fixed') });
    expect(await prisma.timelineEntry.findUnique({ where: { id: flight.id } })).toEqual(flight);

    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => tool('update_timeline_entry', {
        entryId: flight.id, data: { notes: 'Check in early' },
      }))
      .mockImplementationOnce(async () => outputText('<planner_notes>Bring your passport to check in.</planner_notes>')));
    const reply = await request(trip.id, karl.token, {
      type: 'message', id: randomUUID(), text: 'Add a check-in note to Krabi to Chiang Mai and tell me what to bring.',
    });
    expect(reply.status).toBe(200);
    const read = await (await request(trip.id, klara.token)).json();
    expect(read.messages.find(({ role }: { role: string }) => role === 'ASSISTANT').body)
      .toBe('1 ändring väntar på godkännande.\n\nBring your passport to check in.');
    const pending = read.messages.find(({ status }: { status: string }) => status === 'PENDING');
    expect(pending.action.target).toBe(flight.title);
    expect(await prisma.timelineEntry.findUnique({ where: { id: flight.id } })).toEqual(flight);
    expect((await request(trip.id, klara.token, { type: 'apply', id: pending.id })).status).toBe(200);
    expect(await prisma.timelineEntry.findUnique({ where: { id: flight.id } }))
      .toMatchObject({ title: flight.title, subtype: 'FLIGHT', notes: 'Check in early' });
  });

  it('accepts a legacy generic category and reports why an invalid proposal failed', async () => {
    const { prisma, trip, karl } = await fixture();
    const data = {
      entryType: 'ACTIVITY', subtype: 'ACTIVITY', title: 'Market',
      locationName: 'Market', startAt: '2027-01-11T08:00',
    };
    const [valid, invalid] = await Promise.all([data, { ...data, subtype: 'INVALID' }].map((fields) =>
      prisma.plannerChatMessage.create({
        data: { tripId: trip.id, role: 'CHANGE', status: 'PENDING', body: 'create_timeline_entry',
          action: { name: 'create_timeline_entry', args: { data: fields } } },
      })));
    expect((await request(trip.id, karl.token, { type: 'apply', id: valid.id })).status).toBe(200);
    const rejected = await request(trip.id, karl.token, { type: 'apply', id: invalid.id });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: 'change_failed', detail: expect.stringContaining('subtype') });
    const read = await (await request(trip.id, karl.token)).json();
    expect(read.messages.find(({ id }: { id: string }) => id === invalid.id))
      .toMatchObject({ status: 'FAILED', action: { failureDetail: expect.stringContaining('subtype') } });
    expect(await prisma.timelineEntry.count()).toBe(1);
  });

  it('keeps already added timeline entries visible when the provider fails to finish its reply', async () => {
    const { trip, karl, klara } = await fixture();
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => tool('create_timeline_entry', { data: {
        entryType: 'ACTIVITY', subtype: 'SHOPPING', title: 'Market', locationName: 'Market', startAt: '2027-01-11T08:00',
      } }))
      .mockImplementationOnce(async () => new Response(null, { status: 503 })));
    const response = await request(trip.id, karl.token, {
      type: 'message', id: randomUUID(), text: 'Add the market to the timeline.',
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ timelineAdded: 1 });
    const read = await (await request(trip.id, klara.token)).json();
    expect(read.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ body: 'create_timeline_entry', status: 'APPLIED' }),
    ]));
  });

  it('shares photos and PDFs, protects downloads, and reads an earlier PDF before proposing an edit', async () => {
    const { prisma, trip, otherTrip, karl, klara } = await fixture();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1cAAAAASUVORK5CYII=', 'base64');
    const pdf = onePagePdf();
    const provider = vi.fn().mockImplementationOnce(async (_url, init) => {
      const payload = JSON.parse(init.body);
      expect(payload.tools.map(({ name }: { name: string }) => name)).not.toContain('create_timeline_entry');
      const content = payload.input[0].content;
      expect(content.map(({ type }: { type: string }) => type)).toEqual(['input_text', 'input_image', 'input_file']);
      expect(content[1].image_url).toBe('data:image/png;base64,' + png.toString('base64'));
      expect(content[2]).toMatchObject({
        filename: 'Itinerary.pdf', file_data: 'data:application/pdf;base64,' + Buffer.from(pdf).toString('base64'),
      });
      return outputText('I can read both files.');
    });
    vi.stubGlobal('fetch', provider);
    const form = new FormData();
    form.set('id', randomUUID());
    form.append('files', new Blob([new Uint8Array(png)], { type: 'application/octet-stream' }), 'Screenshot.png');
    form.append('files', new Blob([pdf], { type: 'application/pdf' }), 'Itinerary');
    const url = 'https://trails.test/api/v1/trips/' + trip.id + '/planner-chat';
    const context = { params: Promise.resolve({ tripId: trip.id }) };
    const upload = await POST(new NextRequest(url, {
      method: 'POST', headers: { authorization: 'Bearer ' + karl.token }, body: form,
    }), context);
    expect(upload.status).toBe(200);

    const chat = await (await request(trip.id, klara.token)).json();
    const files = chat.messages.find(({ role }: { role: string }) => role === 'USER').attachments;
    expect(files).toEqual([
      { id: expect.any(String), filename: 'Screenshot.png', mimeType: 'image/png', sizeBytes: png.length },
      { id: expect.any(String), filename: 'Itinerary.pdf', mimeType: 'application/pdf', sizeBytes: pdf.length },
    ]);
    const attachmentId = files[1].id;
    const fileRequest = new NextRequest(url + '/files/' + attachmentId, {
      headers: { authorization: 'Bearer ' + klara.token },
    });
    const file = await download(fileRequest, { params: Promise.resolve({ tripId: trip.id, attachmentId }) });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(file.headers.get('content-disposition')).toContain('attachment;');
    expect(await file.text()).toBe(pdf);
    expect((await download(fileRequest, { params: Promise.resolve({ tripId: otherTrip.id, attachmentId }) })).status).toBe(404);
    expect((await download(new NextRequest(fileRequest.url), { params: Promise.resolve({ tripId: trip.id, attachmentId }) })).status).toBe(401);

    provider.mockImplementationOnce(async (_url, init) => {
      const payload = JSON.parse(init.body);
      const transcript = JSON.parse(payload.input[0].content).transcript;
      expect(transcript[0].attachments[1].id).toBe(attachmentId);
      expect(init.body).not.toContain('data:application/pdf');
      return tool('read_chat_attachment', { id: attachmentId });
    }).mockImplementationOnce(async (_url, init) => {
      const output = JSON.parse(init.body).input.at(-1).output;
      expect(output[1].file_data).toBe('data:application/pdf;base64,' + Buffer.from(pdf).toString('base64'));
      return tool('create_idea', { data: { title: 'From itinerary', priority: 'WOULD_LIKE', weatherSuitability: 'INDOOR' } });
    }).mockImplementationOnce(async () => outputText('I proposed adding an idea from the PDF.'));
    expect((await request(trip.id, klara.token, {
      type: 'message', id: randomUUID(), text: 'Add the sightseeing idea from the PDF.',
    })).status).toBe(200);
    expect(await prisma.idea.count()).toBe(0);
    const proposal = await prisma.plannerChatMessage.findFirstOrThrow({ where: { role: 'CHANGE' } });
    expect((await request(trip.id, karl.token, { type: 'apply', id: proposal.id })).status).toBe(200);
    expect(await prisma.idea.findFirst({ where: { tripId: trip.id }, select: { title: true } }))
      .toEqual({ title: 'From itinerary' });
  });

  it('reads an older PDF and saves separate Sunday activities, with visible details for rejected entries', async () => {
    const { prisma, trip, karl, klara } = await fixture();
    await prisma.trip.update({ where: { id: trip.id }, data: {
      startDate: new Date('2026-12-05'), endDate: new Date('2026-12-07'), timezone: 'Asia/Bangkok',
    } });
    vi.stubGlobal('fetch', vi.fn(async () => outputText('I can read the itinerary.')));
    const form = new FormData();
    form.set('id', randomUUID());
    form.append('files', new Blob([onePagePdf()], { type: 'application/pdf' }), 'Chiang Mai Weekend.pdf');
    const pdf = await POST(new NextRequest('https://trails.test/api/v1/trips/' + trip.id + '/planner-chat', {
      method: 'POST', headers: { authorization: 'Bearer ' + karl.token }, body: form,
    }), { params: Promise.resolve({ tripId: trip.id }) });
    expect(pdf.status).toBe(200);
    await prisma.plannerChatMessage.createMany({
      data: Array.from({ length: 22 }, (_, index) => ({
        tripId: trip.id, role: 'ASSISTANT', body: 'Later conversation ' + index, createdAt: new Date(Date.now() + 1000),
      })),
    });
    const attachment = await prisma.plannerChatAttachment.findFirstOrThrow();
    const market = {
      entryType: 'ACTIVITY', subtype: 'ACTIVITY', title: 'Sunday Walking Street',
      locationName: 'Sunday Walking Street', startAt: '2026-12-06 17:00', endAt: '2026-12-06 19:30',
      locationMapLink: 'https://goo.gl/maps/example', notes: 'From the PDF itinerary',
    };
    const recentPhotos = await prisma.plannerChatMessage.create({
      data: { tripId: trip.id, role: 'USER', body: 'Later shared photos', createdAt: new Date(Date.now() + 2000) },
    });
    await prisma.plannerChatAttachment.createMany({
      data: Array.from({ length: 20 }, (_, position) => ({
        messageId: recentPhotos.id, filename: 'Photo ' + position + '.png', mimeType: 'image/png',
        position, bytes: Buffer.from([1]), sizeBytes: 1,
      })),
    });
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async (_url, init) => {
        const { input, tools } = JSON.parse(init.body);
        const context = JSON.parse(input[0].content);
        expect(context.transcript.flatMap((turn: { attachments?: { id: string }[] }) => turn.attachments ?? [])
          .some(({ id }: { id: string }) => id === attachment.id)).toBe(false);
        expect(context.previouslySharedFiles.some(({ id }: { id: string }) => id === attachment.id)).toBe(false);
        expect(tools.find(({ name }: { name: string }) => name === 'add_timeline_entries').parameters.properties.entries.items)
          .toBeTruthy();
        return tool('read_chat_attachment', { filename: 'Chiang Mai Weekend.pdf' });
      })
      .mockImplementationOnce(async (_url, init) => {
        const output = JSON.parse(init.body).input.at(-1).output;
        expect(output[1].filename).toBe('Chiang Mai Weekend.pdf');
        return tool('add_timeline_entries', { entries: [
          market, null,
          { ...market, title: 'Jing Jai Market', locationName: 'Jing Jai Market',
            startAt: '2026-12-06 08:00', endAt: '2026-12-06 09:30', subtype: undefined, category: 'ACTIVITY' },
          { ...market, title: 'Invalid event', subtype: 'INVALID' },
          { ...market, title: 'Wrong section', sectionId: 'invalid' },
        ] });
      })
      .mockImplementationOnce(async (_url, init) => {
        const output = JSON.parse(JSON.parse(init.body).input.at(-1).output);
        expect(output.results).toEqual([
          expect.objectContaining({ title: 'Sunday Walking Street', applied: true }),
          expect.objectContaining({ error: expect.stringContaining('object') }),
          expect.objectContaining({ title: 'Jing Jai Market', applied: true }),
          expect.objectContaining({ title: 'Invalid event', error: expect.stringContaining('subtype') }),
          expect.objectContaining({ title: 'Wrong section', error: expect.stringContaining('sectionId') }),
        ]);
        return outputText('Two activities added.');
      }));
    const response = await request(trip.id, karl.token, {
      type: 'message', id: randomUUID(), text: 'Add the separate Sunday activities from Chiang Mai Weekend.pdf.',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ timelineAdded: 2, message: { role: 'USER', author: 'karl' } });
    expect(await prisma.timelineEntry.findMany({ where: { tripId: trip.id }, orderBy: { startAt: 'asc' } }))
      .toMatchObject([
        { title: 'Jing Jai Market', subtype: 'ACTIVITY_OTHER' },
        { title: 'Sunday Walking Street', subtype: 'ACTIVITY_OTHER' },
      ]);
    const read = await (await request(trip.id, klara.token)).json();
    expect(read.messages.filter(({ role }: { role: string }) => role === 'CHANGE')).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'FAILED', action: expect.objectContaining({
        failureDetail: expect.stringContaining('subtype'),
      }) }),
      expect.objectContaining({ status: 'APPLIED', action: expect.objectContaining({ addedEntryId: expect.any(String) }) }),
    ]));
    expect(read.messages.filter(({ status }: { status: string }) => status === 'PENDING')).toEqual([]);
  });

  it('saves to both destinations, reports a partial Google failure, and retries the linked calendar event idempotently', async () => {
    const { prisma, trip, karl, klara } = await fixture();
    await connectCalendar(trip.id, karl.id);
    let responseStep = 0;
    let failedEventId = '';
    let savedEvents = 0;
    let expectedLinkedId = '';
    const calendarEvents = new Map<string, Record<string, unknown>>();
    const addition = {
      entryType: 'ACTIVITY', subtype: 'MARKET', title: 'Market',
      locationName: 'Market square', startAt: '2027-01-11T08:30', endAt: '2027-01-11T10:00',
    };
    vi.stubGlobal('fetch', vi.fn(async (target, init) => {
      const url = new URL(String(target));
      if (url.hostname === 'oauth2.googleapis.com') {
        expect(String(init.body)).toContain('refresh_token=test-refresh-token');
        return Response.json({ access_token: 'selected-calendar-access', expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com') {
        expect(url.pathname).toContain('/calendars/trip-calendar%40group.calendar.google.com/events');
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer selected-calendar-access');
        if (init.method === 'POST') {
          const event = JSON.parse(init.body);
          expect(event.id).toMatch(/^[a-f0-9]{64}$/);
          expect(url.searchParams.get('sendUpdates')).toBe('none');
          expect(event.attendees).toBeUndefined();
          if (event.summary === 'Museum' && !failedEventId) {
            failedEventId = event.id;
            return new Response(null, { status: 403 });
          }
          if (event.summary === 'Museum') expect(event.id).toBe(failedEventId);
          else expect(event.start).toEqual({ dateTime: '2027-01-11T07:30:00.000Z', timeZone: 'Europe/Stockholm' });
          if (calendarEvents.has(event.id)) return new Response(null, { status: 409 });
          calendarEvents.set(event.id, event);
          savedEvents++;
          return Response.json(event);
        }
        const id = url.pathname.split('/').at(-1)!;
        return Response.json(calendarEvents.get(id));
      }
      const payload = JSON.parse(init.body);
      if (payload.text?.format?.name === 'calendar_write_intent') {
        expect(typeof payload.input).toBe('string');
        expect(payload.input).toContain('Google Calendar');
        expect(payload.tools).toBeUndefined();
        return outputText(JSON.stringify({ create: true, edit: false, remove: false }));
      }
      if (responseStep === 0) {
        expect(payload.tools.some(({ name }: { name: string }) => name === 'add_timeline_entries')).toBe(true);
        responseStep++;
        return tool('add_timeline_entries', { alsoAddToCalendar: true, entries: [addition,
          { ...addition, title: 'Museum', subtype: 'MUSEUM' },
        ] });
      }
      if (responseStep === 1) {
        const { results } = JSON.parse(payload.input.at(-1).output);
        expect(results[0]).toMatchObject({ applied: true, calendar: { applied: true } });
        expect(results[1]).toMatchObject({ applied: true, calendar: { error: expect.stringContaining('access was denied') } });
        expectedLinkedId = results[1].entryId;
        responseStep++;
        return outputText('The changes are done.');
      }
      if (responseStep % 2 === 0) {
        responseStep++;
        return tool('create_google_calendar_event', { timelineEntryId: expectedLinkedId });
      }
      const result = JSON.parse(payload.input.at(-1).output);
      expect(result).toMatchObject({ applied: true, eventId: failedEventId, ...(responseStep === 5 && { existing: true }) });
      responseStep++;
      return outputText('Complete.');
    }));

    const sent = await request(trip.id, klara.token, {
      type: 'message', id: randomUUID(), text: 'Add the market and museum to the timeline and Google Calendar.',
    });
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ timelineAdded: 2 });
    const read = await (await request(trip.id, karl.token)).json();
    expect(read.calendar).toMatchObject({ configured: true, calendarName: 'Our travel plans' });
    expect(read.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ body: 'create_google_calendar_event', status: 'FAILED',
        action: expect.objectContaining({ failureDetail: expect.stringContaining('access was denied') }) }),
      expect.objectContaining({ body: 'create_google_calendar_event', status: 'APPLIED' }),
    ]));
    expect(read.messages.find(({ role }: { role: string }) => role === 'ASSISTANT').body)
      .toContain('I Google Kalender: Market.');
    for (const token of [karl.token, klara.token]) {
      const retry = await request(trip.id, token, {
        type: 'message', id: randomUUID(), text: 'Add the existing museum event to Google Calendar.',
      });
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ timelineAdded: 0 });
    }
    expect(savedEvents).toBe(2);
    expect(await prisma.timelineEntry.count()).toBe(2);
    expect((await (await request(trip.id, karl.token)).json()).messages
      .filter(({ status }: { status: string }) => status === 'PENDING')).toEqual([]);
  });

  it('limits calendar edits to approved changes against the original event version and hides private events', async () => {
    const { trip, karl, klara } = await fixture();
    await connectCalendar(trip.id, karl.id);
    let etag = '"v1"';
    let writes = 0;
    const event = { id: 'existing-event', summary: 'Museum', start: { date: '2027-01-11' }, end: { date: '2027-01-12' } };
    vi.stubGlobal('fetch', vi.fn(async (target, init) => {
      const url = new URL(String(target));
      if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access', expires_in: 3600 });
      if (url.hostname === 'www.googleapis.com') {
        if (init?.method === 'PATCH') {
          expect(new Headers(init.headers).get('if-match')).toBe(etag);
          expect(JSON.parse(init.body)).toEqual({ summary: 'Museum visit' });
          writes++;
          return Response.json({ ...event, summary: 'Museum visit', etag });
        }
        if (url.pathname.endsWith('/events')) return Response.json({ items: [
          { ...event, etag }, { ...event, id: 'private-event', summary: 'Private appointment', visibility: 'private' },
        ] });
        return Response.json({ ...event, etag });
      }
      const { input, tools, text } = JSON.parse(init.body);
      if (text?.format?.name === 'calendar_write_intent') {
        expect(input).toBe('Rename Museum to Museum visit in Google Calendar.');
        return outputText(JSON.stringify({ create: false, edit: true, remove: false }));
      }
      const last = input.at(-1);
      if (input.length === 1) {
        expect(tools.some(({ name }: { name: string }) => name === 'update_google_calendar_event')).toBe(true);
        return tool('read_google_calendar', {});
      }
      const result = JSON.parse(last.output);
      if (result.items) {
        expect(result.items.map(({ id }: { id: string }) => id)).toEqual(['existing-event']);
        return tool('update_google_calendar_event', { eventId: event.id, data: { title: 'Museum visit' } });
      }
      expect(result.pendingApproval).toBe(true);
      return outputText('The museum rename is proposed.');
    }));
    async function propose() {
      const response = await request(trip.id, karl.token, {
        type: 'message', id: randomUUID(), text: 'Rename Museum to Museum visit in Google Calendar.',
      });
      expect(response.status).toBe(200);
      const page = await (await request(trip.id, klara.token)).json();
      return page.messages.find(({ status }: { status: string }) => status === 'PENDING');
    }

    const stale = await propose();
    expect(stale.body).toBe('update_google_calendar_event');
    expect(writes).toBe(0);
    etag = '"v2"';
    expect((await request(trip.id, klara.token, { type: 'apply', id: stale.id })).status).toBe(409);
    expect(writes).toBe(0);
    const fresh = await propose();
    expect((await request(trip.id, klara.token, { type: 'apply', id: fresh.id })).status).toBe(200);
    expect(writes).toBe(1);
  });

  it('does not execute a calendar write suggested by the model during a read-only request', async () => {
    const { prisma, trip, karl } = await fixture();
    await connectCalendar(trip.id, karl.id);
    let returnedTool = false;
    const provider = vi.fn(async (target, init) => {
      expect(new URL(String(target)).hostname).toBe('api.openai.com');
      const payload = JSON.parse(init.body);
      if (payload.text?.format?.name === 'calendar_write_intent') {
        expect(payload.input).toBe('What is in Google Calendar tomorrow?');
        return outputText(JSON.stringify({ create: false, edit: false, remove: false }));
      }
      if (!returnedTool) {
        returnedTool = true;
        return tool('create_google_calendar_event', { data: {
          title: 'Unrequested event', start: { date: '2027-01-11' }, end: { date: '2027-01-12' },
        } });
      }
      expect(JSON.parse(payload.input.at(-1).output).error).toContain('explicitly request');
      return outputText('No events were changed.');
    });
    vi.stubGlobal('fetch', provider);
    const response = await request(trip.id, karl.token, {
      type: 'message', id: randomUUID(), text: 'What is in Google Calendar tomorrow?',
    });
    expect(response.status).toBe(200);
    expect(provider).toHaveBeenCalledTimes(3);
    expect(await prisma.plannerChatMessage.count({ where: { role: 'CHANGE' } })).toBe(0);
  });

  it('rejects forged multipart posts and unsupported file contents without saving a message', async () => {
    const { prisma, trip, karl } = await fixture();
    const form = new FormData();
    form.set('id', randomUUID());
    form.append('files', new Blob(['<html>not an image</html>'], { type: 'image/jpeg' }), 'fake.jpeg');
    const url = 'https://trails.test/api/v1/trips/' + trip.id + '/planner-chat';
    const context = { params: Promise.resolve({ tripId: trip.id }) };
    const forged = await POST(new NextRequest(url, {
      method: 'POST', headers: { cookie: 'trails_session=' + karl.token, origin: 'https://other.trails.test' }, body: form,
    }), context);
    expect(forged.status).toBe(400);
    const invalid = await POST(new NextRequest(url, {
      method: 'POST', headers: { authorization: 'Bearer ' + karl.token }, body: form,
    }), context);
    expect(invalid.status).toBe(415);
    const huge = await POST(new NextRequest(url, {
      method: 'POST', headers: { authorization: 'Bearer ' + karl.token, 'content-length': String(21 * 1024 * 1024) }, body: form,
    }), context);
    expect(huge.status).toBe(413);
    expect(await prisma.plannerChatMessage.count()).toBe(0);
  });

});
