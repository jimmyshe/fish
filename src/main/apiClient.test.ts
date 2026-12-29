import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApiClient } from './apiClient'

// ── 测试接缝 ──────────────────────────────────────
// 假 API：真实本地 HTTP 服务器接收请求。
// auth 注入为假的 getAccessToken（伪造已登录/未登录），不碰真 auth 流程。

interface ReceivedRequest {
  method: string
  path: string
  contentType: string | undefined
  authorization: string | undefined
  body: Record<string, unknown> | null
}

interface FakeApi {
  baseUrl: string
  requests: ReceivedRequest[]
  /** 下一次请求响应的状态码（默认 200） */
  nextStatus: number | null
  legacy?: boolean
  showOnLeaderboard: boolean
  close: () => Promise<void>
}

async function startFakeApi(): Promise<FakeApi> {
  const fake: FakeApi = { baseUrl: '', requests: [], nextStatus: null, showOnLeaderboard: true, close: () => Promise.resolve() }

  const sendJson = (res: import('http').ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Connection': 'close' })
    res.end(JSON.stringify(body))
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const readBody = (cb: (body: Record<string, unknown> | null) => void): void => {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => cb(raw ? JSON.parse(raw) : null))
    }
    readBody((body) => {
      fake.requests.push({ method: req.method ?? '', path: url.pathname, contentType: req.headers['content-type'], authorization: req.headers.authorization, body })
      const status = fake.nextStatus ?? 200
      fake.nextStatus = null
      if (url.pathname === '/friends') {
        sendJson(res, status, { code: 'ABCDEF123456', contacts: [], error: body ? 'self' : null })
        return
      }
      if (req.method === 'POST' && url.pathname === '/events') {
        res.writeHead(status === 200 ? 204 : status, { Connection: 'close' })
        res.end()
        return
      }
      if (req.method === 'GET' && url.pathname === '/me') {
        sendJson(res, status, status === 200 ? { count: 6, rank: 2, showOnLeaderboard: fake.showOnLeaderboard } : {})
        return
      }
      if (req.method === 'POST' && url.pathname === '/me/growth/heartbeat') {
        sendJson(res, status, status === 200 ? { level: 2, experience: 3, experiencePerLevel: 30 } : {})
        return
      }
      if (req.method === 'GET' && url.pathname === '/leaderboard') {
        sendJson(res, status, status === 200
          ? { entries: [{ rank: 1, username: 'jimmy', count: 42 }, { rank: 2, username: '小鱼干', count: 6 }], me: { rank: 2, count: 6, showOnLeaderboard: fake.legacy ? undefined : fake.showOnLeaderboard } }
          : {})
        return
      }
      if (req.method === 'PUT' && url.pathname === '/me/preferences') {
        if (status === 200 && body) fake.showOnLeaderboard = Boolean(body.showOnLeaderboard)
        sendJson(res, status, status === 200 ? { showOnLeaderboard: fake.showOnLeaderboard } : {})
        return
      }
      sendJson(res, 404, {})
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.close = () => new Promise<void>((resolve) => server.close(() => resolve()))
  return fake
}

describe('apiClient（联网 API）', () => {
  let fake: FakeApi

  beforeEach(async () => {
    fake = await startFakeApi()
  })

  afterEach(async () => {
    await fake.close()
  })

  function createClient(token: string | null) {
    return createApiClient({ getAccessToken: async () => token, apiBaseUrl: fake.baseUrl })
  }

  it('鱼友圈读写共用认证，保留业务提示，断线或未登录返回 null', async () => {
    expect(await createClient(null).friends()).toBeNull()
    expect(fake.requests).toHaveLength(0)
    const api = createClient('access')
    const command = { action: 'invite', code: 'ABCDEF123456' } as const
    expect((await api.friends())?.code).toBe(command.code)
    expect((await api.friends(command))?.error).toBe('self')
    expect(fake.requests).toMatchObject([
      { method: 'GET', path: '/friends', authorization: 'Bearer access', body: null },
      { method: 'POST', path: '/friends', authorization: 'Bearer access', body: command }
    ])
    fake.nextStatus = 503
    expect(await api.friends()).toBeNull()
  })

  it('每次铲屎带认证和独立 UUID，接受 204 空响应', async () => {
    const api = createClient('access-token-1')
    await api.reportScoop()
    await api.reportScoop()
    expect(fake.requests).toHaveLength(2)
    for (const request of fake.requests) {
      expect(request).toEqual({
        method: 'POST', path: '/events', authorization: 'Bearer access-token-1',
        contentType: 'application/json',
        body: { eventId: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/) }
      })
    }
    expect(fake.requests[0].body?.eventId).not.toBe(fake.requests[1].body?.eventId)
  })

  it('未登录不上报，服务器错误或断网时静默丢弃', async () => {
    await createClient(null).reportScoop()
    expect(fake.requests).toHaveLength(0)
    const api = createClient('access-token-1')
    fake.nextStatus = 500
    await api.reportScoop()
    expect(fake.requests).toHaveLength(1)
    await fake.close()
    await expect(api.reportScoop()).resolves.toBeUndefined()
  })

  it('等级报到携带认证和会话 ID，退出后的报到不发出', async () => {
    const scope = new AbortController()
    const sessionId = 'efe71ae5-1fd6-4d00-8beb-90a7d7c937f2'
    const api = createClient('access-token-1')
    expect(await api.sendGrowthHeartbeat(sessionId, scope.signal)).toEqual({
      level: 2, experience: 3, experiencePerLevel: 30
    })
    expect(fake.requests).toEqual([{
      method: 'POST',
      path: '/me/growth/heartbeat',
      contentType: 'application/json',
      authorization: 'Bearer access-token-1',
      body: { sessionId }
    }])

    scope.abort()
    expect(await api.sendGrowthHeartbeat(sessionId, scope.signal)).toBeNull()
    expect(fake.requests).toHaveLength(1)
  })

  it('旧服务器缺少上榜开关时才补查 /me', async () => {
    fake.legacy = true
    fake.showOnLeaderboard = false
    const board = await createClient('access-token-1').getLeaderboard()
    expect(board?.me.showOnLeaderboard).toBe(false)
    expect(fake.requests.map(r => r.path)).toEqual(['/leaderboard', '/me'])
  })

  it('getLeaderboard 成功：返回榜单与本人名次', async () => {
    const api = createClient('access-token-1')
    fake.showOnLeaderboard = false
    const lb = await api.getLeaderboard()
    expect(fake.requests.map(r => r.path)).toEqual(['/leaderboard'])

    expect(lb).toEqual({
      entries: [{ rank: 1, username: 'jimmy', count: 42 }, { rank: 2, username: '小鱼干', count: 6 }],
      me: { rank: 2, count: 6, showOnLeaderboard: false }
    })
    expect(fake.requests[0].authorization).toBe('Bearer access-token-1')
  })

  it('getLeaderboard 未登录：返回 null 且不发请求', async () => {
    const api = createClient(null)
    expect(await api.getLeaderboard()).toBeNull()
    expect(fake.requests).toHaveLength(0)
  })

  it('getLeaderboard 服务器 500：返回 null（静默）', async () => {
    fake.nextStatus = 500
    const api = createClient('access-token-1')
    expect(await api.getLeaderboard()).toBeNull()
  })

  it('setShowOnLeaderboard 成功：PUT 携带开关值', async () => {
    const api = createClient('access-token-1')
    await api.setShowOnLeaderboard(false)

    expect(fake.requests[0].method).toBe('PUT')
    expect(fake.requests[0].path).toBe('/me/preferences')
    expect(fake.requests[0].body).toEqual({ showOnLeaderboard: false })
    expect(fake.requests[0].authorization).toBe('Bearer access-token-1')
  })

  it('setShowOnLeaderboard 未登录：静默返回，不发请求', async () => {
    const api = createClient(null)
    await expect(api.setShowOnLeaderboard(false)).resolves.toBeUndefined()
    expect(fake.requests).toHaveLength(0)
  })

  it('setShowOnLeaderboard 服务器 500：静默返回，不抛异常', async () => {
    fake.nextStatus = 500
    const api = createClient('access-token-1')
    await expect(api.setShowOnLeaderboard(false)).resolves.toBeUndefined()
  })
})
