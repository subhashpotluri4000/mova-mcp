import type { McpServer } from '@modelcontextprotocol/server'
import { registerInboxTools } from './inbox-tools'
import { registerStarters } from './starters'
import { registerTaskTools } from './task-tools'
import { registerTeamTools } from './team-tools'

export function registerAll(server: McpServer) {
  registerTaskTools(server)
  registerTeamTools(server)
  registerInboxTools(server)
  registerStarters(server)
}
