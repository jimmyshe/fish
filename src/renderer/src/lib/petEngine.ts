import { PetScheduler } from '../composables/PetScheduler'
import {
  action,
  condition,
  prioritySelector,
  sequence,
  type BehaviorNode,
  type NodeStatus
} from './behaviorTree'
import { clampFishBodyPosition, clampFishPosition, FISH_BODY_CENTER, resolveInitialFishPosition } from './fishPosition'
import {
  MOTION,
  avoidanceForce,
  computeFacing,
  dashDirection,
  edgeForce,
  fishCenter,
  integrateVelocity,
  shouldScare,
  stepWanderAngle,
  FISH_CONTAINER,
  type Vec
} from './fishMotion'
import { nextPoopDelayMs, poopDropPosition, type Poop } from './poop'
import { BITE_MS, CHEW_MS, type EatingPhase } from './eating'
import {
  formatAchievementUnlockMessage,
  type AchievementDef,
  type AchievementEvent
} from '../../../shared/achievements'

export type MovementIntent = 'user-drag' | 'dash' | 'paused' | 'roam'
export type PetActionName = 'dragging' | 'scared' | 'sleeping' | 'pooping' | 'eating' | 'roaming'

export interface SwimState {
  phase: 'swim' | 'pause' | 'dash'
  vx: number
  vy: number
  angle: number
  cruise: number
  phaseLeftMs: number
}

interface FishFood {
  shrimp: boolean
  position: Vec
  placedWhileSleeping: boolean
}

export interface BehaviorSnapshot {
  currentAction: PetActionName
  movementIntent: MovementIntent
  isSleeping: boolean
  isScared: boolean
  isPooping: boolean
  isHovered: boolean
  isRainbow: boolean
  showWaterReminder: boolean
  fishFood: (Vec & { shrimp?: boolean }) | null
  eatingPhase: EatingPhase
}

export interface PetEngineAdapter {
  getViewportSize?: () => { width: number; height: number }
  onFishPositionChange?: (pos: { x: number; y: number }) => void
  onFacingChange?: (facingLeft: boolean) => void
  onPersistFishPosition?: (pos: { x: number; y: number }) => void
  onSetClickThrough?: (clickThrough: boolean) => void
  onPersistPoops?: (poops: Poop[]) => void
  onPoopsChange?: (poops: Poop[]) => void
  onReportScoop?: () => void
  onDropPoop?: () => void
  onShowMessage?: (msg: string, duration?: number) => void
  onSpawnParticles?: (chars: string[], count: number, type: string) => void
  onAchievementEvents?: (events: AchievementEvent[]) => void
}

export interface PetEngineOptions {
  /** 访客跟随接待方作息，不启动自己的闲置睡眠计时。 */
  followHostSleep?: boolean
  adapter?: PetEngineAdapter
  scheduler?: PetScheduler
  poopEnabled?: boolean
  autoStartTimers?: boolean
  initialFishPos?: { x: number; y: number }
  initialPoops?: Poop[]
}

export interface TreeContext {
  isDragging: boolean
  isScared: boolean
  isSleeping: boolean
  isPooping: boolean
  isEating: boolean
  currentAction: PetActionName
  movementIntent: MovementIntent
}

export function createRoamingAction(): BehaviorNode<TreeContext> {
  return action<TreeContext>((ctx) => {
    ctx.currentAction = 'roaming'
    ctx.movementIntent = 'roam'
    return 'RUNNING'
  })
}

export function createPetBehaviorTree(): BehaviorNode<TreeContext> {
  const draggingAction = sequence<TreeContext>([
    condition((ctx) => ctx.isDragging),
    action((ctx) => {
      ctx.currentAction = 'dragging'
      ctx.movementIntent = 'user-drag'
      return 'SUCCESS'
    })
  ])

  const scaredDashAction = sequence<TreeContext>([
    condition((ctx) => ctx.isScared),
    action((ctx) => {
      ctx.currentAction = 'scared'
      ctx.movementIntent = 'dash'
      return 'SUCCESS'
    })
  ])

  const sleepingAction = sequence<TreeContext>([
    condition((ctx) => ctx.isSleeping),
    action((ctx) => {
      ctx.currentAction = 'sleeping'
      ctx.movementIntent = 'paused'
      return 'SUCCESS'
    })
  ])

  const poopStrainingSequence = sequence<TreeContext>([
    condition((ctx) => ctx.isPooping),
    action((ctx) => {
      ctx.currentAction = 'pooping'
      ctx.movementIntent = 'paused'
      return 'SUCCESS'
    })
  ])

  const eatingAction = sequence<TreeContext>([
    condition((ctx) => ctx.isEating),
    action((ctx) => {
      ctx.currentAction = 'eating'
      ctx.movementIntent = 'paused'
      return 'RUNNING'
    })
  ])

  const roamingAction = createRoamingAction()

  return prioritySelector<TreeContext>([
    draggingAction,
    scaredDashAction,
    sleepingAction,
    poopStrainingSequence,
    eatingAction,
    roamingAction
  ])
}

