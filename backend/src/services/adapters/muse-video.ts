/**
 * Tokenbox Muse 视频生成 Adapter
 * Create:   POST {base}/v1/videos
 * Poll:     GET  {base}/v1/videos/{taskId}
 * Download: GET  {base}/v1/videos/{taskId}/content（必须携带 Bearer Key）
 *
 * 模型与时长绑定：
 * - muse-video        1–10 秒，支持文生、首尾帧、多参考图（≤4）
 * - muse-video-{N}s   N ∈ 20/30/40/50/60，seconds 必须等于 N；仅 20s/30s 支持 video_url 续写
 * 输出固定 720p / 24fps / 带原生音频，因此忽略 resolution 与 generateAudio。
 */
import type {
  VideoProviderAdapter,
  ProviderRequest,
  AIConfig,
  VideoGenerationRecord,
  VideoGenResponse,
  VideoPollResponse,
} from './types.js'
import { joinProviderUrl } from './url.js'
import { parsePortraitVerificationResponse } from './portrait-verification.js'

const DEFAULT_MODEL = 'muse-video'
const MAX_REFERENCE_IMAGES = 4
const BASE_MODEL_MAX_SECONDS = 10
const ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1', '4:3', '3:4'])
/** 支持续写（video_url）的长视频型号 */
const EXTEND_CAPABLE_SECONDS = new Set([20, 30])

function parseUrlArray(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((url) => typeof url === 'string' && url.trim()) : []
  } catch {
    return []
  }
}

/** 从 muse-video-30s 这类型号名中解析固定时长；基础型号返回 null */
function fixedSecondsOf(model: string): number | null {
  const match = /-(\d+)s$/i.exec(model)
  return match ? Number(match[1]) : null
}

function extractError(result: any): string {
  const error = result?.error ?? result?.data?.error
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const message = error.message || JSON.stringify(error)
    return error.code ? `[${error.code}] ${message}` : message
  }
  return result?.message || 'Video generation failed'
}

export class MuseVideoAdapter implements VideoProviderAdapter {
  provider = 'muse'

  buildGenerateRequest(config: AIConfig, record: VideoGenerationRecord): ProviderRequest {
    const model = record.model || config.model || DEFAULT_MODEL
    const prompt = (record.prompt || '').trim()
    if (!prompt) throw new Error('Muse 视频生成需要填写 prompt')

    const refImages = parseUrlArray(record.referenceImageUrls)
    const refVideos = parseUrlArray(record.referenceVideoUrls)
    const refAudios = parseUrlArray(record.referenceAudioUrls)
    const fixedSeconds = fixedSecondsOf(model)

    if (refAudios.length) throw new Error('Muse 不支持参考音频')
    if (refImages.length > MAX_REFERENCE_IMAGES) {
      throw new Error(`Muse 参考图最多 ${MAX_REFERENCE_IMAGES} 张，当前 ${refImages.length} 张`)
    }
    if (refVideos.length > 1) throw new Error('Muse 续写只支持 1 个源视频')
    if (refVideos.length && !(fixedSeconds && EXTEND_CAPABLE_SECONDS.has(fixedSeconds))) {
      throw new Error(`模型 ${model} 不支持视频续写，请使用 muse-video-20s 或 muse-video-30s`)
    }

    const body: Record<string, unknown> = {
      model,
      prompt,
      seconds: String(fixedSeconds ?? this.normalizeDuration(record.duration)),
    }
    if (record.aspectRatio && ASPECT_RATIOS.has(record.aspectRatio)) body.aspect_ratio = record.aspectRatio

    const firstFrame = record.firstFrameUrl || record.imageUrl
    if (firstFrame) body.first_frame = firstFrame
    if (record.lastFrameUrl) body.last_frame = record.lastFrameUrl
    if (refImages.length) body.images = refImages
    if (refVideos.length) body.video_url = refVideos[0]

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.apiKey}`,
    }
    if (record.consumerId) headers['X-Consumer-Id'] = record.consumerId

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', '/videos'),
      method: 'POST',
      headers,
      body,
    }
  }

  parseGenerateResponse(result: any): VideoGenResponse {
    const taskId = result?.id || result?.task_id
    if (taskId) return { isAsync: true, taskId: String(taskId) }
    throw new Error('No id or task_id in Muse response')
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/v1', `/videos/${encodeURIComponent(taskId)}`),
      method: 'GET',
      headers: { 'Authorization': `Bearer ${config.apiKey}` },
      body: undefined,
    }
  }

  parsePollResponse(result: any, context?: { httpStatus?: number }): VideoPollResponse {
    const portraitVerification = parsePortraitVerificationResponse(result, context?.httpStatus)
    if (portraitVerification) return portraitVerification

    const status = String(result?.status || '').toLowerCase()
    // 成片只能通过带鉴权的 /content 下载，由 buildDownloadRequest 提供地址
    if (status === 'completed') return { status: 'completed' }
    if (status === 'failed' || status === 'cancelled') return { status: 'failed', error: extractError(result) }
    return { status: 'processing' }
  }

  buildDownloadRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/v1', `/videos/${encodeURIComponent(taskId)}/content`),
      method: 'GET',
      headers: { 'Authorization': `Bearer ${config.apiKey}` },
      body: undefined,
    }
  }

  extractVideoUrl(): string | null {
    return null
  }

  private normalizeDuration(duration?: number | null): number {
    const parsed = Math.round(Number(duration || BASE_MODEL_MAX_SECONDS))
    if (!Number.isFinite(parsed)) return BASE_MODEL_MAX_SECONDS
    return Math.min(BASE_MODEL_MAX_SECONDS, Math.max(1, parsed))
  }
}
