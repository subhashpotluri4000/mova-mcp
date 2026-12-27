import { generateProtectedResourceMetadata, getPublicOrigin } from 'mcp-handler'
import { settings } from './env'

const ENDPOINT = '/api/mcp'
export const METADATA_PATH = `/.well-known/oauth-protected-resource${ENDPOINT}`

/** Tells an AI app that people sign in to this server through MOVA's Supabase project (RFC 9728). */
export function signInDirections(req: Request) {
  return generateProtectedResourceMetadata({
    authServerUrls: [`${settings().url}/auth/v1`],
    resourceUrl: getPublicOrigin(req) + ENDPOINT,
    additionalMetadata: {
      resource_name: 'MOVA',
      bearer_methods_supported: ['header'],
      // Only what is needed to know who signed in. Without this, apps ask for everything Supabase offers.
      scopes_supported: ['email'],
    },
  })
}