const SLEEP_TIMEOUT_MS = 3 * 60 * 1000 // 3 min
const SCARED_DURATION_MS = 1800 // 1800 ms
const POOP_STRAINING_MS = 800 // 800 ms
const COMBO_WINDOW_MS = 3000 // 3 s
const RAINBOW_DURATION_MS = 5000 // 5 s
const WATER_REMINDER_INTERVAL_MS = 45 * 60 * 1000 // 45 min
const ZZZ_INTERVAL_MS = 1500 // 1.5 s

export const OVERWORK_WINDOW_MS = 10 * 1000 // 10 s 滑动窗口
export const OVERWORK_THRESHOLD = 45 // 10 秒内 45 次键鼠输入
export const OVERWORK_COOLDOWN_MS = 5 * 60 * 1000 // 5 分钟冷却

const SCARE_MESSAGES = ['呀！！', '不要过来！', '救命！', '太快了！', '(ﾟДﾟ)！']
const OVERWORK_MESSAGES = [
  '🔥 别卷了！键盘都要敲出火星子了！',
  '💦 鼠标要冒烟啦，快喝口水摸会儿鱼！',
  '🐂 生产队的驴都不敢这么连轴转！',
  '☕ 停手歇会儿！老板画的饼消化了吗？'
]
const POOP_RELIEF_MESSAGES = ['舒服了', '别看', '……', '谁把灯打开']
const SCOOP_MESSAGES = ['谢谢主人', '好人一生平安', '终于有人管了']
const RAINBOW_MESSAGES = ['🌈 彩虹鱼出现了！！', '✨ 传说中的彩鱼！', '🎊 隐藏彩蛋解锁！']
const TAP_MESSAGES = [
  '别戳我！',
  '嘿！',
  '干嘛呢~',
  '摸鱼中，勿扰',
  '好痒啊！',
  '再戳我就咬你！',
  '(=｀ω´=)',
  'o(*￣▽￣*)o',
  '在摸了在摸了！',
  '嗷！',
  '你手怎么这么凉...'
]
const MONOLOGUES = [
  '今天的水怎么这么浑浊...',
  '鱼也要996吗？',
  '上班是不可能的，这辈子...',
  '感觉有人在看我...',
  '今天午饭吃什么好呢',
  '（偷偷打了个哈欠）',
  '老板是什么味道的...',
  '我在想一件大事',
  '摸鱼的最高境界是什么',
  '鱼的记忆只有7秒... 等等刚才说啥来着',
  '我看了你好久了',
  '(*^▽^*)',
  '听说摸鱼有益健康',
  '静静地看着你们上班'
]
const WEEKLY_MONOLOGUES: Record<number, readonly string[]> = {
  1: ['周一综合症犯了，灵魂还在被窝里…', '又是星期一，先摸半小时鱼缓一缓'],
  5: ['听说今天是星期五？鱼鳍已经开始雀跃了！', '周五摸鱼，效率翻倍，快乐加倍！'],
  6: ['周末还在屏幕前？打工人真是太拼了…', '周六的鱼缸特别安静，不如早点休息吧'],
  0: ['星期天也要加班吗？鱼都替你心疼', '明天就是周一了，今晚记得早点睡！']
}

export class PetEngine {
  private readonly adapter: PetEngineAdapter
  private readonly scheduler: PetScheduler
  private readonly rootTree: BehaviorNode<TreeContext>
  private readonly subscribers = new Set<(snapshot: BehaviorSnapshot) => void>()

  // Internal states
  private _isDragging = false
  private _isScared = false
  private _isSleeping = false
  private _isPooping = false
  private _isHovered = false
  private _isRainbow = false
  private _showWaterReminder = false
  private _poopEnabled: boolean
  private _comboCount = 0
  private poopSeq = 0

  private _fishPos: { x: number; y: number }
  private _facingLeft = false
  private _poops: Poop[] = []
  private fishFood: FishFood | null = null
  private away = false
  private readonly followHostSleep: boolean
  private eatingPhase: EatingPhase = null
  private clickThrough = true

