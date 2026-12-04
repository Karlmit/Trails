import { createHash, randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as mcp } from '@/app/api/v1/planner/mcp/route';
import { POST as oauth } from '@/app/api/v1/planner/oauth/[action]/route';
import { GET as metadata } from '@/app/.well-known/[metadata]/[[...resource]]/route';
import { GET as listTrips } from '@/app/api/v1/trips/route';
import { issueSession, SESSION_COOKIE_NAME } from '@/lib/session';
import { proxy } from '@/proxy';
import { hasTestDatabase, resetDb, testPrisma } from '../helpers/db';

const origin = 'https://trails.example.test';
const resource = origin + '/api/v1/planner/mcp';
const clientId = 'trails-test';
const clientSecret = 'test-client-secret-which-is-long-enough';
const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';

beforeEach(() => {
  vi.stubEnv('COOKIE_SECURE', 'true');
  vi.stubEnv('TRAILS_PLANNER_ORIGIN', origin);
  vi.stubEnv('TRAILS_PLANNER_CLIENT_ID', clientId);
  vi.stubEnv('TRAILS_PLANNER_CLIENT_SECRET', clientSecret);
  vi.stubEnv('TRAILS_PLANNER_REDIRECT_URI', redirectUri);
});

afterEach(() => vi.unstubAllEnvs());

async function rpc(method: string, params: object = {}, token?: string) {
  const response = await mcp(new Request(resource, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
  expect(response.status).toBe(200);
  const json = await response.json();
  expect(json.error).toBeUndefined();
  return json.result;
}

function mcpRequest(token: string) {
  return new Request(resource, {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
  });
}

function call(name: string, args: object = {}, token?: string) {
  return rpc('tools/call', { name, arguments: args }, token);
}

function postOAuth(action: string, form: Record<string, string>, cookie?: string, from = origin, basic = false) {
  return oauth(new NextRequest(origin + '/api/v1/planner/oauth/' + action, {
    method: 'POST', body: new URLSearchParams(form),
    headers: {
      origin: from,
      ...(cookie ? { cookie: `${SESSION_COOKIE_NAME}=${cookie}` } : {}),
      ...(basic ? { authorization: `Basic ${Buffer.from(clientId + ':' + clientSecret).toString('base64')}` } : {}),
    },
  }), { params: Promise.resolve({ action }) });
}

describe('planner discovery', () => {
  it('lets discovery and linking reach Next route handlers without a Trails session', async () => {
    for (const path of ['/api/v1/planner/mcp', '/api/v1/planner/oauth/token',
      '/api/v1/planner/oauth/consent', '/api/v1/planner/oauth/revoke',
      '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/api/v1/planner/mcp', '/planner/authorize']) {
      const response = await proxy(new NextRequest(origin + path));
      expect(response.headers.get('x-middleware-next'), path).toBe('1');
    }
    const consent = await proxy(new NextRequest(origin + '/planner/authorize'));
    expect(consent.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
  });

  it('initializes, lists typed tools, and prompts to link before tool execution', async () => {
    const initialized = await rpc('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    });
    expect(initialized.serverInfo.name).toBe('trails');
    const { tools } = await rpc('tools/list');
    expect(tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'list_timeline_entries', annotations: { readOnlyHint: true, openWorldHint: false } }),
      expect.objectContaining({ name: 'delete_idea', annotations: expect.objectContaining({ destructiveHint: true }) }),
      expect.objectContaining({ name: 'create_idea', inputSchema: expect.objectContaining({
        required: ['data'],
        properties: { data: expect.objectContaining({ required: expect.arrayContaining(['tripId', 'title']) }) },
      }) }),
    ]));
    expect(new Set(tools.map((tool: { name: string }) => tool.name)).size).toBe(tools.length);
    expect(await call('list_trips')).toMatchObject({
      isError: true, _meta: { 'mcp/www_authenticate': [expect.stringContaining('/.well-known/oauth-protected-resource')] },
    });
  });

  it('publishes metadata for the exact resource and disables discovery without configuration', async () => {
    const request = new Request(origin + '/.well-known/oauth-protected-resource');
    const response = await metadata(request, { params: Promise.resolve({
      metadata: 'oauth-protected-resource', resource: ['api', 'v1', 'planner', 'mcp'],
    }) });
    expect(await response.json()).toMatchObject({ resource, authorization_servers: [origin] });
    vi.stubEnv('TRAILS_PLANNER_CLIENT_SECRET', '');
    expect((await mcp(new Request(resource, { method: 'POST' }))).status).toBe(404);
  });
});

