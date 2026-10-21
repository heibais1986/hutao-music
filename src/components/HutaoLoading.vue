<template>
  <div class="hutao-loading">
    <div class="hutao-loading-figure">
      <img src="/icons/hutao.png" alt="" class="hutao-loading-img" />
    </div>
    <p class="hutao-loading-text">{{ text }}<span class="loading-dots"></span></p>
  </div>
</template>

<script setup>
defineProps({
  text: { type: String, default: '胡桃正在全力加载中' }
})
</script>

<style scoped>
.hutao-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 40px 16px;
}

/* 圆形封面外圈加旋转光弧，比单纯的上下跳动更有「正在加载」的动感 */
.hutao-loading-figure {
  position: relative;
  width: 68px;
  height: 68px;
  border-radius: 50%;
  overflow: hidden;
  background: var(--bg-card);
  border: 2px solid var(--accent);
  box-shadow: 0 0 0 6px var(--accent-softer), 0 10px 28px rgba(236, 65, 65, 0.28);
  animation: hutao-bounce 1.4s ease-in-out infinite;
}

.hutao-loading-figure::after {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: 50%;
  border: 2px solid transparent;
  border-top-color: rgba(255, 255, 255, 0.8);
  animation: hutao-spin 1.1s linear infinite;
}

.hutao-loading-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.hutao-loading-text {
  font-size: 13px;
  color: var(--text-secondary);
  font-weight: 600;
  letter-spacing: 0.4px;
}

/* 省略号三点动画 */
.loading-dots::after {
  content: '';
  animation: hutao-dots 1.2s steps(4, end) infinite;
}

@keyframes hutao-bounce {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-7px); }
}

@keyframes hutao-spin {
  to { transform: rotate(360deg); }
}

@keyframes hutao-dots {
  0% { content: ''; }
  25% { content: '.'; }
  50% { content: '..'; }
  75% { content: '...'; }
  100% { content: ''; }
}

@media (max-width: 767px) {
  .hutao-loading { padding: 28px 12px; gap: 10px; }
  .hutao-loading-figure { width: 56px; height: 56px; }
  .hutao-loading-text { font-size: 12.5px; }
}
</style>
