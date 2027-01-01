import { installLocalPreviewApi } from './local-api.js'

const preview = installLocalPreviewApi({ playersPreview: true })
const refresh = () => document.querySelector('.refresh-btn')?.click()
document.querySelector('#preview-scenario').addEventListener('change', event => {
  preview.playerFixtures.setScenario(event.target.value)
  document.querySelector('#preview-action-result').textContent = '已切换场景，点击玩家查看状态与可执行操作。'
  refresh()
})
document.querySelector('#preview-submit-password').addEventListener('click', () => {
  document.querySelector('#preview-action-result').textContent = preview.playerFixtures.submitPassword(document.querySelector('#preview-password').value)
  refresh()
})
document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
  preview.playerFixtures.setMode(button.dataset.mode)
  refresh()
}))
document.querySelector('#preview-login').addEventListener('click', () => {
  preview.playerFixtures.setMode('mixed')
  preview.playerFixtures.login()
  refresh()
})
document.querySelector('#preview-theme').addEventListener('click', () => {
  const root = document.documentElement
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark'
  localStorage.setItem('tsweb_theme', root.dataset.theme)
})
window.playerPreview = preview
if (!location.hash) location.hash = '/s/players'
await import('../../../client/main.js')
