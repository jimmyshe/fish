<template>
  <section class="circle">
    <div v-if="!auth?.signedIn">
      <p>登录后，把好友码分享给朋友，邀请他们加入鱼友圈。</p>
      <button class="btn-save btn-block" :disabled="!auth || loggingIn" @click="login">
        {{ loggingIn ? '等待浏览器登录…' : '登录 PocketID' }}
      </button>
    </div>
    <template v-else>
      <div class="card">
        <div class="line">
          <span>我的好友码</span>
          <button class="link" :disabled="!data" @click="copyCode">复制好友码</button>
        </div>
        <strong>{{ data?.code ?? '…' }}</strong>
        <div class="account">{{ auth.username }}</div>
      </div>
      <div v-if="data?.preferences" class="prefs">
        <label v-for="pref in options" :key="pref.key">
          <input type="checkbox" :checked="data.preferences[pref.key]" :disabled="busy"
            @change="toggle(pref.key, $event)" /> {{ pref.label }}
        </label>
      </div>
      <small v-if="data && !data.preferences?.sharing">开启分享后，好友可见在线状态、外观和等级，才能接收投喂和串门。</small>
      <div class="card visit" v-if="data?.visit">
        <b>{{ data.visit.username }}</b>
        {{ data.visit.active ? (data.visit.away ? '正在接待你的鱼' : '的小鱼正在做客') :
          (data.visit.away ? '正在等待对方接受' : '的小鱼想来做客') }}
        <div class="line">
          <button v-if="!data.visit.active && !data.visit.away" class="btn-save" :disabled="busy"
            @click="sync({ action: 'welcome', id: data.visit.id })">接受串门</button>
          <button class="link" :disabled="busy" @click="sync({ action: 'end', id: data.visit.id })">
            {{ data.visit.active ? (data.visit.away ? '召回' : '送客') : (data.visit.away ? '撤回' : '拒绝') }}
          </button>
        </div>
      </div>
      <form class="line" @submit.prevent="invite">
        <input v-model="code" aria-label="好友码" placeholder="输入对方的 12 位好友码" autocomplete="off" />
        <button class="btn-save" :disabled="busy || !data || !code.trim()">发送申请</button>
      </form>
      <div class="line">
        <b>我的鱼友 · {{ count }}</b>
        <button class="link" :disabled="busy" @click="sync()">{{ busy ? '同步中…' : '刷新' }}</button>
      </div>
    </template>
    <p v-if="message" role="status">{{ message }}</p>
    <template v-if="data">
      <p v-if="!data.contacts.length">还没有鱼友。双方打开鱼友圈后，输入对方的好友码即可发送申请。</p>
      <div v-for="person in contacts" :key="person.id" class="form-row">
        <div class="name">
          {{ person.username }}
          <small v-if="person.status === 'friend'">{{ describe(person.pet) }}</small>
          <small v-if="person.status === 'incoming'">想加你为好友</small>
        </div>
        <template v-if="person.status === 'incoming'">
          <button class="btn-save" :disabled="busy" @click="sync({ action: 'accept', id: person.id })">接受</button>
          <button class="link" :disabled="busy" @click="sync({ action: 'reject', id: person.id })">拒绝</button>
        </template>
        <span v-else-if="person.status === 'outgoing'" class="muted">等待对方接受</span>
        <template v-else-if="removing === person.id">
          <button class="danger" :disabled="busy" @click="sync({ action: 'remove', id: person.id })">确认解除</button>
          <button class="link" @click="removing = ''">取消</button>
        </template>
        <template v-else>
          <button v-if="person.pet" class="link" :disabled="busy" @click="sync({ action: 'feed', id: person.id })">投喂</button>
          <button v-if="person.pet && data.preferences.sharing && !data.visit" class="link" :disabled="busy"
            @click="sync({ action: 'visit', id: person.id })">串门</button>
          <button class="link" :disabled="busy" @click="removing = person.id">解除好友</button>
        </template>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { AuthState, FriendCommand, FriendSnapshot, SharedPet, SocialPreferences } from '../../../shared/api'
import { resolvePalette, resolveSpecies } from '../lib/species'
import { usePetScheduler } from '../composables/usePetScheduler'

const scheduler = usePetScheduler()
const options = [
  { key: 'sharing', label: '分享在线和宠物状态' },
  { key: 'quiet', label: '免打扰' },
  { key: 'feeding', label: '接收虾仁' },
  { key: 'visits', label: '接收串门邀请' }
] as const

function toggle(action: keyof SocialPreferences, event: Event) {
  const input = event.target as HTMLInputElement
  const enabled = input.checked
  input.checked = !enabled
  void sync({ action, enabled })
}

