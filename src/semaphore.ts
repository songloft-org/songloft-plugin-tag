/// <reference types="@songloft/plugin-sdk" />

// ============================================================
// 并发控制：简单信号量
// ============================================================

export function createSemaphore(max: number) {
  const limit = Math.max(1, Math.floor(Number(max)) || 1);
  let active = 0;
  const waiters: (() => void)[] = [];
  return {
    async acquire() {
      if (active < limit) { active++; return; }
      // 排队时不计入 active；release 会把名额直接移交给唤醒者，不再增减计数，
      // 否则「先减后唤醒」会让计数只降不升，实际并发能超过 limit。
      await new Promise<void>(resolve => waiters.push(resolve));
    },
    release() {
      const next = waiters.shift();
      if (next) { next(); return; }
      if (active > 0) active--;
    },
  };
}
