import { WhatsOnChainBackend, type WhatsOnChainNetwork } from './chain/whatsonchain.js'
import { createServer } from './http.js'
import { VERSION } from './index.js'

const port = Number(process.env['PORT'] ?? 8080)
const network = (process.env['WOC_NETWORK'] ?? 'main') as WhatsOnChainNetwork
const apiKey = process.env['WOC_API_KEY']

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`PORT must be an integer from 0 to 65535, not ${JSON.stringify(process.env['PORT'])}`)
  process.exit(2)
}
if (!['main', 'test', 'stn'].includes(network)) {
  console.error(`WOC_NETWORK must be main, test or stn, not ${network}`)
  process.exit(2)
}

const backend = new WhatsOnChainBackend({ network, ...(apiKey == null || apiKey === '' ? {} : { apiKey }) })
const server = createServer(backend)

server.listen(port, () => {
  console.log(JSON.stringify({ level: 'info', message: 'did:bsv resolver listening', version: VERSION, port, network, apiKey: apiKey != null && apiKey !== '' }))
})

const shutdown = (signal: string): void => {
  console.log(JSON.stringify({ level: 'info', message: 'shutting down', signal }))
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 5000).unref()
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
