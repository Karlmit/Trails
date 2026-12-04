import type { NextRequest } from 'next/server';
import { authorizePath, authorizationRequest, disconnectPlanner, exchangePlannerCredential, issuePlannerCode,
  plannerConfig, revokePlannerCredential, secretsMatch, validResource, type PlannerConfig } from '@/lib/planner/oauth';
import { SESSION_COOKIE_NAME, validateSession } from '@/lib/session';

const noStore = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

function oauthError(error: string, status = 400) {
  return Response.json({ error }, {
    status,
    headers: status === 401 ? { ...noStore, 'WWW-Authenticate': 'Basic realm="Trails Planner"' } : noStore,
  });
}

function authenticateClient(request: Request, form: URLSearchParams, config: PlannerConfig) {
  const auth = request.headers.get('authorization');
  let clientId = form.get('client_id');
  let secret = form.get('client_secret');
  if (auth) {
    const encoded = auth.match(/^Basic ([A-Za-z0-9+/=]+)$/i)?.[1];
    if (!encoded || secret || encoded.length > 4096) return false;
    const pair = Buffer.from(encoded, 'base64').toString('utf8');
    const separator = pair.indexOf(':');
    if (separator < 0) return false;
    try {
      const decode = (value: string) => decodeURIComponent(value.replace(/\+/g, ' '));
      const basicId = decode(pair.slice(0, separator));
      if (clientId && clientId !== basicId) return false;
      clientId = basicId;
      secret = decode(pair.slice(separator + 1));
    } catch {
      return false;
    }
  }
  return clientId === config.clientId && !!secret && secretsMatch(secret, config.clientSecret);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  const config = plannerConfig();
  if (!config || !['consent', 'disconnect', 'token', 'revoke'].includes(action)) return oauthError('not_found', 404);
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    return oauthError('invalid_request');
  }
  const form = await readForm(request);
  if (!form) return oauthError('invalid_request');

  if (new Set(form.keys()).size !== [...form.keys()].length) return oauthError('invalid_request');

  if (action === 'consent') {
    if (request.headers.get('origin') !== config.origin) return oauthError('access_denied', 403);
    const parsed = authorizationRequest(form, config);
    if (!parsed) return oauthError('invalid_request');
    const session = await validateSession(request.cookies.get(SESSION_COOKIE_NAME)?.value);
    if (!session) {
      form.delete('decision');
      return new Response(null, { status: 303, headers: { ...noStore, Location: config.origin + authorizePath + '?' + form } });
    }
    const callback = new URL(parsed.redirectUri);
    callback.searchParams.set('state', parsed.state);
    if (form.get('decision') === 'allow') {
      callback.searchParams.set('code', await issuePlannerCode(config, session.user.id, parsed.scope, parsed.challenge));
    } else {
      callback.searchParams.set('error', 'access_denied');
    }
    return new Response(null, { status: 303, headers: { ...noStore, Location: callback.toString() } });
  }

  if (action === 'disconnect') {
    if (request.headers.get('origin') !== config.origin) return oauthError('access_denied', 403);
    const session = await validateSession(request.cookies.get(SESSION_COOKIE_NAME)?.value);
    if (!session) return oauthError('access_denied', 401);
    await disconnectPlanner(session.user.id);
    return new Response(null, { status: 303, headers: { ...noStore, Location: config.origin + '/settings' } });
  }

  if (!authenticateClient(request, form, config)) return oauthError('invalid_client', 401);
  if (action === 'revoke') {
    const token = form.get('token');
    if (!token) return oauthError('invalid_request');
    await revokePlannerCredential(config, token);
    return new Response(null, { headers: noStore });
  }
  if (!validResource(form, config)) return oauthError('invalid_target');
  const grantType = form.get('grant_type');
  if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
    return oauthError('unsupported_grant_type');
  }
  const token = await exchangePlannerCredential(config, form, grantType === 'authorization_code' ? 'CODE' : 'REFRESH');
  if (!token) return oauthError('invalid_grant');
  if (token.error) return oauthError(token.error);
  return Response.json(token, { headers: noStore });
}

async function readForm(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      length += value.byteLength;
      if (length > 8192) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
