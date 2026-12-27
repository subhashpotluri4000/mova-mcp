import { metadataCorsOptionsRequestHandler } from 'mcp-handler'
import { METADATA_PATH, signInDirections } from '../../../../lib/oauth'

const PATHS = ['/.well-known/oauth-protected-resource', METADATA_PATH]

export function GET(req: Request) {
  if (!PATHS.includes(new URL(req.url).pathname)) return new Response('Not found', { status: 404 })
  return Response.json(signInDirections(req), { headers: { 'Access-Control-Allow-Origin': '*' } })
}
export const OPTIONS = metadataCorsOptionsRequestHandler()
