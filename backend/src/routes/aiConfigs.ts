import { Hono } from 'hono'
import { and, eq } from 'drizzle-orm'
import { db, getInsertId, schema } from '../db/index.js'
import { success, notFound, created, badRequest, now } from '../utils/response.js'
import { toSnakeCase } from '../utils/transform.js'
import { joinProviderUrl } from '../services/adapters/url.js'
import { isOfficialProvider, TOKENBOX_BASE_URL } from '../services/ai.js'
import { redactUrl, logTaskError, logTaskProgress, logTaskSuccess } from '../utils/task-logger.js'
import { currentUser } from '../middleware/auth.js'

const app = new Hono()

function bearerHeaders(apiKey?: string, withJson = false) {
  const headers: Record<string, string> = {}
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  if (withJson) headers['Content-Type'] = 'application/json'
  return headers
}

function geminiHeaders(apiKey?: string, withJson = false) {
  const headers: Record<string, string> = {}
  if (apiKey) {
    headers['x-goog-api-key'] = apiKey
  }
  if (withJson) headers['Content-Type'] = 'application/json'
  return headers
}

function buildProbe(serviceType: string, provider: string, baseUrl: string, model?: string, apiKey?: string) {
  const p = provider.toLowerCase()
  const m = model || ''

  if (p === 'gemini') {
    const modelName = m || 'gemini-3.1-pro-preview'
    if (modelName.startsWith('gemini-3')) {
      return {
        method: 'POST',
        url: joinProviderUrl(baseUrl, '/v1beta', '/interactions'),
        headers: geminiHeaders(apiKey, true),
        body: serviceType === 'image'
          ? { model: modelName, input: 'test', response_format: { type: 'image' } }
          : { model: modelName, input: 'test' },
      }
    }
    const url = new URL(joinProviderUrl(baseUrl, '/v1beta', `/models/${modelName}:generateContent`))
    if (apiKey) url.searchParams.set('key', apiKey)
    return { method: 'POST', url: url.toString(), headers: geminiHeaders(apiKey, true), body: {} }
  }

  if (p === 'openai' || p === 'deepseek') {
    if (serviceType === 'video') {
      return {
        method: 'POST',
        url: joinProviderUrl(baseUrl, '/v1', '/video/generations'),
        headers: bearerHeaders(apiKey, true),
        body: {},
      }
    }
    return {
      method: 'GET',
      url: joinProviderUrl(baseUrl, '/v1', '/models'),
      headers: bearerHeaders(apiKey),
      body: undefined,
    }
  }

  if (p === 'muse') {
    // 空 body 创建请求：Key 有效时上游返回 400 参数错误，无效时返回 401
    return {
      method: 'POST',
      url: joinProviderUrl(baseUrl, '/v1', '/videos'),
      headers: bearerHeaders(apiKey, true),
      body: {},
    }
  }

  if (p === 'volcengine') {
    const path = serviceType === 'video'
      ? '/contents/generations/tasks'
      : serviceType === 'text'
        ? '/chat/completions'
        : '/images/generations'
    return {
      method: 'POST',
      url: joinProviderUrl(baseUrl, '/api/v3', path),
      headers: bearerHeaders(apiKey, true),
      body: {},
    }
  }

  return {
    method: 'GET',
    url: joinProviderUrl(baseUrl, '', m ? `/${m}` : '/'),
    headers: bearerHeaders(apiKey),
    body: undefined,
  }
}

// GET /ai-configs?service_type=text
app.get('/', async (c) => {
  const serviceType = c.req.query('service_type')
  const userId = currentUser(c).id
  let rows = await db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.userId, userId))
  if (serviceType) rows = rows.filter(r => r.serviceType === serviceType)

  const parsed = rows.map(r => ({
    ...toSnakeCase(r),
    base_url: TOKENBOX_BASE_URL,
    model: r.model ? JSON.parse(r.model) : [],
  }))
  return success(c, parsed)
})

// POST /ai-configs
app.post('/', async (c) => {
  const body = await c.req.json()
  const userId = currentUser(c).id
  const ts = now()
  const serviceType = typeof body.service_type === 'string' ? body.service_type.trim().toLowerCase() : body.service_type
  const provider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : body.provider

  // 验证必填字段
  if (!serviceType || !provider) {
    return badRequest(c, 'service_type and provider are required')
  }
  if (!isOfficialProvider(serviceType, provider)) {
    return badRequest(c, 'Unsupported service_type/provider')
  }

  const res = await db.insert(schema.aiServiceConfigs).values({
    userId,
    serviceType,
    provider,
    name: body.name || `${provider}-${serviceType}`,
    baseUrl: TOKENBOX_BASE_URL,
    apiKey: body.api_key || '',
    model: JSON.stringify(body.model || []),
    priority: body.priority || 0,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  })

  const [row] = await db.select().from(schema.aiServiceConfigs)
    .where(and(eq(schema.aiServiceConfigs.id, getInsertId(res)), eq(schema.aiServiceConfigs.userId, userId)))

  return created(c, {
    ...toSnakeCase(row),
    model: row.model ? JSON.parse(row.model) : [],
  })
})

