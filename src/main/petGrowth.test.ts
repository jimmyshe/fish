import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPetGrowth } from './petGrowth'
import type { PetGrowth } from '../shared/petGrowth'

const first = { level: 1, experience: 29, experiencePerLevel: 30 }
const upgraded = { level: 2, experience: 0, experiencePerLevel: 30 }

describe('联网宠物等级', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
  afterEach(() => vi.useRealTimers())

  it('只在登录后报到，断网保留进度，重连时只提示一次升级', async () => {
    const heartbeat = vi.fn<(sessionId: string, signal: AbortSignal) => Promise<PetGrowth | null>>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(upgraded)
    const onLevelUp = vi.fn()
    const growth = createPetGrowth({ heartbeat, onChanged: vi.fn(), onLevelUp })

    await vi.advanceTimersByTimeAsync(60_000)
    expect(heartbeat).not.toHaveBeenCalled()
    growth.setSignedIn(true)
    expect(growth.get()).toEqual({ status: 'connecting', progress: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(growth.get()).toEqual({ status: 'online', progress: first })
    expect(onLevelUp).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(growth.get()).toEqual({ status: 'disconnected', progress: first })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(heartbeat).toHaveBeenCalledTimes(4)
    expect(new Set(heartbeat.mock.calls.map(([id]) => id)).size).toBe(1)
    expect(growth.get()).toEqual({ status: 'online', progress: upgraded })
    expect(onLevelUp).toHaveBeenCalledTimes(1)
    expect(onLevelUp).toHaveBeenCalledWith(2)
  })

  it('休眠时中止旧会话，恢复时重开，登出后忽略未完成的请求', async () => {
    let completeRequest: (progress: PetGrowth) => void = () => {}
    const heartbeat = vi.fn<(sessionId: string, signal: AbortSignal) => Promise<PetGrowth | null>>()
      .mockResolvedValueOnce(first)
      .mockImplementation(() => new Promise((resolve) => { completeRequest = resolve }))
    const onLevelUp = vi.fn()
    const growth = createPetGrowth({ heartbeat, onChanged: vi.fn(), onLevelUp })

    growth.setSignedIn(true)
    await vi.advanceTimersByTimeAsync(0)
    growth.suspend()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(heartbeat).toHaveBeenCalledTimes(1)
    expect(heartbeat.mock.calls[0][1].aborted).toBe(true)
    growth.resume()
    expect(heartbeat.mock.calls[1][0]).not.toBe(heartbeat.mock.calls[0][0])
    growth.setSignedIn(false)
    expect(heartbeat.mock.calls[1][1].aborted).toBe(true)
    completeRequest(upgraded)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(heartbeat).toHaveBeenCalledTimes(2)
    expect(growth.get()).toEqual({ status: 'signed-out', progress: null })
    expect(onLevelUp).not.toHaveBeenCalled()
  })
})
