import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/v1/trips/[tripId]/planner-chat/route';
import { issueSession } from '@/lib/session';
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
});
