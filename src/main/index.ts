import { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, safeStorage, screen, shell, Tray, nativeImage } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { createMenuModule } from './menu'
import { createConfigStore, type ConfigStore } from './config'
import { poopStore } from './poopStore'
import { achievementStore } from './achievementStore'
import { createPetGrowth } from './petGrowth'
import { createAuthModule, type AuthModule } from './auth'
import { createApiClient, type ApiClient } from './apiClient'
import { startGlobalMouseTracking, stopGlobalMouseTracking } from './globalMouse'
import { startAlwaysOnTopWatchdog } from './alwaysOnTop'
import { normalizeFeedShortcut } from './feedShortcut'
import type { Config, Poop } from '../shared/config'
import type { AchievementEvent } from '../shared/achievements'
import type { FeedShortcutResult, MainPanelTab } from '../shared/api'
import trayIconUrl from './tray-icon.png?inline'
import appIconUrl from './app-icon.png?inline'

let configStore: ConfigStore
let auth: AuthModule
let apiClient: ApiClient
let mainWindow: BrowserWindow | null = null
let mainPanelWindow: BrowserWindow | null = null
let tray: Tray | null = null
let appIcon: nativeImage.NativeImage | null = null
let activeFeedShortcut: string | null = null

function getAppIcon(): nativeImage.NativeImage {
  if (!appIcon) {
    appIcon = nativeImage.createFromDataURL(appIconUrl)
  }
  return appIcon
}

/** 按配置开关即时 start/stop 全局鼠标钩子 */
function applyGlobalMouseTracking(enabled: boolean): void {
  if (enabled && mainWindow) {
    startGlobalMouseTracking(mainWindow, () => activeFeedShortcut)
  } else {
    stopGlobalMouseTracking()
  }
}

function placeFishFoodAtCursor(): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return

  const cursor = screen.getCursorScreenPoint()
  const primary = screen.getPrimaryDisplay().bounds
  if (cursor.x < primary.x || cursor.x >= primary.x + primary.width ||
    cursor.y < primary.y || cursor.y >= primary.y + primary.height) return

  const bounds = win.getContentBounds()
  const x = cursor.x - bounds.x
  const y = cursor.y - bounds.y
  if (x < 0 || x >= bounds.width || y < 0 || y >= bounds.height) return

  win.webContents.send('place-fish-food', { x, y })
}

function registerFeedShortcut(shortcut: string): boolean {
  if (shortcut === activeFeedShortcut) return true
  try {
    if (!globalShortcut.register(shortcut, placeFishFoodAtCursor)) return false
  } catch {
    return false
  }

  if (activeFeedShortcut) globalShortcut.unregister(activeFeedShortcut)
  activeFeedShortcut = shortcut
  return true
}

/** 开机自启动：开发模式下路径不对，仅生产包生效 */
function applyAutoLaunch(enabled: boolean): void {
  if (is.dev) return
  app.setLoginItemSettings({
    openAtLogin: enabled,
    name: '摸鱼宠物'
  })
}

/** 游乐场窗口置顶：看门狗周期性重新声明，用户关闭时自动跳过（见 alwaysOnTop.ts） */
function applyAlwaysOnTop(enabled: boolean): void {
  if (!mainWindow) return
  mainWindow.setAlwaysOnTop(enabled)
  if (enabled && process.platform !== 'darwin') {
    mainWindow.setAlwaysOnTop(true, 'screen-saver')
  }
}

/** 主面板：设置 + 排行榜的唯一 UI 入口；单例，关闭即销毁，再开重建。
 *  已存在时聚焦并推送 panel-switch-tab 切 tab，否则带 ?tab= 查询参数新建。 */
