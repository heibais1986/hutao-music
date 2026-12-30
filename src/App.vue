<template>
  <!-- 应用外壳：桌面为「侧边栏 + 内容区」，平板/手机由 CSS 自动收为单列 -->
  <div class="app-shell">
    <NavBar />
    <div class="app-content">
      <main class="page-container">
        <router-view v-slot="{ Component }">
          <transition name="fade" mode="out-in">
            <component :is="Component" />
          </transition>
        </router-view>
      </main>
      <footer class="site-footer">
        <div class="footer-inner">
          <span class="footer-brand">胡桃音悦</span>
          <span class="footer-sep">&middot;</span>
          <span>本平台为技术学习与个人使用；登录用户主动收藏的歌曲会在服务器留存一份副本供本人跨设备播放与下载，版权归各平台所有，仅限个人非商业试听使用。</span>
          <a href="javascript:;" class="footer-link" @click="showDisclaimer = true">查看免责声明</a>
          <span class="footer-sep">&middot;</span>
          <a class="footer-link" href="mailto:hutaolv@qq.com">反馈邮箱: hutaolv@qq.com</a>
        </div>
      </footer>
    </div>
  </div>
  <transition name="playerbar">
    <PlayerBar />
  </transition>
  <!-- 仿网易云手机端底部导航（组件内部自带 ≤767px 显示控制） -->
  <MobileTabBar />

  <transition name="fade">
    <div v-if="showUpdate" class="dialog-mask" @click.self="showUpdate = false">
      <div class="dialog dialog-update">
        <div class="dialog-head">
          <span class="dialog-title">发现新版本 v{{ updateInfo.version }}</span>
          <button class="dialog-close" @click="showUpdate = false">&#x2715;</button>
        </div>
        <div class="dialog-body">
          <p v-if="updateInfo.notes" class="update-notes">{{ updateInfo.notes }}</p>
          <p>点击「下载更新」将通过系统浏览器下载最新安装包。下载完成后请前往通知栏点击安装（首次安装需在系统设置中允许"安装未知应用"）。</p>
        </div>
        <div class="dialog-foot">
          <button class="dialog-btn ghost" @click="showUpdate = false">稍后再说</button>
          <button class="dialog-btn primary" @click="downloadUpdate">下载更新</button>
        </div>
      </div>
    </div>
  </transition>

  <transition name="fade">
    <div v-if="showDisclaimer" class="dialog-mask" @click.self="showDisclaimer = false">
      <div class="dialog">
        <div class="dialog-head">
          <span class="dialog-title">免责声明</span>
          <button class="dialog-close" @click="showDisclaimer = false">&#x2715;</button>
        </div>
        <div class="dialog-body">
          <p class="dl-update">最后更新：2026-12-01</p>

          <h4>一、服务性质与定位声明</h4>
          <p>1. 本平台是一个前后端分离的音乐资源聚合与检索工具，旨在为用户提供便捷的跨平台音乐搜索与试听体验。基础功能无需注册即可使用；注册登录仅用于把收藏同步到服务器，以便在更换设备后继续使用。</p>
          <p>2. 本平台展示的音乐数据（歌曲名称、歌手信息、专辑封面、歌词、音频流等）均通过后端调用第三方音乐平台的公开接口获取。除下文第四条所述「用户主动收藏时由服务器代为固化、仅供本人使用的音频副本」外，本平台自身不存储、不上传、不修改任何第三方音乐资源。</p>

          <h4>二、版权与知识产权声明</h4>
          <p>1. 本平台所展示音乐资源的完整知识产权均归原音乐平台或相关版权方所有。本平台仅提供数据检索与链接聚合服务，不构成对任何音乐作品的商业性发行或授权。</p>
          <p>2. 用户通过本平台获取的音乐资源，仅限用于个人学习、研究、欣赏等非商业目的。如需商业使用，请自行联系相关版权方获取合法授权。</p>
          <p>3. 若第三方平台因版权协议调整，导致本平台无法继续展示或播放某部分音乐资源，属于正常业务变动，本平台不承担由此产生的侵权责任。</p>

          <h4>三、第三方服务与稳定性免责</h4>
          <p>1. 本平台的搜索、播放等功能高度依赖第三方接口的正常运行。若因第三方平台接口升级、封禁、限流、参数变更或停止服务等原因，导致出现搜索失败、无法播放、数据缺失或延迟等情况，本平台不承担任何责任。</p>
          <p>2. 本平台将尽力维护聚合服务的稳定性，但不对第三方接口调用的成功率、响应速度及音质作绝对保证。</p>

          <h4>四、账号与云端收藏</h4>
          <p>1. 注册账号仅需用户名与密码，不要求提供邮箱、手机号、真实姓名等个人身份信息。密码经 PBKDF2 加盐哈希后存储，服务端不保存明文；登录凭证以随机令牌形式仅保存在用户设备本地。</p>
          <p>2. 登录后，用户主动收藏的歌曲列表（含歌曲名称、歌手、封面链接等检索与展示所需的元信息）会同步到本平台服务器，仅用于向该账号本人提供跨设备恢复，不对外公开，也不用于任何商业用途。</p>
          <p>3. 未登录时，收藏与播放记录仅保存在用户本地浏览器或设备中；清除站点数据、卸载应用或设备故障可能导致这部分本地数据丢失。登录并成功同步后，收藏可从服务器恢复，但本平台仍不对第三方服务中断或用户自身操作导致的数据丢失承担恢复或赔偿责任。</p>
          <p>4. 登录状态下，用户点击收藏时，服务器会趁播放源链接有效代为抓取一份音频副本并持久化保存，之后该歌曲的播放、进度拖动与下载均直接使用这份副本，以降低第三方链接失效带来的影响。副本按「账号 + 歌曲 + 音质」去重，单曲上限 50 MB，仅向该账号本人提供，不对外公开、不用于分发或任何商业用途。用户应仅在有权个人欣赏的范围内使用该功能，并自行承担由此产生的版权合规责任。</p>
          <p>5. 收藏的音频副本不会因取消收藏而立即删除（便于重新收藏时复用）；用户可随时退出登录以停止云端同步，退出后本地收藏仍保留。</p>

          <h4>五、用户行为规范与本地责任</h4>
          <p>1. 用户在使用本平台时，不得利用聚合接口进行恶意抓取、高频请求、逆向工程或任何试图绕过第三方平台安全策略的行为；因滥用接口导致的封禁或法律责任，由用户自行承担。</p>
          <p>2. 用户不得利用本平台获取的音乐资源从事任何侵犯他人知识产权或违反国家法律法规的活动。</p>

          <h4>六、侵权通知与处理机制</h4>
          <p>本平台尊重并保护知识产权。如相关版权方认为本平台的聚合展示行为或用户收藏音频副本超出合理使用范围、侵犯其合法权益，请及时通过下方邮箱与我们联系，并提供相关权属证明。我们将在核实后，积极配合采取断开第三方接口调用、删除相关音频副本、屏蔽相关数据等措施。</p>

          <h4>七、声明的修改与解释权</h4>
          <p>本平台有权根据法律法规变化或运营需要随时修改本免责声明，修改后的声明一经公布即生效。在法律允许的范围内，本声明的最终解释权归本平台所有。</p>

          <p class="dl-contact">侵权通知与意见反馈邮箱：<a href="mailto:hutaolv@qq.com">hutaolv@qq.com</a></p>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import NavBar from './components/NavBar.vue'
