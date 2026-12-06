// Vixi uptime monitor: see vixi/cloud/deploy/README.md "Monitoring".
import { loadConfig } from './config.mjs'
import { Monitor } from './monitor.mjs'
import { createServer } from './server.mjs'
import { Store } from './store.mjs'

const cfg = loadConfig()
const store = new Store(cfg.dataDir)
const monitor = new Monitor(cfg, store)
const server = createServer(monitor, store)

server.listen(cfg.port, () => {
  console.log(JSON.stringify({
    msg: 'monitor ready', port: cfg.port, checks: cfg.checks.map(c => c.id), canary: Boolean(cfg.canary),
    intervalS: cfg.intervalMs / 1000, alerts: cfg.alertsEnv ? 'file' : 'none', resolveVia: cfg.resolveVia
  }))
  monitor.start()
})

const shutdown = () => {
  monitor.stop()
  server.close()
  store.close()
  process.exit(0)
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
