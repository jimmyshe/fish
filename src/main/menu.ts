import { app, Menu } from 'electron'
import type { Tray } from 'electron'
import type { MainPanelTab } from '../shared/api'

export interface MenuDeps {
  getTray: () => Tray | null
  /** 打开或聚焦主面板并切到对应页面 */
  openMainPanel: (tab: MainPanelTab) => void
}

/**
 * 菜单模块：托盘菜单的唯一属主。
 * 不承担任何设置与窗口管理功能（ADR 0005 / ADR 0009）。
 */
export function createMenuModule(deps: MenuDeps) {
  function updateTrayMenu(): void {
    const tray = deps.getTray()
    if (!tray) return
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '⚙️ 设置', click: () => deps.openMainPanel('settings') },
      { label: '🏆 排行榜', click: () => deps.openMainPanel('leaderboard') },
      { label: '🐟 鱼友圈', click: () => deps.openMainPanel('friends') },
      { label: '🏅 成就', click: () => deps.openMainPanel('achievements') },
      { type: 'separator' },
      { label: '❌ 退出', click: () => app.quit() }
    ]))
  }

  return { updateTrayMenu }
}
