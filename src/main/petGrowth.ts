import { randomUUID } from 'crypto'
import type { PetGrowth, PetGrowthState } from '../shared/petGrowth'

const HEARTBEAT_MS = 30_000

export function createPetGrowth({
  heartbeat,
  onChanged,
  onLevelUp
}: {
  heartbeat: (sessionId: string, signal: AbortSignal) => Promise<PetGrowth | null>
  onChanged: (state: PetGrowthState) => void
  onLevelUp: (level: number) => void
}) {
  let state: PetGrowthState = { status: 'signed-out', progress: null }
  let signedIn = false
  let suspended = false
  let stopped = false
  let requestScope: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  function publish(next: PetGrowthState): void {
    state = next
    onChanged(next)
  }

  function stopHeartbeat(): void {
    clearTimeout(timer)
    requestScope?.abort()
    requestScope = undefined
  }

  function startHeartbeat(): void {
    if (!signedIn || suspended || stopped || requestScope) return
    const scope = new AbortController()
    requestScope = scope
    // 休眠恢复、重新登录和重新启动应用都开始一段新的在线时间。
    const sessionId = randomUUID()

    async function tick(): Promise<void> {
      const startedAt = performance.now()
      const progress = await heartbeat(sessionId, scope.signal)
      if (scope.signal.aborted) return

      const previous = state.progress
      if (progress) {
        publish({ status: 'online', progress })
        if (previous && progress.level > previous.level) onLevelUp(progress.level)
      } else {
        publish({ status: 'disconnected', progress: previous })
      }
      const delay = Math.max(0, HEARTBEAT_MS - (performance.now() - startedAt))
      timer = setTimeout(() => { void tick() }, delay)
    }

    void tick()
  }

  function setSignedIn(value: boolean): void {
    if (stopped) return
    stopHeartbeat()
    signedIn = value
    publish({ status: value ? 'connecting' : 'signed-out', progress: null })
    startHeartbeat()
  }

  return {
    get: () => state,
    setSignedIn,
    suspend: () => {
      suspended = true
      stopHeartbeat()
    },
    resume: () => {
      suspended = false
      startHeartbeat()
    },
    dispose: () => {
      stopped = true
      stopHeartbeat()
    }
  }
}