  private _mousePos: Vec = { x: 0, y: 0 }
  private hasMouseData = false
  private lastMouseTime = 0
  private lastMouseClientPos: Vec = { x: 0, y: 0 }

  private swimState: SwimState = {
    phase: 'swim',
    vx: 0,
    vy: 0,
    angle: Math.random() * Math.PI * 2,
    cruise: MOTION.CRUISE_MIN,
    phaseLeftMs: MOTION.SWIM_LEG_MIN_MS
  }
  private lastTickAt = 0
  private hasInteractMessage = false
  private _hasAchievementMessage = false
  private _interactMessage = ''
  private inputTimestamps: number[] = []
  private lastOverworkAt = -Infinity

  private currentSnapshot: BehaviorSnapshot

  constructor(options: PetEngineOptions = {}) {
    this.followHostSleep = options.followHostSleep ?? false
    this.adapter = options.adapter ?? {}
    this.scheduler = options.scheduler ?? new PetScheduler()
    this._poopEnabled = options.poopEnabled ?? true
    this._poops = options.initialPoops ? [...options.initialPoops] : []

    const viewport = this.getViewportSize()
    this._fishPos = resolveInitialFishPosition(
      options.initialFishPos?.x ?? -1,
      options.initialFishPos?.y ?? -1,
      viewport.width,
      viewport.height
    )

    this.rootTree = createPetBehaviorTree()

    this.currentSnapshot = this.evaluateSnapshot()

    if (options.autoStartTimers !== false) {
      this.scheduleSleepTimer()
      this.scheduleWaterReminder()
      this.scheduleMonologue()
      this.scheduler.every('swim-tick', MOTION.TICK_MS, () => this.swimTick())
      if (this._poopEnabled) {
        this.schedulePoop()
      }
    }
  }

  get snapshot(): BehaviorSnapshot {
    return this.currentSnapshot
  }

  getSnapshot(): BehaviorSnapshot {
    return this.currentSnapshot
  }

  get fishPos(): { x: number; y: number } {
    return this._fishPos
  }

  get facingLeft(): boolean {
    return this._facingLeft
  }

  get poops(): Poop[] {
    return this._poops
  }

  get isClickThrough(): boolean {
    return this.clickThrough
  }

  get comboCount(): number {
    return this._comboCount
  }

  get interactMessage(): string {
    return this._interactMessage
  }

  get hasAchievementMessage(): boolean {
    return this._hasAchievementMessage
  }

  get mousePos(): Vec {
    return this._mousePos
  }

  getViewportSize(): { width: number; height: number } {
    return (
      this.adapter.getViewportSize?.() ??
      (typeof window !== 'undefined'
        ? { width: window.innerWidth, height: window.innerHeight }
        : { width: 1920, height: 1080 })
    )
  }

  moveFishBy(dx: number, dy: number): void {
    this.setFishPosition({ x: this._fishPos.x + dx, y: this._fishPos.y + dy })
  }

  setFishPosition(pos: { x: number; y: number }): void {
    const viewport = this.getViewportSize()
    this.applyFishPosition(clampFishPosition(pos.x, pos.y, viewport.width, viewport.height))
  }

  private applyFishPosition(pos: Vec): void {
    this._fishPos = pos
    this.adapter.onFishPositionChange?.(pos)
  }

  updateClickThrough(hitInteractive: boolean): void {
    const desired = this._isDragging ? false : !hitInteractive
    if (desired === this.clickThrough) return
    this.clickThrough = desired
    this.adapter.onSetClickThrough?.(desired)
  }

