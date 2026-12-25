// npm run token -- dev     prints a one-hour token for the demo developer
// npm run token -- client  prints a one-hour token for the demo client
import { demoToken, loadSettings } from './demo.mjs'

try {
  loadSettings()
  console.log(await demoToken(process.argv[2]))
  console.error('\nThis token works for about 1 hour. Treat it like a password: do not share it or put it in a screenshot.')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