describe.skipIf(!hasTestDatabase)('authorized planner', () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma().$disconnect());

  async function issueCode(browserToken: string) {
    const verifier = randomBytes(32).toString('base64url');
    const form = {
      client_id: clientId, redirect_uri: redirectUri, resource,
      response_type: 'code', state: 'test-state', code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      scope: 'trails:plan offline_access', decision: 'allow',
    };
    expect((await postOAuth('consent', form, browserToken, 'https://other.example.test')).status).toBe(403);
    expect((await postOAuth('consent', { ...form, redirect_uri: 'https://other.example.test' }, browserToken)).status).toBe(400);
    const consent = await postOAuth('consent', form, browserToken);
    expect(consent.status).toBe(303);
    const callback = new URL(consent.headers.get('location')!);
    expect(callback.searchParams.get('state')).toBe('test-state');
    const code = callback.searchParams.get('code')!;
    expect(code).toBeTruthy();
    return {
      grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
      redirect_uri: redirectUri, resource, code, code_verifier: verifier,
    };
  }

  it('exchanges one-time codes, rotates refresh tokens, and isolates OAuth from normal Trails sessions', async () => {
    const actor = await testPrisma().user.create({ data: { username: 'one', passwordHash: 'unused' } });
    const { token } = await issueSession(actor.id);
    const form = await issueCode(token);
    expect((await postOAuth('token', { ...form, resource: origin + '/wrong' })).status).toBe(400);
    expect((await postOAuth('token', { ...form, client_secret: 'wrong' })).status).toBe(401);
    expect((await postOAuth('token', { ...form, code_verifier: 'x'.repeat(43) })).status).toBe(400);

    const attempts = await Promise.all([postOAuth('token', form), postOAuth('token', form)]);
    expect(attempts.map(({ status }) => status).sort()).toEqual([200, 400]);
    const { access_token, refresh_token } = await attempts.find(({ ok }) => ok)!.json();
    expect((await call('list_trips', {}, access_token)).isError).toBe(false);
    const rejected = await mcp(mcpRequest(token));
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get('www-authenticate')).toContain('invalid_token');
    expect((await listTrips(new NextRequest(origin + '/api/v1/trips', {
      headers: { authorization: `Bearer ${access_token}` },
    }))).status).toBe(401);

    const refresh = { grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token };
    const rotated = await postOAuth('token', { ...refresh, scope: 'offline_access trails:plan' });
    expect(rotated.status).toBe(200);
    expect((await postOAuth('token', refresh)).status).toBe(400);
    const replacement = await rotated.json();
    expect(replacement.refresh_token).not.toBe(refresh_token);
    // Revoking with the old refresh token must revoke its replacements too.
    expect((await postOAuth('revoke', { ...refresh, token: refresh_token })).status).toBe(200);
    expect((await mcp(mcpRequest(replacement.access_token))).status).toBe(401);
  });

  it('creates, edits, lists and removes trip content while respecting private list ownership', async () => {
    const [actor, partner] = await Promise.all(['one', 'two'].map((username) =>
      testPrisma().user.create({ data: { username, passwordHash: 'unused' } })));
    const { token } = await issueSession(actor.id);
    const form = await issueCode(token);
    const { client_id: _client, client_secret: _secret, ...basicForm } = form;
    const tokens = await postOAuth('token', basicForm, undefined, origin, true);
    expect(tokens.status).toBe(200);
    const { access_token: access } = await tokens.json();

    async function run(name: string, args: object = {}) {
      const result = await call(name, args, access);
      expect(result.isError, JSON.stringify(result)).toBe(false);
      return result.structuredContent.result;
    }

    const { id: tripId } = await run('create_trip', { data: {
      name: 'Stockholm', startDate: '2026-12-10', endDate: '2026-12-18', timezone: 'Europe/Stockholm',
    } });
    const { id: entryId } = await run('create_timeline_entry', { data: {
      tripId, entryType: 'NOTE', title: 'Arrival', startAt: '2026-12-10T18:00',
    } });
    await run('update_timeline_entry', { entryId, data: { title: 'Arrive by train' } });
    expect((await run('list_timeline_entries', { tripId })).items[0].title).toBe('Arrive by train');
    const draft = await run('create_timeline_entry', { data: {
      tripId, entryType: 'BLOG_POST', title: 'Draft', startAt: '2026-12-11T12:00',
    } });
    expect((await run('list_blog_posts', { tripId })).items[0].id).toBe(draft.id);
    const second = await run('create_timeline_entry', { data: {
      tripId, entryType: 'NOTE', title: 'The other note', startAt: '2026-12-10T18:00',
    } });
    const firstPage = await run('list_timeline_entries', { tripId, limit: 1 });
    expect(firstPage).toMatchObject({ total: 2, nextOffset: 1 });
    const secondPage = await run('list_timeline_entries', { tripId, limit: 1, offset: firstPage.nextOffset });
    expect(secondPage).toMatchObject({ total: 2, nextOffset: null });
    expect([firstPage.items[0].id, secondPage.items[0].id]).toEqual([entryId, second.id].sort());
    await run('delete_timeline_entry', { entryId: second.id });
    const train = await run('create_timeline_entry', { data: {
      tripId, entryType: 'TRANSPORT', subtype: 'TRAIN', title: 'Train', locationName: 'Central Station',
      startAt: '2026-12-10T10:00', endAt: '2026-12-10T13:00',
      startTimezone: 'Europe/Stockholm', endTimezone: 'Europe/Stockholm',
    } });
    expect((await run('update_timeline_entry', {
      entryId: train.id, data: { startAt: '2026-12-10T11:00' },
    })).startAt).toBe('2026-12-10T10:00:00.000Z');
    await run('delete_timeline_entry', { entryId: train.id });

    const { id: ideaId } = await run('create_idea', { data: {
      tripId, title: 'Museum', priority: 'WOULD_LIKE', weatherSuitability: 'INDOOR',
    } });
    await run('update_idea', { ideaId, data: { title: 'Vasa Museum' } });
    expect((await run('list_ideas', { tripId })).items[0].title).toBe('Vasa Museum');
    const scheduled = await run('schedule_idea', { ideaId, data: { startAt: '2026-12-12T10:00', isPrivate: true } });
    expect(scheduled.id).toBe(ideaId);
    expect((await call('schedule_idea', { ideaId, data: { startAt: '2026-12-12T15:00' } }, access)).isError).toBe(true);
    expect((await run('get_timeline_entry', { entryId: ideaId })).isPrivate).toBe(true);
    await run('delete_timeline_entry', { entryId: ideaId });
    await run('delete_idea', { ideaId });
    expect((await run('list_ideas', { tripId })).total).toBe(0);

    const privateList = await testPrisma().checklist.create({ data: {
      tripId, title: 'Private', createdByUserId: partner.id, isPrivate: true,
    } });
    const { id: checklistId } = await run('create_checklist', { data: { tripId, title: 'Packing' } });
    const { id: itemId } = await run('create_checklist_item', { data: { checklistId, text: 'Umbrella' } });
    await run('update_checklist_item', { itemId, data: { checked: true } });
    expect((await run('list_checklists', { tripId })).items.map((item: { id: string }) => item.id)).toEqual([checklistId]);
    expect((await run('list_checklist_items', { checklistId })).items[0].checked).toBe(true);
    expect((await call('delete_checklist', { checklistId: privateList.id }, access)).isError).toBe(true);
    await run('delete_checklist_item', { itemId });
    await run('delete_timeline_entry', { entryId });
    expect((await run('list_checklist_items', { checklistId })).total).toBe(0);
    expect((await run('list_timeline_entries', { tripId })).total).toBe(0);
    expect((await postOAuth('disconnect', { disconnect: 'true' }, token)).status).toBe(303);
    expect((await mcp(mcpRequest(access))).status).toBe(401);
  });
});