  subscribe(listener: (snapshot: BehaviorSnapshot) => void): () => void {
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
    }
  }

  private notifySubscribers(): void {
    for (const sub of this.subscribers) {
      sub(this.currentSnapshot)
    }
  }

  evaluateTree(customCtx?: Partial<TreeContext>): NodeStatus {
    const ctx: TreeContext = {
      isDragging: this._isDragging,
      isScared: this._isScared,
      isSleeping: this._isSleeping,
      isPooping: this._isPooping,
      isEating: this.eatingPhase !== null,
      currentAction: 'roaming',
      movementIntent: 'roam',
      ...customCtx
    }
    return this.rootTree(ctx)
  }

  private evaluateSnapshot(): BehaviorSnapshot {
    const ctx: TreeContext = {
      isDragging: this._isDragging,
      isScared: this._isScared,
      isSleeping: this._isSleeping,
      isPooping: this._isPooping,
      isEating: this.eatingPhase !== null,
      currentAction: 'roaming',
      movementIntent: 'roam'
    }

    this.rootTree(ctx)

    return {
      currentAction: ctx.currentAction,
      movementIntent: ctx.movementIntent,
      isSleeping: ctx.currentAction === 'sleeping',
      isScared: this._isScared,
      isPooping: ctx.currentAction === 'pooping',
      isHovered: this._isHovered,
      isRainbow: this._isRainbow,
      showWaterReminder: this._showWaterReminder,
      fishFood: this.fishFood?.shrimp ? { ...this.fishFood.position, shrimp: true } : this.fishFood?.position ?? null,
      eatingPhase: ctx.currentAction === 'eating' ? this.eatingPhase : null
    }
  }

  private tick(suppressWakeMessage = false): void {
    const prevAction = this.currentSnapshot.currentAction
    this.currentSnapshot = this.evaluateSnapshot()
    const nextAction = this.currentSnapshot.currentAction
    this._isSleeping = nextAction === 'sleeping'
    this._isPooping = nextAction === 'pooping'

    if (prevAction !== nextAction) {
      this.handleActionTransition(prevAction, nextAction, suppressWakeMessage)
    }
    this.notifySubscribers()
  }

  private handleActionTransition(
    prevAction: PetActionName,
    nextAction: PetActionName,
    suppressWakeMessage: boolean
  ): void {
    if (prevAction !== 'sleeping' && nextAction === 'sleeping') {
      this.scheduler.every('zzz', ZZZ_INTERVAL_MS, () => {
        if (this.currentSnapshot.isSleeping) {
          this.adapter.onSpawnParticles?.(['z', 'Z', 'z'], 1, 'zzz')
        }
      })
    } else if (prevAction === 'sleeping' && nextAction !== 'sleeping') {
      this.scheduler.cancel('zzz')
      this.scheduleSleepTimer()
      if (nextAction !== 'scared' && !suppressWakeMessage) {
        this.showMessage('呼～被吵醒了...', 2000)
      }
    }

    if (prevAction !== 'pooping' && nextAction === 'pooping') {
      this.scheduler.after('poop-drop', POOP_STRAINING_MS, () => {
        this._isPooping = false
        this.dropPoop('normal')
        const msg = POOP_RELIEF_MESSAGES[Math.floor(Math.random() * POOP_RELIEF_MESSAGES.length)]
        this.showMessage(msg, 2000)
        this.tick()
      })
    } else if (prevAction === 'pooping' && nextAction !== 'pooping') {
      this.scheduler.cancel('poop-drop')
    }

    if (prevAction !== 'eating' && nextAction === 'eating') {
      this.swimState.vx = 0
      this.swimState.vy = 0
      this.scheduler.after('eat-bite', BITE_MS, () => {
        const food = this.fishFood
        this.fishFood = null
        this.eatingPhase = 'chewing'
        this.tick()
        if (food) {
          this.adapter.onAchievementEvents?.([{ type: 'feed', placedWhileSleeping: food.placedWhileSleeping }])
        }
      })
      this.scheduler.after('eat-finish', BITE_MS + CHEW_MS, () => {
        this.eatingPhase = null
        this.tick()
        this.showMessage('吧唧！谢谢投喂～')
        this.adapter.onSpawnParticles?.(['🫧', '✨'], 3, 'heart')
      })
    } else if (prevAction === 'eating' && nextAction !== 'eating') {
      this.scheduler.cancel('eat-bite')
      this.scheduler.cancel('eat-finish')
      this.eatingPhase = null
    }
  }

  // ── Dragging ────────────────────────────────────────

  startDrag(): void {
    if (this._isDragging) return
    this._isDragging = true
    this.scheduleSleepTimer()
    this.tick()
  }

  endDrag(): void {
    if (!this._isDragging) return
    this._isDragging = false
    this.onActivity()
    this.adapter.onPersistFishPosition?.(this._fishPos)
    this.tick()
  }

  getSwimState(): SwimState {
    return this.swimState
  }

  // ── Hover ───────────────────────────────────────────

  setHovered(hovered: boolean): void {
    if (this._isHovered === hovered) return
    this._isHovered = hovered
    this.tick()
  }

  // ── Mouse & Scared ──────────────────────────────────

  handleMouseActivity(x: number, y: number, now?: number): void {
    this._mousePos = { x, y }
    this.hasMouseData = true

    const currentNow = now ?? Date.now()
    const dt = currentNow - this.lastMouseTime
    let scaredTriggered = false
    if (dt > 0 && dt < 80 && !this._isScared) {
      const dx = x - this.lastMouseClientPos.x
      const dy = y - this.lastMouseClientPos.y
      const speed = Math.hypot(dx, dy) / dt
      const c = fishCenter(this._fishPos)
      const dist = Math.hypot(x - c.x, y - c.y)
      if (shouldScare(speed, dist, MOTION.NEAR_RADIUS, MOTION.SCARE_SPEED)) {
        const dashDir = dashDirection(c, this._mousePos)
        this.triggerScared(dashDir)
        scaredTriggered = true
      }
    }
    this.lastMouseTime = currentNow
    this.lastMouseClientPos = { x, y }

    if (!scaredTriggered) {
      this.onActivity()
    }
  }

  triggerScared(dashDir?: Vec): void {
    if (this._isScared) return
    this._isScared = true

    const dir =
      dashDir ??
      dashDirection(fishCenter(this._fishPos), this.hasMouseData ? this._mousePos : null)
    this.swimState.phase = 'dash'
    this.swimState.vx = dir.x * MOTION.DASH_SPEED
    this.swimState.vy = dir.y * MOTION.DASH_SPEED
    this.swimState.phaseLeftMs = MOTION.DASH_MS

    // Timer to restore
    this.scheduler.after('scared', SCARED_DURATION_MS, () => {
      this._isScared = false
      this.tick()
    })

    const msg = SCARE_MESSAGES[Math.floor(Math.random() * SCARE_MESSAGES.length)]
    this.showMessage(msg, 1500)
    this.adapter.onSpawnParticles?.(['！', '💦', '😱'], 3, 'scare')

    if (this._poopEnabled) {
      this.dropPoop('scared')
    }

    this.tick()
  }

  private randRange(min: number, max: number): number {
    return min + Math.random() * (max - min)
  }

  // ── Physics & Steering ──────────────────────────────

  setAway(value: boolean): void {
    if (value === this.away) return
    this.away = value
    if (value) {
      this.fishFood = null
      this.eatingPhase = null
      this.setHovered(false)
      this.tick()
    }
  }

  clearShrimp(): void {
    if (!this.fishFood?.shrimp) return
    this.fishFood = null
    if (this.eatingPhase === 'biting') this.eatingPhase = null
    this.tick()
  }

  placeFishFood(pos: Vec, shrimp = false): void {
    if (this.away) return
    const { width, height } = this.getViewportSize()
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) ||
      pos.x < 0 || pos.x >= width || pos.y < 0 || pos.y >= height) return
    this.fishFood = { position: { ...pos }, shrimp, placedWhileSleeping: this.currentSnapshot.isSleeping }
    if (this.eatingPhase === 'biting') this.eatingPhase = null
    this.tick()
  }

  private swimTowardFood(food: Vec, dt: number): void {
    const { width, height } = this.getViewportSize()
    const target = clampFishBodyPosition({
      x: food.x - FISH_BODY_CENTER.x,
      y: food.y - FISH_BODY_CENTER.y
    }, width, height)
    const dx = target.x - this._fishPos.x
    const dy = target.y - this._fishPos.y
    const distance = Math.hypot(dx, dy)
    if (distance <= 10) {
      this.eatingPhase = 'biting'
      this.tick()
      return
    }

    const speed = Math.min(MOTION.MAX_SPEED, distance * MOTION.TURN_RATE)
    const desired = { x: dx / distance * speed, y: dy / distance * speed }
    const velocity = integrateVelocity(
      { x: this.swimState.vx, y: this.swimState.vy }, desired, [], dt, MOTION.MAX_SPEED, MOTION.TURN_RATE
    )
    this.swimState.vx = velocity.x
    this.swimState.vy = velocity.y
    this.applyFishPosition(clampFishBodyPosition({
      x: this._fishPos.x + velocity.x * dt,
      y: this._fishPos.y + velocity.y * dt
    }, width, height))
    this.updateFacing(velocity.x)
  }

  private moveDuringSwim(dx: number, dy: number): void {
    const current = this._fishPos
    const next = { x: current.x + dx, y: current.y + dy }
    const { width, height } = this.getViewportSize()
    const clamped = clampFishPosition(next.x, next.y, width, height)
    // 吃完边缘的鱼粮后从当前位置游回常态范围，避免瞬移。
    this.applyFishPosition({
      x: Math.min(Math.max(next.x, Math.min(current.x, clamped.x)), Math.max(current.x, clamped.x)),
      y: Math.min(Math.max(next.y, Math.min(current.y, clamped.y)), Math.max(current.y, clamped.y))
    })
  }

  private updateFacing(vx: number): void {
    const facing = computeFacing(vx, this._facingLeft ? -1 : 1, MOTION.FACE_DEADZONE)
    const nextFacingLeft = facing === -1
    if (this._facingLeft !== nextFacingLeft) {
      this._facingLeft = nextFacingLeft
      this.adapter.onFacingChange?.(nextFacingLeft)
    }
  }

  swimTick(now?: number): void {
    if (this.away) return
    const currentNow = now ?? Date.now()
    if (this.lastTickAt === 0) {
      this.lastTickAt = currentNow - MOTION.TICK_MS
    }
    const dt = Math.min(Math.max((currentNow - this.lastTickAt) / 1000, 0), 0.1)
    this.lastTickAt = currentNow
    if (dt <= 0) return

    const intent = this.currentSnapshot.movementIntent
    if (intent === 'user-drag' || intent === 'paused') {
      return
    }

    if (intent === 'roam' && this.fishFood && this.swimState.phase !== 'dash') {
      this.swimTowardFood(this.fishFood.position, dt)
      return
    }

    this.swimState.phaseLeftMs -= dt * 1000

    if (this.swimState.phase === 'dash') {
      this.moveDuringSwim(this.swimState.vx * dt, this.swimState.vy * dt)
      this.updateFacing(this.swimState.vx)

      if (this.swimState.phaseLeftMs <= 0) {
        this.adapter.onPersistFishPosition?.(this._fishPos)
        this.swimState.phase = 'swim'
        this.swimState.phaseLeftMs = this.randRange(MOTION.SWIM_LEG_MIN_MS, MOTION.SWIM_LEG_MAX_MS)
        this.swimState.cruise = this.randRange(MOTION.CRUISE_MIN, MOTION.CRUISE_MAX)
      }
      return
    }

    if (this.swimState.phase === 'swim' && this.swimState.phaseLeftMs <= 0) {
      this.swimState.phase = 'pause'
      this.swimState.phaseLeftMs = this.randRange(MOTION.PAUSE_MIN_MS, MOTION.PAUSE_MAX_MS)
      this.swimState.vx = 0
      this.swimState.vy = 0
      this.adapter.onPersistFishPosition?.(this._fishPos) // 停歇即停靠点：落盘
    } else if (this.swimState.phaseLeftMs <= 0) {
      // pause 结束：恢复漫游
      this.swimState.phase = 'swim'
      this.swimState.phaseLeftMs = this.randRange(MOTION.SWIM_LEG_MIN_MS, MOTION.SWIM_LEG_MAX_MS)
      this.swimState.cruise = this.randRange(MOTION.CRUISE_MIN, MOTION.CRUISE_MAX)
    }

    if (this.swimState.phase === 'pause') {
      return
    }

    this.swimState.angle = stepWanderAngle(this.swimState.angle, MOTION.WANDER_JITTER)
    const desired = {
      x: Math.cos(this.swimState.angle) * this.swimState.cruise,
      y: Math.sin(this.swimState.angle) * this.swimState.cruise
    }
    const mouse = this.hasMouseData ? this._mousePos : null
    const viewport = this.getViewportSize()
    const vel = integrateVelocity(
      { x: this.swimState.vx, y: this.swimState.vy },
      desired,
      [
        avoidanceForce(fishCenter(this._fishPos), mouse, MOTION.AVOID_RADIUS, MOTION.AVOID_STRENGTH),
        edgeForce(
          this._fishPos,
          FISH_CONTAINER,
          { x: viewport.width, y: viewport.height },
          MOTION.EDGE_MARGIN,
          MOTION.EDGE_STRENGTH
        )
      ],
      dt,
      MOTION.MAX_SPEED,
      MOTION.TURN_RATE
    )
    this.swimState.vx = vel.x
    this.swimState.vy = vel.y
    this.moveDuringSwim(vel.x * dt, vel.y * dt)

    this.updateFacing(this.swimState.vx)
  }

  // ── Sleep Mode ──────────────────────────────────────

  private scheduleSleepTimer(): void {
    if (this.followHostSleep) return
    this.scheduler.after('sleep', SLEEP_TIMEOUT_MS, () => {
      this.fallAsleep()
    })
  }

  fallAsleep(): void {
    if (this._isSleeping) return
    this._isSleeping = true
    this.tick()
  }

  wakeUp(): void {
    if (!this._isSleeping) return
    this._isSleeping = false
    this.tick()
  }

  showMessage(msg: string, duration = 2000): void {
    if (this._hasAchievementMessage) return
    this.hasInteractMessage = true
    this._interactMessage = msg
    this.adapter.onShowMessage?.(msg, duration)
    this.tick(true)
    this.scheduler.after('interact', duration, () => {
      this.hasInteractMessage = false
      this._interactMessage = ''
      this.tick(true)
    })
  }

  celebrateAchievements(unlocked: AchievementDef[]): void {
    if (unlocked.length === 0) return
    const msg = formatAchievementUnlockMessage(unlocked)
    this._hasAchievementMessage = true
    this.hasInteractMessage = true
    this._interactMessage = msg
    this.adapter.onShowMessage?.(msg, 4000)
    this.adapter.onSpawnParticles?.(['🏅', '🎉', '✨', '⭐'], 6, 'rainbow')
    this.tick(true)
    this.scheduler.after('interact', 4000, () => {
      this._hasAchievementMessage = false
      this.hasInteractMessage = false
      this._interactMessage = ''
      this.tick(true)
    })
  }

  scheduleMonologue(): void {
    const delay = (90 + Math.random() * 120) * 1000 // 1.5~3.5 分钟
    this.scheduler.after('monologue', delay, () => {
      if (!this._isSleeping && !this._isScared && !this.hasInteractMessage) {
        const weekly = WEEKLY_MONOLOGUES[new Date().getDay()]
        const pool = weekly ? [...MONOLOGUES, ...weekly] : MONOLOGUES
        const msg = pool[Math.floor(Math.random() * pool.length)]
        this.showMessage(msg, 3000)
      }
      this.scheduleMonologue()
    })
  }

  handleWorkInput(now = Date.now()): void {
    this.onActivity()
    this.inputTimestamps = this.inputTimestamps.filter((t) => now - t <= OVERWORK_WINDOW_MS)
    this.inputTimestamps.push(now)

    if (
      this.inputTimestamps.length >= OVERWORK_THRESHOLD &&
      !this._isDragging &&
      !this._isScared &&
      now - this.lastOverworkAt >= OVERWORK_COOLDOWN_MS
    ) {
      this.inputTimestamps = []
      this.lastOverworkAt = now
      this.triggerOverwork()
    }
  }

  triggerOverwork(): void {
    this._isSleeping = false
    const msg = OVERWORK_MESSAGES[Math.floor(Math.random() * OVERWORK_MESSAGES.length)]
    this.showMessage(msg, 4000)
    this.adapter.onSpawnParticles?.(['💦', '🔥', '💢', '☕'], 5, 'scare')
    this.adapter.onAchievementEvents?.([{ type: 'overwork' }])
    this.tick(true)
  }

  onActivity(): void {
    if (this._isSleeping) {
      this.wakeUp()
      return
    }
    this.scheduleSleepTimer()
  }

  handleClick(): void {
    if (this._isDragging) {
      this._isDragging = false
    }
    if (this._isSleeping) {
      this.wakeUp()
      return
    }

    const msg = TAP_MESSAGES[Math.floor(Math.random() * TAP_MESSAGES.length)]
    this.showMessage(msg, 2000)
    const count = 2 + Math.floor(Math.random() * 2)
    this.adapter.onSpawnParticles?.(['❤️', '✨', '💕', '⭐', '💛', '💙'], count, 'heart')
    this.adapter.onAchievementEvents?.([{ type: 'tap' }])
    this.onActivity()
    this.addCombo()
  }

  // ── Combo / Rainbow ─────────────────────────────────

  private addCombo(): void {
    this._comboCount++
    this.tick()
    this.scheduler.after('combo', COMBO_WINDOW_MS, () => {
      this._comboCount = 0
      this.tick()
    })

    if (this._comboCount >= 5) {
      this._comboCount = 0
      this.triggerRainbow()
    }
  }

  private triggerRainbow(): void {
    if (this._isRainbow) return
    this._isRainbow = true

    this.scheduler.after('rainbow', RAINBOW_DURATION_MS, () => {
      this._isRainbow = false
      this.tick()
    })

    const msg = RAINBOW_MESSAGES[Math.floor(Math.random() * RAINBOW_MESSAGES.length)]
    this.showMessage(msg, 4000)
    this.adapter.onSpawnParticles?.(['🌈', '✨', '🎉', '⭐', '💫'], 6, 'rainbow')
    this.adapter.onAchievementEvents?.([{ type: 'rainbow' }])
    this.tick()
  }

  // ── Water Reminder ──────────────────────────────────

  private scheduleWaterReminder(): void {
    this.scheduler.after('water', WATER_REMINDER_INTERVAL_MS, () => {
      this._showWaterReminder = true
      this.adapter.onSpawnParticles?.(['💧', '💦', '💧'], 4, 'heart')
      this.tick()
    })
  }

  confirmWater(): void {
    this._showWaterReminder = false
    this.showMessage('棒棒！多喝水 💪', 2500)
    this.adapter.onSpawnParticles?.(['💧', '✨', '💪', '⭐'], 5, 'rainbow')
    this.adapter.onAchievementEvents?.([{ type: 'water' }])
    this.scheduleWaterReminder()
    this.tick()
  }

  // ── Poop Branching ──────────────────────────────────

  leaveSouvenir(visitor: PetEngine): void {
    if (this._poopEnabled) this.dropPoop('normal', visitor)
  }

  dropPoop(reason: 'normal' | 'scared' | 'sleep' = 'normal', fish: PetEngine = this): void {
    if (this.away) return
    const pos = poopDropPosition(fish.fishPos, fish.facingLeft ? -1 : 1)
    const viewport = this.getViewportSize()
    const newPoop: Poop = {
      id: `${Date.now()}-${this.poopSeq++}`,
      x: Math.min(Math.max(pos.x, 12), viewport.width - 12),
      y: Math.min(Math.max(pos.y, 12), viewport.height - 12)
    }
    this._poops = [...this._poops, newPoop]
    this.adapter.onDropPoop?.()
    this.adapter.onPoopsChange?.(this._poops)
    this.adapter.onPersistPoops?.(this._poops)

    const events: AchievementEvent[] = []
    if (reason === 'scared') {
      events.push({ type: 'scared-poop' })
    } else if (reason === 'sleep') {
      events.push({ type: 'sleep-poop' })
    }
    events.push({ type: 'poop-count', count: this._poops.length })
    this.adapter.onAchievementEvents?.(events)
  }

  scoopPoop(id: string): void {
    this._poops = this._poops.filter((p) => p.id !== id)
    this.adapter.onPoopsChange?.(this._poops)
    this.adapter.onPersistPoops?.(this._poops)
    this.adapter.onReportScoop?.()
    this.adapter.onAchievementEvents?.([{ type: 'scoop' }])
    const msg = SCOOP_MESSAGES[Math.floor(Math.random() * SCOOP_MESSAGES.length)]
    this.showMessage(msg, 2000)
    this.adapter.onSpawnParticles?.(['✨', '🧹', '💛', '⭐'], 4, 'rainbow')
  }

  setPoops(poops: Poop[]): void {
    this._poops = [...poops]
    this.adapter.onPoopsChange?.(this._poops)
    if (this._poops.length >= 5) {
      this.adapter.onAchievementEvents?.([{ type: 'poop-count', count: this._poops.length }])
    }
  }

  private schedulePoop(): void {
    this.scheduler.after('poop', nextPoopDelayMs(), () => {
      this.triggerPoop()
    })
  }

  triggerPoop(): void {
    const action = this.currentSnapshot.currentAction
    if (action === 'sleeping' || action === 'scared') {
      // 梦游拉屎或受惊到点：不唤醒、无使劲动画，直接掉落
      this.dropPoop(action === 'sleeping' ? 'sleep' : 'scared')
    } else if (action === 'dragging') {
      this.dropPoop('normal')
    } else {
      // 漫游或进食中：进入使劲序列（由行为树转移钩子挂载 poop-drop）
      this._isPooping = true
      this.tick()
    }

    if (this._poopEnabled) {
      this.schedulePoop()
    }
  }

  setPoopEnabled(enabled: boolean): void {
    this._poopEnabled = enabled
    if (enabled) {
      this.schedulePoop()
    } else {
      this.scheduler.cancel('poop')
      if (this._isPooping) {
        this._isPooping = false
        this.tick()
      }
    }
  }

  // ── Lifecycle ───────────────────────────────────────

  destroy(): void {
    this.scheduler.cancelAll()
    this.subscribers.clear()
  }
}

export function createPetEngine(options?: PetEngineOptions): PetEngine {
  return new PetEngine(options)
}
