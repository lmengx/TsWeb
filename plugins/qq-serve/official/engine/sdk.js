import { EventIdBot } from './gateway.js'
import { acknowledgeInteraction } from './interaction-ack.js'
import { observeMessageRequests } from './diagnostics.js'

export function createBot({ appId, appSecret, onDiagnostic = () => {} }) {
  const bot = new EventIdBot({ appId, appSecret,
    baseUrl: 'https://api.bot.qq.com', tokenBaseUrl: 'https://api.bot.qq.com',
    transport: 'websocket', intents: (1 << 25) | (1 << 26), markdownSupport: false,
  })
  const report = entry => { try { onDiagnostic(entry) } catch { /* Logging cannot change delivery. */ } }
  observeMessageRequests(bot, report)
  bot.acknowledgeInteraction = async (id, code = 0) => {
    const started = Date.now()
    try {
      const response = await acknowledgeInteraction(bot, id, code)
      report({ phase: 'ack', route: 'interactions', code,
        httpStatus: response.httpStatus, durationMs: Date.now() - started })
    } catch (error) {
      report({ phase: 'ack-failure', route: 'interactions', code,
        httpStatus: error.httpStatus, platformCode: error.bizCode, durationMs: Date.now() - started })
      throw error
    }
  }
  return bot
}
