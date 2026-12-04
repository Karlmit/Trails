import { authorizePath, oauthPath, plannerConfig, plannerPath, plannerScopes } from '@/lib/planner/oauth';

export function GET(_request: Request, context: {
  params: Promise<{ metadata: string; resource?: string[] }>;
}) {
  return context.params.then(({ metadata, resource }) => {
    const config = plannerConfig();
    if (!config) return new Response(null, { status: 404 });

    if (metadata === 'oauth-protected-resource' &&
        (!resource || '/' + resource.join('/') === plannerPath)) {
      return Response.json({
        resource: config.resource,
        authorization_servers: [config.origin],
        scopes_supported: plannerScopes,
        bearer_methods_supported: ['header'],
      });
    }
    if (metadata === 'oauth-authorization-server' && !resource) {
      return Response.json({
        issuer: config.origin,
        authorization_endpoint: config.origin + authorizePath,
        token_endpoint: config.origin + oauthPath + '/token',
        revocation_endpoint: config.origin + oauthPath + '/revoke',
        scopes_supported: plannerScopes,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        revocation_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      });
    }
    return new Response(null, { status: 404 });
  });
}
