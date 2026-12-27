// Ready-made prompts (one-tap starters in AI apps that support them) and mova:// resources.
import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { projectKey, readResource, taskKey } from './access'
import { projectSummary, taskDetails } from './summaries'

const ask = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] })
const FACTS = 'Use only what the MOVA tools return. If something is missing or a tool refuses, say so instead of guessing.'

export function registerStarters(server: McpServer) {
  server.registerPrompt(
    'standup',
    {
      title: 'Daily standup',
      description: 'What moved since yesterday, what is waiting or stuck, and what is overdue.',
      argsSchema: z.object({ project: projectKey }),
    },
    ({ project }) =>
      ask(
        `Prepare a short daily standup for the MOVA project ${project}.
1. Call project_summary with "since" set to yesterday's date (its answer includes today's date in MOVA's time zone) and list what moved.
2. List what is waiting: tasks ready for client review, and tasks where changes were requested. MOVA has no "blocked" status, so do not call anything blocked unless the text says so.
3. Call whats_overdue for the project and list what is late, oldest first.
Keep it to a few lines per part, with task keys. ${FACTS}`,
      ),
  )
  server.registerPrompt(
    'sprint_review',
    {
      title: 'Sprint review',
      description: 'Progress and risks of the active sprint, plus a short note you could send the client. For the project team.',
      argsSchema: z.object({ project: projectKey }),
    },
    ({ project }) =>
      ask(
        `Prepare a sprint review for the MOVA project ${project}.
1. Call sprint_summary and report tasks done, and hours estimated against hours logged.
2. List the tasks at risk with the reasons given.
3. Draft a note of 3 to 5 sentences for the client. Mention only tasks where search_tasks shows visible_to_client as true. Leave out hours, internal statuses, priorities and names of developers. Show me the draft; do not send it.
${FACTS}`,
      ),
  )

  const text = { mimeType: 'text/plain' }
  server.registerResource(
    'project',
    new ResourceTemplate('mova://project/{key}', { list: undefined }),
    { title: 'MOVA project', description: 'The same summary as project_summary, e.g. mova://project/DEM', ...text },
    (uri, { key }, ctx) => readResource(uri, ctx, { project: String(key) }, (me) => projectSummary(me, projectKey.parse(key))),
  )
  server.registerResource(
    'task',
    new ResourceTemplate('mova://task/{key}', { list: undefined }),
    { title: 'MOVA task', description: 'The same details as get_task, e.g. mova://task/DEM-3', ...text },
    (uri, { key }, ctx) => readResource(uri, ctx, { task: String(key) }, (me) => taskDetails(me, taskKey.parse(key))),
  )
}
