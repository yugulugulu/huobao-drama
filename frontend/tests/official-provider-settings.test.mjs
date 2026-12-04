import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const settingsPage = readFileSync(new URL('../app/pages/settings.vue', import.meta.url), 'utf8')
const useApi = readFileSync(new URL('../app/composables/useApi.ts', import.meta.url), 'utf8')

function providerPresetBlock(serviceType) {
  const presetsStart = settingsPage.indexOf('const providerPresets = {')
  assert.notEqual(presetsStart, -1, 'missing providerPresets')
  const marker = `  ${serviceType}: {`
  const start = settingsPage.indexOf(marker, presetsStart)
  assert.notEqual(start, -1, `missing ${serviceType} provider presets`)
  const end = settingsPage.indexOf('\n  },', start)
  assert.notEqual(end, -1, `unterminated ${serviceType} provider presets`)
  return settingsPage.slice(start, end)
}

test('settings page exposes official provider templates only', () => {
  assert.doesNotMatch(settingsPage, /provider:\s*'chatfire'/i)
  assert.doesNotMatch(settingsPage, /openrouter/i)
  assert.doesNotMatch(settingsPage, /快捷配置|chatfire/i)
  assert.doesNotMatch(useApi, /chatfire/i)
  assert.doesNotMatch(useApi, /openrouter/i)

  assert.match(settingsPage, /const providers = \['gemini', 'openai', 'deepseek', 'volcengine'\]/)
  assert.match(settingsPage, /text: \['gemini', 'openai', 'deepseek', 'volcengine'\]/)
  assert.match(settingsPage, /image: \['gemini', 'openai', 'volcengine'\]/)
  assert.match(settingsPage, /video: \['openai', 'volcengine', 'muse'\]/)
  assert.match(settingsPage, /providersByType\[cfgForm\.service_type\]/)
  assert.match(settingsPage, /TOKENBOX_BASE_URL = 'https:\/\/tokenbox\.you'/)
  assert.doesNotMatch(settingsPage, /https:\/\/generativelanguage\.googleapis\.com/)
  assert.doesNotMatch(settingsPage, /https:\/\/api\.openai\.com/)
  assert.doesNotMatch(settingsPage, /https:\/\/ark\.cn-beijing\.volces\.com/)
  assert.doesNotMatch(settingsPage, /https:\/\/api\.deepseek\.com/)
  assert.doesNotMatch(settingsPage, /https:\/\/dashscope\.aliyuncs\.com/)
  assert.doesNotMatch(settingsPage, /https:\/\/api\.vidu\.com/)
  assert.doesNotMatch(settingsPage, /\['ali'|'ali',|, 'ali'\]/)
  assert.doesNotMatch(settingsPage, /快捷配置|chatfire/i)
  assert.doesNotMatch(settingsPage, /https:\/\/api\.minimax\.io/)
})

test('settings page offers official default model IDs', () => {
  assert.match(settingsPage, /gemini-3\.1-pro-preview/)
  assert.match(settingsPage, /gemini-3\.5-flash/)
  assert.match(settingsPage, /gemini-3-flash-preview/)
  assert.match(settingsPage, /gpt-5\.6-sol/)
  assert.match(settingsPage, /deepseek-chat/)
  assert.match(settingsPage, /deepseek-reasoner/)
  assert.match(settingsPage, /gemini-3-pro-image/)
  assert.match(settingsPage, /gemini-3\.1-flash-image/)
  assert.match(settingsPage, /gpt-image-2/)
  assert.match(settingsPage, /doubao-seedance-2-0-260128/)
  assert.match(settingsPage, /doubao-seedance-2-0-fast-260128/)
  assert.match(settingsPage, /doubao-seedance-2-0-mini-260615/)
  assert.doesNotMatch(settingsPage, /deepseek-v4-pro/)
  assert.doesNotMatch(settingsPage, /gpt-5\.4/)
  assert.doesNotMatch(settingsPage, /doubao-seed-1-6/)
  assert.doesNotMatch(settingsPage, /wan2\.6-t2i/)
  assert.doesNotMatch(settingsPage, /wan2\.6-i2v-flash/)
  assert.doesNotMatch(settingsPage, /viduq3-turbo/)
  assert.doesNotMatch(settingsPage, /viduq3-pro/)
  assert.doesNotMatch(settingsPage, /gemini-2\.5-flash/)
  assert.doesNotMatch(settingsPage, /gpt-4\.1-mini/)
  assert.doesNotMatch(settingsPage, /gpt-image-1/)
  assert.doesNotMatch(settingsPage, /gemini-3-pro-image-preview/)
  assert.doesNotMatch(settingsPage, /gemini-3\.1-flash-image-preview/)
  assert.doesNotMatch(settingsPage, /doubao-seedream/)
  assert.doesNotMatch(settingsPage, /speech-2\.8-hd/)
})

test('only text service configs expose the connection test button', () => {
  assert.match(settingsPage, /v-if="st\.type === 'text'" class="btn btn-ghost btn-sm" @click="testExistingCfg\(c\)">测试/)
})

test('settings page offers DeepSeek for text only', () => {
  assert.match(providerPresetBlock('text'), /deepseek/i)
  assert.doesNotMatch(providerPresetBlock('image'), /'ali'|minimax/i)
  assert.doesNotMatch(providerPresetBlock('video'), /'ali'|'vidu'|minimax/i)
  assert.match(providerPresetBlock('video'), /volcengine/)
  assert.doesNotMatch(settingsPage, /audio:\s*\{/)
})

test('settings page fetches and multi-selects upstream models', () => {
  assert.match(settingsPage, /获取模型/)
  assert.match(settingsPage, /modelOptions\.length/)
  assert.match(settingsPage, /type="checkbox"/)
  assert.match(settingsPage, /aiConfigAPI\.models/)
  assert.match(useApi, /models: \(d: any\) => api\.post<\{ models: string\[\] \}>\('\/ai-configs\/models'/)
})
