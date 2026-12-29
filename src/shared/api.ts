import type { Config, Poop } from './config'
import type { AchievementDef, AchievementEvent, AchievementState } from './achievements'
import type { PetGrowthState } from './petGrowth'

/** 屏幕坐标点（游乐场窗口覆盖整个主屏且位于 (0,0)，client 坐标即屏幕坐标） */
export interface ScreenPoint {
  x: number
  y: number
}

export type FeedShortcutResult = 'ok' | 'invalid' | 'unavailable'

/** 主面板 tab：托盘菜单深链与 panel-switch-tab 推送共用的载荷类型 */
export type MainPanelTab = 'settings' | 'leaderboard' | 'friends' | 'achievements'

export type FriendCommand =
  | { action: 'invite'; code: string }
  | { action: 'accept' | 'reject' | 'remove' | 'feed' | 'visit' | 'welcome' | 'end'; id: string }
  | { action: keyof SocialPreferences; enabled: boolean }

export interface SocialPreferences {
  sharing: boolean
  quiet: boolean
  feeding: boolean
  visits: boolean
}

export interface SharedPet {
  species: string
  palette: string
  level: number
  sleeping: boolean
}

export interface Visit {
  id: string
  username: string
  away: boolean
  active: boolean
  remaining: number
  pet: SharedPet
}

export interface SocialSync {
  sharing: boolean
  visit: Visit | null
  snack: { id: string; username: string; remaining: number } | null
}

export interface FriendSnapshot {
  preferences: SocialPreferences
  visit: Visit | null
  code: string
  contacts: Array<{
    id: string
    username: string
    pet?: SharedPet | null
    status: 'incoming' | 'outgoing' | 'friend'
  }>
  error: 'unknown' | 'self' | 'duplicate' | 'unavailable' | 'offline' | 'limit' | 'busy' | null
}

/** 登录状态：主进程 auth 模块为唯一属主，renderer 经 IPC 拉取/订阅 */
export interface AuthState {
  signedIn: boolean
  username?: string
}

/** GET /me 响应：我的铲屎计数、总榜名次（null = 未上榜）与上榜开关 */
export interface MeResponse {
  count: number
  rank: number | null
  showOnLeaderboard: boolean
}

/** 排行榜条目（总榜 Top 100） */
export interface LeaderboardEntry {
  rank: number
  username: string
  count: number
}

/** GET /leaderboard 响应：榜单 + 本人名次（opt-out 时本人不在 entries 里） */
export interface LeaderboardResponse {
  entries: LeaderboardEntry[]
  me: MeResponse
}

