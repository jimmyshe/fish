import { computed, onMounted, onUnmounted, ref, type Ref } from 'vue'
import type { AuthState, Visit } from '../../../shared/api'
import type { PetEngine } from '../lib/petEngine'
import { usePetScheduler } from './usePetScheduler'

/** 只有游乐场领取事件。会话切换、休眠或网络中断时，本地租期兜底让鱼回家。 */
export function useSocial(engine: PetEngine, species: Ref<string>, palette: Ref<string>) {
  const scheduler = usePetScheduler()
  const visit = ref<Visit | null>(null)
  const away = computed(() => !!visit.value?.active && visit.value.away)
  const guest = computed(() => visit.value?.active && !visit.value.away ? visit.value : null)
  const shrimp = ref<{ x: number; y: number; name: string } | null>(null)
  let revision = 0
  let unsubscribe: (() => void) | undefined
  let unsubscribeSocial: (() => void) | undefined

  function reset() {
    revision++
    unsubscribeSocial?.()
    scheduler.cancelAll()
    visit.value = null
    shrimp.value = null
    engine.setAway(false)
    engine.clearShrimp()
  }

  function start(auth: AuthState) {
    reset()
    if (!auth.signedIn) return
    const session = revision
    const device = crypto.randomUUID()
    let sharing = false
    const received = new Set<string>()
    let pending = false
    let refresh = false
    unsubscribeSocial = window.api.onSocialChanged(() => {
      if (pending) refresh = true
      else void poll()
    })
    async function poll() {
      scheduler.cancel('sync')
      pending = true
      const started = Date.now()
      const body = sharing
        ? { device, species: species.value, palette: palette.value, sleeping: engine.snapshot.isSleeping }
        : { device }
      const result = await window.api.syncSocial(body).catch(() => null)
      pending = false
      if (session !== revision) return
      const elapsed = Math.max(0, Date.now() - started)
      if (result && elapsed < 15_000) {
        const next = result.visit
        if (next && !next.active && !next.away && next.id !== visit.value?.id) {
          engine.showMessage(next.username + ' 想来串门，去鱼友圈看看吧！', 6000)
        }
        visit.value = next && next.remaining > elapsed ? next : null
        engine.setAway(away.value)
        scheduler.after('lease', Math.min(20_000, next?.remaining ?? 20_000) - elapsed, () => {
          visit.value = null
          engine.setAway(false)
        })
        const snack = result.snack
        if (snack && !received.has(snack.id) && snack.remaining > elapsed + 900 && !away.value) {
          received.add(snack.id)
          scheduler.after('forget-' + snack.id, 30_000, () => received.delete(snack.id))
          const point = { x: window.innerWidth * (0.3 + Math.random() * 0.4), y: window.innerHeight * 0.42 }
          shrimp.value = { ...point, name: snack.username }
          scheduler.after('shrimp', 900, () => {
            shrimp.value = null
            if (Date.now() - started >= snack.remaining || away.value) return
            engine.showMessage('来自 ' + snack.username + ' 的虾仁', 4000)
            engine.placeFishFood(point, true)
          })
        }
        const first = !sharing && result.sharing
        sharing = result.sharing
        if (first) refresh = true
      }
      if (refresh) {
        refresh = false
        return void poll()
      }
      scheduler.after('sync', sharing ? 5000 : 30_000, () => { void poll() })
    }
    void poll()
  }

  onMounted(async () => {
    if (!window.api) return
    unsubscribe = window.api.onAuthStateChanged(start)
    const initial = await window.api.getAuthState()
    if (!revision) start(initial)
  })
  onUnmounted(() => { unsubscribe?.(); reset() })
  return { away, guest, shrimp }
}
