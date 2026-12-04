import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PlannerCredentialKind, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

export const plannerPath = '/api/v1/planner/mcp';
export const authorizePath = '/planner/authorize';
export const oauthPath = '/api/v1/planner/oauth';
export const plannerScope = 'trails:plan';
export const plannerScopes = [plannerScope, 'offline_access'];
const accessLifetime = 60 * 60;
const refreshLifetime = 30 * 24 * 60 * 60;
const pkceValue = /^[A-Za-z0-9._~-]{43,128}$/;
const opaqueToken = /^[A-Za-z0-9_-]{43}$/;

// Serialize grant changes for a Trails user, including disconnect and rotation.
function lockPlannerUser(tx: Prisma.TransactionClient, userId: string) {
  return tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'trails-planner:' + userId}, 0))::text`;
}

export function plannerConfig() {
  const {
    COOKIE_SECURE: secureCookies,
    TRAILS_PLANNER_ORIGIN: origin,
    TRAILS_PLANNER_CLIENT_ID: clientId,
    TRAILS_PLANNER_CLIENT_SECRET: clientSecret,
    TRAILS_PLANNER_REDIRECT_URI: redirectUri,
  } = process.env;
  if (secureCookies !== 'true' || !origin || !clientId || !clientSecret || clientSecret.length < 32 || !redirectUri) return null;
  try {
    const site = new URL(origin);
    const callback = new URL(redirectUri);
    if (site.protocol !== 'https:' || site.origin !== origin || callback.protocol !== 'https:' ||
        callback.username || callback.password || callback.hash) return null;
    return {
      origin, clientId, clientSecret, redirectUri,
      resource: `${origin}${plannerPath}`,
      resourceMetadata: `${origin}/.well-known/oauth-protected-resource${plannerPath}`,
    };
  } catch {
    return null;
  }
}

export type PlannerConfig = NonNullable<ReturnType<typeof plannerConfig>>;

export function authorizationRequest(params: URLSearchParams, config: PlannerConfig) {
  const redirectUri = params.get('redirect_uri');
  const state = params.get('state');
  const challenge = params.get('code_challenge');
  const scopes = (params.get('scope') ?? plannerScope).split(/\s+/).filter(Boolean);
  if (params.get('client_id') !== config.clientId || redirectUri !== config.redirectUri ||
      params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' ||
      !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || !state || state.length > 1024 ||
      !validResource(params, config) || !scopes.includes(plannerScope) ||
      !scopes.every((scope) => plannerScopes.includes(scope))) return null;
  return { redirectUri, state, challenge, scope: [...new Set(scopes)].join(' ') };
}

export function validResource(params: URLSearchParams, config: PlannerConfig): boolean {
  const resources = params.getAll('resource');
  // The issuer serves one OAuth resource, including for clients that omit RFC 8707's optional parameter.
  return resources.length === 0 || (resources.length === 1 && resources[0] === config.resource);
}

export function secretsMatch(left: string, right: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

function credentialHash(config: PlannerConfig, token: string) {
  return createHmac('sha256', config.clientSecret)
    .update(JSON.stringify([config.clientId, config.resource, config.redirectUri, token]))
    .digest('hex');
}

function credential(config: PlannerConfig, userId: string, kind: PlannerCredentialKind,
  scope: string, lifetime: number, grantId: string, challenge?: string) {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    data: {
      hash: credentialHash(config, token), userId, kind, scope, grantId, challenge,
      expiresAt: new Date(Date.now() + lifetime * 1000),
    },
  };
}

export async function issuePlannerCode(config: PlannerConfig, userId: string, scope: string, challenge: string) {
  const code = credential(config, userId, 'CODE', scope, 5 * 60, randomUUID(), challenge);
  await prisma.$transaction(async (tx) => {
    await lockPlannerUser(tx, userId);
    await tx.plannerCredential.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } });
    await tx.plannerCredential.create({ data: code.data });
  });
  return code.token;
}

export async function exchangePlannerCredential(config: PlannerConfig, params: URLSearchParams,
  kind: 'CODE' | 'REFRESH') {
  const token = params.get(kind === 'CODE' ? 'code' : 'refresh_token');
  if (!token || !opaqueToken.test(token)) return null;
  const verifier = params.get('code_verifier');
  if (kind === 'CODE' && (params.get('redirect_uri') !== config.redirectUri ||
      !verifier || !pkceValue.test(verifier))) return null;

  const hash = credentialHash(config, token);
  const owner = await prisma.plannerCredential.findUnique({ where: { hash }, select: { userId: true } });
  if (!owner) return null;
  return prisma.$transaction(async (tx) => {
    await lockPlannerUser(tx, owner.userId);
    const now = new Date();
    const grant = await tx.plannerCredential.findUnique({ where: { hash } });
    if (!grant || grant.kind !== kind || grant.usedAt || grant.expiresAt <= now) return null;
    if (kind === 'CODE') {
      const expected = createHash('sha256').update(verifier!).digest('base64url');
      if (!grant.challenge || !secretsMatch(expected, grant.challenge)) return null;
    }
    const grantedScopes = grant.scope.split(' ');
    const requestedScopes = params.get('scope')?.trim().split(/\s+/) ?? grantedScopes;
    if (!requestedScopes.includes(plannerScope) || requestedScopes.some((scope) => !grantedScopes.includes(scope))) {
      return { error: 'invalid_scope' } as const;
    }
    const accessScope = [...new Set(requestedScopes)].join(' ');
    if (kind === 'CODE') {
      await tx.plannerCredential.delete({ where: { hash } });
    } else {
      // Keep used refresh token hashes until expiration so revocation can still identify the family.
      await tx.plannerCredential.update({ where: { hash }, data: { usedAt: now } });
    }
    await tx.plannerCredential.deleteMany({ where: { userId: grant.userId, expiresAt: { lte: now } } });

    const access = credential(config, grant.userId, 'ACCESS', accessScope, accessLifetime, grant.grantId);
    const refresh = grant.scope.split(' ').includes('offline_access')
      ? credential(config, grant.userId, 'REFRESH', grant.scope, refreshLifetime, grant.grantId)
      : null;
    await tx.plannerCredential.createMany({ data: refresh ? [access.data, refresh.data] : [access.data] });
    return {
      token_type: 'Bearer', access_token: access.token, expires_in: accessLifetime, scope: accessScope,
      ...(refresh ? { refresh_token: refresh.token } : {}),
    };
  });
}

export async function plannerUser(request: Request, config: PlannerConfig) {
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
  if (!token) return null;
  const grant = await prisma.plannerCredential.findUnique({
    where: { hash: credentialHash(config, token), kind: 'ACCESS', expiresAt: { gt: new Date() } },
    include: { user: true },
  });
  return grant?.scope.split(' ').includes(plannerScope) ? grant.user : null;
}

export async function revokePlannerCredential(config: PlannerConfig, token: string | null) {
  if (!token || !opaqueToken.test(token)) return;
  const grant = await prisma.plannerCredential.findUnique({
    where: { hash: credentialHash(config, token), kind: { in: ['ACCESS', 'REFRESH'] } },
    select: { userId: true, grantId: true },
  });
  if (!grant) return;
  await prisma.$transaction(async (tx) => {
    await lockPlannerUser(tx, grant.userId);
    await tx.plannerCredential.deleteMany({ where: { grantId: grant.grantId } });
  });
}

export async function disconnectPlanner(userId: string) {
  await prisma.$transaction(async (tx) => {
    await lockPlannerUser(tx, userId);
    await tx.plannerCredential.deleteMany({ where: { userId } });
  });
}