// POST /ai-configs/test
app.post('/test', async (c) => {
  const body = await c.req.json()
  const serviceType = typeof body.service_type === 'string' ? body.service_type.trim().toLowerCase() : body.service_type
  const provider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : body.provider
  if (!serviceType || !provider) {
    return badRequest(c, 'service_type and provider are required')
  }
  if (!isOfficialProvider(serviceType, provider)) {
    return badRequest(c, 'Unsupported service_type/provider')
  }

  const model = Array.isArray(body.model) ? body.model[0] : body.model
  const probe = buildProbe(serviceType, provider, TOKENBOX_BASE_URL, model, body.api_key)
  const probeUrl = redactUrl(probe.url)

  logTaskProgress('AIConfig', 'probe-start', {
    serviceType,
    provider,
    method: probe.method,
    url: probeUrl,
  })

  try {
    const resp = await fetch(probe.url, {
      method: probe.method,
      headers: probe.headers,
      body: probe.body ? JSON.stringify(probe.body) : undefined,
    })
    const text = await resp.text()
    const reachable = [200, 204, 400, 401, 403].includes(resp.status)
    const payload = {
      ok: resp.ok,
      reachable,
      status: resp.status,
      status_text: resp.statusText,
      method: probe.method,
      url: probeUrl,
      message: reachable
        ? (resp.ok ? '端点可访问，认证与路径基本正常' : '端点已响应，请根据状态码判断认证或路径是否正确')
        : '端点未按预期响应，请检查 Base URL 和代理前缀',
      response_preview: text.slice(0, 240),
    }
    if (reachable) {
      logTaskSuccess('AIConfig', 'probe-done', {
        provider: body.provider,
        status: resp.status,
        url: probeUrl,
      })
    } else {
      logTaskError('AIConfig', 'probe-unexpected', {
        provider: body.provider,
        status: resp.status,
        url: probeUrl,
      })
    }
    return success(c, payload)
  } catch (error: any) {
    logTaskError('AIConfig', 'probe-failed', {
      provider: body.provider,
      url: probeUrl,
      error: error.message,
    })
    return success(c, {
      ok: false,
      reachable: false,
      method: probe.method,
      url: probeUrl,
      message: error.message || '请求失败',
      response_preview: '',
    })
  }
})

// POST /ai-configs/models: query the upstream OpenAI-compatible model catalog.
app.post('/models', async (c) => {
  const body = await c.req.json()
  const serviceType = typeof body.service_type === 'string' ? body.service_type.trim().toLowerCase() : body.service_type
  const provider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : body.provider
  if (!serviceType || !provider || !isOfficialProvider(serviceType, provider)) {
    return badRequest(c, 'Unsupported service_type/provider')
  }
  if (!body.api_key) return badRequest(c, 'api_key is required')

  try {
    const resp = await fetch(joinProviderUrl(TOKENBOX_BASE_URL, '/v1', '/models'), {
      headers: bearerHeaders(body.api_key),
    })
    const payload: any = await resp.json().catch(() => null)
    if (!resp.ok) return badRequest(c, payload?.error?.message || payload?.message || `上游请求失败 (${resp.status})`)

    const entries = Array.isArray(payload) ? payload : payload?.data || payload?.models || []
    const models = entries
      .map((item: any) => typeof item === 'string' ? item : item?.id || item?.name)
      .filter((model: any): model is string => typeof model === 'string' && model.trim().length > 0)
      .map((model: string) => model.trim())
      .filter((model: string, index: number, all: string[]) => all.indexOf(model) === index)
    return success(c, { models })
  } catch (error: any) {
    return badRequest(c, error.message || '获取模型失败')
  }
})

// GET /ai-configs/:id
app.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const userId = currentUser(c).id
  const [row] = await db.select().from(schema.aiServiceConfigs).where(and(eq(schema.aiServiceConfigs.id, id), eq(schema.aiServiceConfigs.userId, userId)))
  if (!row) return notFound(c)
  return success(c, {
    ...toSnakeCase(row),
    base_url: TOKENBOX_BASE_URL,
    model: row.model ? JSON.parse(row.model) : [],
  })
})

// PUT /ai-configs/:id
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const userId = currentUser(c).id
  const body = await c.req.json()
  const [existing] = await db.select().from(schema.aiServiceConfigs).where(and(eq(schema.aiServiceConfigs.id, id), eq(schema.aiServiceConfigs.userId, userId)))
  if (!existing) return notFound(c)

  const rawServiceType = 'service_type' in body ? body.service_type : existing.serviceType
  const rawProvider = 'provider' in body ? body.provider : existing.provider
  const serviceType = typeof rawServiceType === 'string' ? rawServiceType.trim().toLowerCase() : rawServiceType
  const provider = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : rawProvider
  if (!isOfficialProvider(serviceType, provider)) {
    return badRequest(c, 'Unsupported service_type/provider')
  }

  const updates: Record<string, any> = { updatedAt: now() }

  if ('service_type' in body) updates.serviceType = serviceType
  if ('provider' in body) updates.provider = provider
  if ('name' in body) updates.name = body.name
  updates.baseUrl = TOKENBOX_BASE_URL
  if ('api_key' in body) updates.apiKey = body.api_key
  if ('model' in body) updates.model = JSON.stringify(body.model)
  if ('priority' in body) updates.priority = body.priority
  if ('is_active' in body) updates.isActive = body.is_active

  await db.update(schema.aiServiceConfigs).set(updates).where(and(eq(schema.aiServiceConfigs.id, id), eq(schema.aiServiceConfigs.userId, userId)))
  return success(c)
})

// DELETE /ai-configs/:id
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const userId = currentUser(c).id
  await db.delete(schema.aiServiceConfigs).where(and(eq(schema.aiServiceConfigs.id, id), eq(schema.aiServiceConfigs.userId, userId)))
  return success(c)
})

// GET /ai-providers
export const aiProviders = new Hono()
aiProviders.get('/', async (c) => {
  const rows = await db.select().from(schema.aiServiceProviders)
  const parsed = rows.map(r => ({
    ...toSnakeCase(r),
    preset_models: r.presetModels ? JSON.parse(r.presetModels) : [],
  }))
  return success(c, parsed)
})

export default app