import PlayerBar from './components/PlayerBar.vue'
import MobileTabBar from './components/MobileTabBar.vue'
import { APP_VERSION } from './version'
import { fetchLatestVersion } from './services/api'
import { refreshLxSourceInBackground } from './services/lxMusicSource'
import { useAccountStore } from './stores/account'
import { initFavoriteSync } from './services/favoriteSync'
import { initAudioCache } from './services/audioCache'

const showDisclaimer = ref(false)

// APK 版本检测：仅打包成 APK（Capacitor）时启用，网页版始终是最新不需提示
const showUpdate = ref(false)
const updateInfo = ref({ version: '', notes: '', apkUrl: '' })

// 点分版本号比较：a > b 返回 1，a === b 返回 0，a < b 返回 -1
function compareVersions(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0)
  const pb = String(b).split('.').map(n => parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

async function checkForUpdate() {
  const info = await fetchLatestVersion()
  if (info && compareVersions(info.version, APP_VERSION) > 0) {
    updateInfo.value = info
    showUpdate.value = true
  }
}

// 跳转系统浏览器下载安装包（WebView 内无法直接安装）
function downloadUpdate() {
  if (updateInfo.value.apkUrl) window.open(updateInfo.value.apkUrl, '_system')
}

onMounted(() => {
  // 恢复登录态并同步一次云端收藏；未登录时完全走本地逻辑，不发起账号请求
  initFavoriteSync()
  initAudioCache()
  // 后台刷新 lx 音源脚本到固定版（仅原生容器内生效，失败静默不阻塞启动）
  refreshLxSourceInBackground()
  useAccountStore().restore()
  if ('Capacitor' in window) checkForUpdate()
})
</script>

<style>
/* 播放条出现/隐藏时的滑入滑出动画（v-show 切换触发 transition 类） */
.playerbar-enter-active { transition: transform 0.35s cubic-bezier(0.22, 1, 0.36, 1); }
.playerbar-enter-from { transform: translateY(100%); }

/* 页脚：单行说明 + 链接，底部为固定播放条留出安全距离 */
.site-footer {
  padding: 10px 24px calc(var(--player-height) + 18px);
  font-size: 12px;
  color: var(--text-muted);
}

.footer-inner {
  max-width: var(--content-max);
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 2px 0;
  line-height: 1.7;
  text-align: center;
}

.footer-brand {
  font-weight: 700;
  color: var(--text-secondary);
}

.footer-link {
  color: var(--accent-light);
  margin-left: 4px;
  transition: opacity 0.2s;
}

.footer-link:hover {
  opacity: 0.75;
}

.footer-sep {
  margin: 0 6px;
  color: var(--text-muted);
}

/* 免责声明弹窗：极简版去掉背景模糊，纯遮罩 + 细线弹窗 */
.dialog-mask {
  position: fixed;
  inset: 0;
  z-index: 300;
  background: var(--overlay);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.dialog {
  width: 100%;
  max-width: 640px;
  max-height: 85vh;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--border-color);
}

.dialog-title {
  font-size: 16px;
  font-weight: 800;
  letter-spacing: -0.01em;
}

.dialog-close {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: var(--text-muted);
  transition: background 0.2s, color 0.2s;
}

.dialog-close:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.dialog-body {
  padding: 18px 24px;
  overflow-y: auto;
  font-size: 13px;
  line-height: 1.85;
  color: var(--text-secondary);
}

.dialog-body h4 {
  font-size: 14px;
  color: var(--text-primary);
  margin: 14px 0 8px;
}

.dialog-body h4:first-child {
  margin-top: 0;
}

.dialog-body p {
  margin-bottom: 6px;
}

.dl-update {
  font-size: 12px;
  color: var(--text-muted);
}

.dl-contact {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
  color: var(--text-primary);
}

.dl-contact a {
  color: var(--accent-light);
}

/* 版本更新弹窗 */
.dialog-update {
  max-width: 460px;
}

.update-notes {
  padding: 10px 12px;
  margin-bottom: 10px;
  background: var(--bg-card);
  border-left: 3px solid var(--accent);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  white-space: pre-line;
}

.dialog-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 14px 20px;
  border-top: 1px solid var(--border-color);
}

