import { computed, ref, watch, type Ref } from 'vue'
import type { Visit } from '../../../shared/api'
import { createPetEngine, type PetEngine } from '../lib/petEngine'
import { resolvePalette, resolveSpecies, type PetModelProps } from '../lib/species'
import type { Vec } from '../lib/fishMotion'
import { usePetScheduler } from './usePetScheduler'

/** 访客使用独立运动引擎，不持久化位置，不重复上报进食和铲屎。 */
export function useVisitor(guest: Ref<Visit | null>, host: PetEngine, food: Ref<Vec | null>, sleeping: Ref<boolean>) {
  const scheduler = usePetScheduler()
  const position = ref({ x: 0, y: 0 })
  const left = ref(false)
  const phase = ref<PetModelProps['eatingPhase']>(null)
  const species = computed(() => resolveSpecies(guest.value?.pet.species))
  const props = computed<PetModelProps>(() => ({
    effectiveMood: sleeping.value ? 'sleeping' : 'normal',
    facingLeft: left.value, isSleeping: sleeping.value, isScared: false,
    isRainbow: false, isPooping: false, eatingPhase: phase.value,
    mousePos: { x: 0, y: 0 },
    palette: resolvePalette(species.value, guest.value?.pet.palette).colors
  }))

  watch(() => guest.value?.id, (id, _, cleanup) => {
    if (!id) return
    const visitor = createPetEngine({
      followHostSleep: true,
      initialFishPos: { x: 0, y: window.innerHeight / 2 - 100 },
      poopEnabled: false,
      adapter: {
        onFishPositionChange: pos => { position.value = pos },
        onFacingChange: value => { left.value = value }
      }
    })
    position.value = visitor.fishPos
    left.value = visitor.facingLeft
    phase.value = null
    const stop = visitor.subscribe(snapshot => { phase.value = snapshot.eatingPhase })
    const rest = watch(sleeping, asleep => {
      if (asleep) visitor.fallAsleep()
      else visitor.wakeUp()
    }, { immediate: true })
    const share = watch(food, point => {
      if (point) visitor.placeFishFood({ x: point.x, y: point.y })
    }, { immediate: true })
    scheduler.after('souvenir', 45_000, () => { host.leaveSouvenir(visitor) })
    cleanup(() => {
      scheduler.cancel('souvenir')
      rest()
      share()
      stop()
      visitor.destroy()
    })
  })
  return { visitorPos: position, visitorProps: props, visitorSpecies: species }
}