/** window.api 契约：唯一类型来源，preload 实现、renderer 消费 */
export interface Api {
  onSocialChanged: (callback: () => void) => () => void
  syncSocial: (body: { device: string } & Partial<Omit<SharedPet, 'level'>>) => Promise<SocialSync | null>
  /** 不传指令时只读取，操作后返回最新列表。 */
  friends: (command?: FriendCommand) => Promise<FriendSnapshot | null>
  /** 读取完整配置（挂载时先拉一次，之后订阅 onConfigChanged） */
  getConfig: () => Promise<Config>
  /** 订阅配置变化：configStore.set 后广播完整 Config 给所有窗口，返回取消订阅函数 */
  onConfigChanged: (callback: (config: Config) => void) => () => void
  /** 设置上班时间（即时生效；同步回执走 config-changed 广播） */
  setWorkStartTime: (time: string) => Promise<void>
  /** 设置下班时间（即时生效；同步回执走 config-changed 广播） */
  setWorkEndTime: (time: string) => Promise<void>
  /** 开关下班提示（即时生效；同步回执走 config-changed 广播） */
  setWorkEndReminderEnabled: (enabled: boolean) => Promise<void>
  /** 开关窝囊费实时跳表（即时生效；同步回执走 config-changed 广播） */
  setSalaryTickerEnabled: (enabled: boolean) => Promise<void>
  /** 设置日薪（元）（即时生效；同步回执走 config-changed 广播） */
  setDailyWage: (wage: number) => Promise<void>
  /** 读取鱼元素在屏幕内的持久化位置（负值表示未设置） */
  getFishPosition: () => Promise<ScreenPoint>
  /** 持久化鱼元素位置（拖拽 / 漂移结束时调用） */
  setFishPosition: (x: number, y: number) => void
  /** 动态切换点击穿透：true = 全屏穿透（转发 mousemove），false = 恢复交互 */
  setClickThrough: (ignore: boolean) => void
  /** 开关全局鼠标追踪（主进程即时 start/stop 钩子） */
  setGlobalMouseTracking: (enabled: boolean) => void
  getFeedShortcutRegistered: () => Promise<boolean>
  setFeedShortcut: (shortcut: string) => Promise<FeedShortcutResult>
  /** 在游乐场内投放鱼粮，坐标相对于游乐场窗口 */
  onPlaceFishFood: (callback: (pos: ScreenPoint) => void) => () => void
  /** 设置物种 id（可选同时原子更新调色方案 id；同步回执走 config-changed 广播，ADR 0008） */
  setSpeciesId: (speciesId: string, paletteId?: string) => Promise<void>
  /** 设置调色方案 id（即时生效；同步回执走 config-changed 广播，ADR 0008） */
  setPaletteId: (paletteId: string) => Promise<void>
  /** 设置皮肤 id（兼容老版本方法，等价于 setPaletteId） */
  setSkinId: (id: string) => Promise<void>
  /** 开关拉屎（即时生效；同步回执走 config-changed 广播） */
  setPoopEnabled: (enabled: boolean) => void
  /** 开关开机自启动（主进程即时 setLoginItemSettings，仅生产包生效） */
  setAutoLaunch: (enabled: boolean) => void
  /** 读取游乐场窗口置顶状态（不持久化，默认开启） */
  getAlwaysOnTop: () => Promise<boolean>
  /** 开关游乐场窗口置顶；用户关闭时置顶看门狗自动跳过 */
  setAlwaysOnTop: (enabled: boolean) => void
  /** 读取已拉出的屎列表（重启恢复用） */
  getPoops: () => Promise<Poop[]>
  /** 持久化屎列表（每次增删即调用） */
  setPoops: (poops: Poop[]) => void
  quit: () => void
  /** 主面板已打开时切换 tab（托盘菜单再次点击入口项），返回取消订阅函数 */
  onSwitchPanelTab: (callback: (tab: MainPanelTab) => void) => () => void
  /** 发起 PocketID 登录（系统浏览器 + loopback 回调），失败 reject */
  login: () => Promise<void>
  /** 退出登录：纯本地清除，不调 PocketID end-session */
  logout: () => Promise<void>
  /** 读取当前登录状态 */
  getAuthState: () => Promise<AuthState>
  /** 订阅登录状态变化（主→渲染推送），返回取消订阅函数 */
  onAuthStateChanged: (callback: (state: AuthState) => void) => () => void
  /** 上报一次铲屎事件（fire-and-forget；是否登录、失败丢弃由主进程判断） */
  reportScoop: () => void
  /** 读取排行榜（总榜 Top 100 + 本人名次）；未登录或失败返回 null */
  getLeaderboard: () => Promise<LeaderboardResponse | null>
  /** 设置上榜开关（opt-out 存服务器）；失败静默，调用方重新 getLeaderboard 取权威值 */
  setShowOnLeaderboard: (show: boolean) => Promise<void>
  /** 读取本地成就状态（统计进度与已解锁记录） */
  getAchievements: () => Promise<AchievementState>
  /** 上报成就事件流，返回本次新解锁的成就列表 */
  recordAchievementEvents: (events: AchievementEvent | AchievementEvent[]) => Promise<AchievementDef[]>
  /** 订阅本地成就状态变化（主→渲染广播），返回取消订阅函数 */
  onAchievementsChanged: (callback: (state: AchievementState) => void) => () => void
  /** 订阅新成就解锁通知（用于游乐场小鱼气泡与粒子庆祝），返回取消订阅函数 */
  onAchievementUnlocked: (callback: (unlocked: AchievementDef[]) => void) => () => void
  getPetGrowth: () => Promise<PetGrowthState>
  onPetGrowthChanged: (callback: (growth: PetGrowthState) => void) => () => void
  onPetLevelUp: (callback: (level: number) => void) => () => void
  /** 订阅全局鼠标移动（主进程 30Hz 节流推送），返回取消订阅函数 */
  onGlobalMouseMove: (callback: (pos: ScreenPoint) => void) => () => void
  /** 订阅全局鼠标点击（不节流），返回取消订阅函数 */
  onGlobalMouseClick: (callback: (pos: ScreenPoint) => void) => () => void
  /** 订阅全局键盘敲击脉冲（不含任何键码信息），返回取消订阅函数 */
  onGlobalKeyDown: (callback: () => void) => () => void
}