/* 弹窗按钮：圆角与字重向全局按钮系统对齐，去掉 700 粗体与胶囊造型 */
.dialog-btn {
  padding: 10px 24px;
  border-radius: var(--radius-sm);
  font-size: 14px;
  font-weight: 500;
  transition: opacity 0.15s, background 0.15s, transform 0.15s;
}

.dialog-btn:active {
  transform: scale(0.97);
}

.dialog-btn.ghost {
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
}

.dialog-btn.ghost:hover {
  background: var(--bg-hover);
}

/* 弹窗主按钮：纯色实底，去掉彩色投影；hover 仅加深颜色 */
.dialog-btn.primary {
  color: #fff;
  background: var(--accent);
}

.dialog-btn.primary:hover {
  background: var(--accent-dark);
}

@media (max-width: 1023px) {
  .site-footer {
    padding-bottom: calc(var(--player-height) + 16px);
  }
}

@media (max-width: 767px) {
  .site-footer {
    padding: 4px 14px calc(var(--player-height) + var(--tabbar-height) + 26px);
    font-size: 11px;
  }

  .footer-inner {
    flex-direction: column;
    gap: 2px;
  }

  .footer-sep {
    display: none;
  }

  .dialog-mask {
    padding: 12px;
    align-items: flex-end;
  }

  .dialog {
    max-height: 88vh;
    border-radius: 20px 20px 0 0;
  }

  .dialog-head {
    padding: 16px 18px;
  }

  .dialog-body {
    padding: 16px 18px;
  }
}
</style>