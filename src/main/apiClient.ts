import type { Api, FriendSnapshot, LeaderboardResponse, MeResponse } from '../shared/api'
import type { PetGrowth } from '../shared/petGrowth'

const DEFAULT_API_BASE_URL = process.env.FISH_API_BASE_URL || 'https://fishpet.ddoo.uk'

export interface ApiClientDeps {
  /** 取当前可用 access token（auth 模块）；未登录/暂时不可用返回 null */
  getAccessToken: () => Promise<string | null>
  apiBaseUrl?: string
}

export interface ApiClient {
  syncSocial: Api['syncSocial']
  friends: Api['friends']
  reportScoop: () => Promise<void>
  getLeaderboard: () => Promise<LeaderboardResponse | null>
  sendGrowthHeartbeat: (sessionId: string, signal: AbortSignal) => Promise<PetGrowth | null>
  /** 失败静默（不抛错）；调用方需要权威值时应重新 getLeaderboard */
  setShowOnLeaderboard: (show: boolean) => Promise<void>
}

export function createApiClient(deps: ApiClientDeps): ApiClient {
  const baseUrl = deps.apiBaseUrl ?? DEFAULT_API_BASE_URL

  /** 带 Bearer 的请求；未登录/网络错误/非 2xx 一律返回 null */
  async function call<T>(
    path: string,
    init?: { method?: string; body?: unknown; signal?: AbortSignal }
  ): Promise<T | null> {
    try {
      const token = await deps.getAccessToken()
      if (!token || init?.signal?.aborted) return null
      const resp = await fetch(`${baseUrl}${path}`, {
        method: init?.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: init?.signal
      })
      if (!resp.ok || resp.status === 204) return null
      return (await resp.json()) as T
    } catch {
      return null
    }
  }

  return {
    syncSocial: (body) => call('/friends/sync', {
      method: 'POST', body, signal: AbortSignal.timeout(8000)
    }),
    friends: (command) => call<FriendSnapshot>('/friends', {
      method: command ? 'POST' : 'GET',
      body: command,
      signal: AbortSignal.timeout(15_000)
    }),
    reportScoop: async () => {
      // 每次铲屎使用独立幂等键，失败不重试（ADR 0003）。
      await call('/events', { method: 'POST', body: { eventId: crypto.randomUUID() } })
    },
    getLeaderboard: async () => {
      const board = await call<LeaderboardResponse>('/leaderboard')
      if (!board || typeof board.me?.showOnLeaderboard === 'boolean') return board
      // 旧服务器只在 /me 返回上榜开关。
      const me = await call<MeResponse>('/me')
      return me ? { entries: board.entries, me } : null
    },
    sendGrowthHeartbeat: (sessionId, signal) => call<PetGrowth>('/me/growth/heartbeat', {
      method: 'POST',
      body: { sessionId },
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    }),
    setShowOnLeaderboard: async (show) => {
      await call('/me/preferences', { method: 'PUT', body: { showOnLeaderboard: show } })
    }
  }
}
