/// <reference types="@songloft/plugin-sdk" />

// ============================================================
// 目录整理：宿主契约适配
// 宿主 organize 的 target_path 必须相对 music_path；而 preview 返回的
// new_path 是绝对路径。把 preview 结果原样回传会被再拼一次 music_path
// （/app/music/app/music/…），这里统一转回相对路径。
// ============================================================

/** 把绝对目标路径转换为相对 music_path 的路径；已是相对路径则原样返回 */
export function normalizeOrganizeTarget(target: string, musicPath: string): string {
  const value = String(target || '').replace(/\\/g, '/').trim();
  if (!value) return value;
  if (!value.startsWith('/')) return value;

  const root = String(musicPath || '').replace(/\/+$/, '');
  if (!root) return value;
  if (value === root) return '';
  if (value.startsWith(root + '/')) return value.slice(root.length + 1);
  return value;
}

/** 批量转换；返回无法归一（指向 music 根之外）的条目 id，便于给出明确报错 */
export function normalizeOrganizeItems<T extends { id: number; target_path: string }>(
  items: T[],
  musicPath: string,
): { items: T[]; invalid: number[] } {
  const invalid: number[] = [];
  const normalized = items.map(item => {
    const target = normalizeOrganizeTarget(item.target_path, musicPath);
    if (!target || target.startsWith('/')) invalid.push(Number(item.id));
    return { ...item, target_path: target };
  });
  return { items: normalized, invalid };
}