function openMainPanel(tab: MainPanelTab): void {
  if (mainPanelWindow) {
    mainPanelWindow.focus()
    mainPanelWindow.webContents.send('panel-switch-tab', tab)
    return
  }
  mainPanelWindow = new BrowserWindow({
    width: 440,
    height: 620,
    icon: getAppIcon(),
    autoHideMenuBar: true,
    resizable: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  mainPanelWindow.on('closed', () => { mainPanelWindow = null })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainPanelWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/panel.html?tab=${tab}`)
  } else {
    mainPanelWindow.loadFile(join(__dirname, '../renderer/panel.html'), { query: { tab } })
  }
}

// 托盘菜单由菜单模块统一管理
const menu = createMenuModule({
  getTray: () => tray,
  openMainPanel
})

function createWindow(): void {
  // 游乐场窗口：覆盖整个主屏（含任务栏区域），固定于 (0,0)，只支持主屏
  const { width, height } = screen.getPrimaryDisplay().bounds

  mainWindow = new BrowserWindow({
    width,
    height,
    x: 0,
    y: 0,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    focusable: false,
    icon: getAppIcon(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  if (process.platform !== 'darwin') {
    mainWindow.setAlwaysOnTop(true, 'screen-saver')
  }

  // 默认全屏穿透（forward 让 renderer 仍收得到 mousemove）；
  // renderer 通过动态命中检测经 set-click-through 临时关闭穿透
  mainWindow.setIgnoreMouseEvents(true, { forward: true })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function createTray(): void {
  // 托盘图标：生成的 32×32 小鱼（scripts/generate-tray-icon.mjs）
  const icon = nativeImage.createFromDataURL(trayIconUrl)
  tray = new Tray(icon)
  tray.setToolTip('摸鱼宠物 🐟')
  menu.updateTrayMenu()
}

// IPC handlers
ipcMain.on('set-click-through', (_event, ignore: boolean) => {
  if (!mainWindow) return
  mainWindow.setIgnoreMouseEvents(ignore, ignore ? { forward: true } : undefined)
})

// 配置：读走 get-config；所有写经 configStore.set 合并，同步回执走 config-changed 广播
ipcMain.handle('get-config', () => configStore.get())

ipcMain.handle('get-feed-shortcut-registered', () => activeFeedShortcut !== null)
ipcMain.handle('set-feed-shortcut', (_event, input: unknown): FeedShortcutResult => {
  const shortcut = normalizeFeedShortcut(input)
  if (!shortcut) return 'invalid'
  // 新快捷键注册成功后才替换旧绑定及落盘配置。
  if (!registerFeedShortcut(shortcut)) return 'unavailable'
  if (configStore.get().feedShortcut !== shortcut) configStore.set({ feedShortcut: shortcut })
  return 'ok'
})

ipcMain.handle('get-fish-position', () => {
  const { windowX, windowY } = configStore.get()
  return { x: windowX, y: windowY }
})

ipcMain.on('set-fish-position', (_event, x: number, y: number) => {
  configStore.set({ windowX: Math.round(x), windowY: Math.round(y) })
})

ipcMain.on('set-global-mouse-tracking', (_event, enabled: boolean) => {
  configStore.set({ globalMouseTracking: enabled })
  applyGlobalMouseTracking(enabled)
})

// 物种与调色：主进程不透明持久化（注册表归 renderer 属主，ADR 0008）
ipcMain.handle('set-species-id', (_event, speciesId: string, paletteId?: string) => {
  const patch = paletteId !== undefined ? { speciesId, paletteId, skinId: paletteId } : { speciesId }
  const updated = configStore.set(patch)
  achievementStore.record({
    type: 'skin',
    speciesId: updated?.speciesId ?? speciesId,
    paletteId: updated?.paletteId ?? paletteId ?? updated?.skinId ?? 'default'
  })
})

ipcMain.handle('set-palette-id', (_event, paletteId: string) => {
  const updated = configStore.set({ paletteId, skinId: paletteId })
  achievementStore.record({
    type: 'skin',
    speciesId: updated?.speciesId ?? 'classic-fish',
    paletteId: updated?.paletteId ?? paletteId
  })
})

ipcMain.handle('set-skin-id', (_event, skinId: string) => {
  const updated = configStore.set({ skinId, paletteId: skinId })
  achievementStore.record({
    type: 'skin',
    speciesId: updated?.speciesId ?? 'classic-fish',
    paletteId: updated?.paletteId ?? skinId
  })
})

ipcMain.on('set-poop-enabled', (_event, enabled: boolean) => {
  configStore.set({ poopEnabled: enabled })
})

ipcMain.on('set-auto-launch', (_event, enabled: boolean) => {
  configStore.set({ autoLaunch: enabled })
  applyAutoLaunch(enabled)
})

ipcMain.handle('get-always-on-top', () => {
  return mainWindow?.isAlwaysOnTop() ?? true
})

ipcMain.on('set-always-on-top', (_event, enabled: boolean) => {
  applyAlwaysOnTop(enabled)
})

ipcMain.handle('get-poops', () => {
  return poopStore.get()
})

ipcMain.on('set-poops', (_event, poops: Poop[]) => {
  poopStore.set(poops)
})

ipcMain.handle('set-work-start-time', (_event, time: string) => {
  configStore.set({ workStartTime: time })
})

ipcMain.handle('set-work-end-time', (_event, time: string) => {
  configStore.set({ workEndTime: time })
})

ipcMain.handle('set-work-end-reminder-enabled', (_event, enabled: boolean) => {
  configStore.set({ workEndReminderEnabled: enabled })
})

ipcMain.handle('set-salary-ticker-enabled', (_event, enabled: boolean) => {
  configStore.set({ salaryTickerEnabled: enabled })
})

ipcMain.handle('set-daily-wage', (_event, wage: number) => {
  const safeWage = typeof wage === 'number' && Number.isFinite(wage) && wage >= 0 ? wage : 0
  configStore.set({ dailyWage: safeWage })
})

ipcMain.on('quit', () => app.quit())

// 登录链路：auth 模块为登录态唯一属主；失败经 Promise reject 传回 renderer
ipcMain.handle('auth-login', () => auth.login())
ipcMain.handle('auth-logout', () => auth.logout())
ipcMain.handle('get-auth-state', () => auth.getState())

// 铲屎事件上报失败即丢弃（ADR 0003）
ipcMain.on('report-scoop', () => { void apiClient.reportScoop() })
ipcMain.handle('get-leaderboard', () => apiClient.getLeaderboard())
ipcMain.handle('friends', async (_event, command) => {
  const result = await apiClient.friends(command)
  if (command && result && !result.error && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('social-changed')
  }
  return result
})
ipcMain.handle('sync-social', (_event, body) => apiClient.syncSocial(body))
ipcMain.handle('set-show-on-leaderboard', (_event, show: boolean) => apiClient.setShowOnLeaderboard(show))

// 本地成就系统：读与事件求值（ADR 0009）
ipcMain.handle('get-achievements', () => achievementStore.get())
ipcMain.handle('record-achievement-events', (_event, events: AchievementEvent | AchievementEvent[]) => {
  return achievementStore.record(events).newlyUnlocked
})

app.whenReady().then(async () => {
  // 排泄物存储：初始化并触发向下兼容迁移（userData 路径此时已可用）
  poopStore.load()

  // 本地成就存储：初始化并注入全窗口广播回调（ADR 0009）
  achievementStore.load()
  achievementStore.setCallbacks({
    onChanged: (state) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('achievements-changed', state)
      }
    },
    onUnlocked: (unlocked) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('achievement-unlocked', unlocked)
      }
    }
  })

  // 配置模块在 app 就绪后创建（userData 路径此时才可用）；
  // onChanged：配置同步的唯一缝隙，set 即广播完整 Config 给所有窗口
  configStore = createConfigStore({
    configPath: join(app.getPath('userData'), 'config.json'),
    onChanged: (config: Config) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('config-changed', config)
      }
    }
  })
  const initialConfig = configStore.get()
  achievementStore.record({
    type: 'skin',
    speciesId: initialConfig.speciesId ?? 'classic-fish',
    paletteId: initialConfig.paletteId ?? initialConfig.skinId ?? 'default'
  })

  // auth 模块：token 经 safeStorage 加密存 userData/auth.json（独立于明文 config.json）
  auth = createAuthModule({
    authPath: join(app.getPath('userData'), 'auth.json'),
    safeStorage,
    opener: (url) => { void shell.openExternal(url) }
  })
  // 联网 API 与等级报到使用同一个 token 来源。
  apiClient = createApiClient({ getAccessToken: () => auth.getAccessToken() })
  const petGrowth = createPetGrowth({
    heartbeat: apiClient.sendGrowthHeartbeat,
    onChanged: (growth) => {
      mainPanelWindow?.webContents.send('pet-growth-changed', growth)
    },
    onLevelUp: (level) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('pet-level-up', level)
      }
    }
  })
  ipcMain.handle('get-pet-growth', () => petGrowth.get())
  powerMonitor.on('suspend', petGrowth.suspend)
  powerMonitor.on('resume', petGrowth.resume)

  const unsubscribeAuth = auth.onStateChanged((authState) => {
    petGrowth.setSignedIn(authState.signedIn)
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('auth-state-changed', authState)
    }
  })
  app.on('will-quit', () => {
    unsubscribeAuth()
    powerMonitor.removeListener('suspend', petGrowth.suspend)
    powerMonitor.removeListener('resume', petGrowth.resume)
    petGrowth.dispose()
    ipcMain.removeHandler('get-pet-growth')
    if (activeFeedShortcut) {
      globalShortcut.unregister(activeFeedShortcut)
      activeFeedShortcut = null
    }
    configStore.flush()
    poopStore.flush()
    achievementStore.flush()
  })

  // 同步开机自启动状态（防止手动改过注册表后不一致）
  applyAutoLaunch(configStore.get().autoLaunch)

  createWindow()
  createTray()
  const feedShortcut = normalizeFeedShortcut(initialConfig.feedShortcut)
  if (feedShortcut) registerFeedShortcut(feedShortcut)

  // 启动恢复持久化登录态：有 session 则 refresh 续期，失败静默退回未登录
  await auth.load()

  // 置顶看门狗：周期性把窗口抬回置顶层级顶部（Windows 置顶层级会被其他置顶窗口抢占）
  startAlwaysOnTopWatchdog(() => mainWindow)

  // 按配置启动全局鼠标追踪（默认开启；Wayland 下静默降级）
  applyGlobalMouseTracking(configStore.get().globalMouseTracking)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