function describe(pet?: SharedPet | null) {
  if (!pet) return '离线或未分享'
  const species = resolveSpecies(pet.species)
  const color = species.palettes.length ? resolvePalette(species, pet.palette).name : '原色'
  return [species.name, color, 'Lv.' + pet.level, pet.sleeping ? '睡觉中' : '漫游中'].join(' · ')
}
const auth = ref<AuthState>()
const data = ref<FriendSnapshot>()
const code = ref('')
const message = ref('')
const removing = ref('')
const loggingIn = ref(false)
const busy = ref(false)
const order = { incoming: 0, friend: 1, outgoing: 2 }
const contacts = computed(() => [...(data.value?.contacts ?? [])].sort((a, b) => order[a.status] - order[b.status]))
const count = computed(() => contacts.value.filter(p => p.status === 'friend').length)
const errors = {
  offline: '未送达，请检查在线状态、分享和免打扰设置。',
  limit: '同一鱼友每 30 秒可投喂一次，24 小时内共 20 次。',
  busy: '已有串门或邀请，请稍后再试。',
  self: '不能添加自己。',
  unknown: '找不到这个好友码，请核对后重试。',
  duplicate: '已有好友关系或待处理的申请，请查看列表。',
  unavailable: '申请或好友关系已变更，列表已更新。'
}
const success = {
  invite: '申请已发送。', accept: '你们已成为鱼友。', reject: '已拒绝申请。', remove: '已解除好友关系。',
  feed: '虾仁已发出，30 秒内有效。', visit: '已邀请，等待对方接受。', welcome: '欢迎做客！', end: '串门已结束。',
  sharing: '分享设置已更新。', quiet: '免打扰已更新。', feeding: '投喂设置已更新。', visits: '串门设置已更新。'
}

async function sync(command?: FriendCommand) {
  const session = auth.value
  if (!session?.signedIn || busy.value) return
  busy.value = true
  try {
    const result = await window.api.friends(command)
    if (session !== auth.value) return
    if (!result) {
      message.value = '无法同步鱼友圈，请稍后刷新确认。'
      return
    }
    data.value = result
    message.value = result.error ? errors[result.error] : command ? success[command.action] : ''
    if (command?.action === 'invite' && !result.error) code.value = ''
    if (command) removing.value = ''
  } catch {
    if (session === auth.value) message.value = '连接失败，请刷新重试。'
  } finally {
    if (session === auth.value) busy.value = false
  }
}

function invite() {
  const value = code.value.replace(/[\s-]/g, '').toUpperCase()
  if (!/^[0-9A-F]{12}$/.test(value)) {
    message.value = '好友码为 12 位数字或字母 A–F。'
    return
  }
  void sync({ action: 'invite', code: value })
}

async function copyCode() {
  if (!data.value) return
  try {
    await navigator.clipboard.writeText(data.value.code)
    message.value = '已复制好友码。'
  } catch {
    message.value = '请选中好友码手动复制。'
  }
}

async function login() {
  loggingIn.value = true
  try {
    await window.api.login()
  } catch {
    message.value = '登录失败或已取消，请重试。'
  } finally {
    loggingIn.value = false
  }
}

function changeSession(state: AuthState) {
  scheduler.cancel('friends')
  auth.value = state
  data.value = undefined
  code.value = message.value = removing.value = ''
  busy.value = false
  if (state.signedIn) {
    void sync()
    scheduler.every('friends', 6000, () => { void sync() })
  }
}

let unsubscribe: (() => void) | undefined
onMounted(async () => {
  unsubscribe = window.api.onAuthStateChanged(changeSession)
  const initial = await window.api.getAuthState()
  if (unsubscribe && !auth.value) changeSession(initial)
})
onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = undefined
})
</script>

<style scoped>
.circle { font-size: 13px; }
.prefs { display: grid; grid-template-columns: 1.3fr 1fr; gap: 8px; margin: 12px 0; }
.prefs input { vertical-align: middle; }
.visit { margin-top: 12px; overflow-wrap: anywhere; }
.card { background: #ebf6ff; border-radius: 14px; padding: 14px 16px; color: #165384; }
.line { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
strong { display: block; font: bold 22px monospace; letter-spacing: 2px; margin: 6px 0; user-select: text; }
form { margin: 14px 0 20px; }
input { flex: 1; min-width: 0; padding: 8px; border: 1px solid #cedce7; border-radius: 8px; font: inherit; }
button { flex-shrink: 0; cursor: pointer; font: inherit; }
button:disabled { cursor: default; opacity: .6; }
.btn-save { background: #1476be; }
.link, .danger { border: none; background: transparent; color: #126eb0; padding: 4px 0; }
.danger { color: #b43232; }
.name { flex: 1; }
.name, .account { overflow-wrap: anywhere; }
small { display: block; margin-top: 3px; }
p, small, .muted { color: #607589; line-height: 1.6; }
[role=status] { color: #126199; }
</style>
