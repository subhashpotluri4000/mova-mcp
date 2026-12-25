import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { POST } from '../src/app/api/mcp/route'

const ENDPOINT = 'http://localhost/api/mcp'
const toRoute = (input: string | URL | Request, init?: RequestInit) => POST(new Request(input, init))

/** One raw tool call, without the client library. */
export const rawCall = (tool: string, authorization?: string) =>
  toRoute(ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization && { authorization }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } }),
  })

/** A real MCP client talking to the route in this process. */
export async function connect(token: string) {
  const client = new Client({ name: 'tests', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(ENDPOINT), {
      fetch: toRoute,
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  )
  const text = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args })
    const [block] = result.content as { text: string }[]
    return { text: block.text, isError: result.isError === true }
  }
  const data = async (name: string, args?: Record<string, unknown>): Promise<any> => {
    const answer = await text(name, args)
    if (answer.isError) throw new Error(answer.text)
    return JSON.parse(answer.text.split('<mova_data>')[1].split('</mova_data>')[0])
  }
  return { client, text, data }
}
