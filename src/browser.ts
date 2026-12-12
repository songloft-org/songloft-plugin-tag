/// <reference types="@songloft/plugin-sdk" />
import { createRouter, jsonResponse } from '@songloft/plugin-sdk';

const PAGE_SIZE = 100;
type Row = Record<string, any>;
const directoryCache = new Map<string, { at: number; value: any }>();
let foldersUnavailable = false;
let musicRootCache: string | null = null;
export function clearBrowseCache() { directoryCache.clear(); foldersUnavailable = false; musicRootCache = null; }
async function musicRoot(): Promise<string> {
  if (musicRootCache !== null) return musicRootCache;
  const page = await hostJSON('/api/v1/songs?type=local&limit=1');
  const filePath = String(page?.songs?.[0]?.file_path || '');
  const cut = filePath.lastIndexOf('/');
  musicRootCache = cut > 0 ? filePath.slice(0, cut) : '';
  return musicRootCache;
}
// 2.13.x 正式版没有 /songs/folders（仅 dev 宿主有）：退化为 path_prefix + 解析 file_path 生成目录，
// 保证发布版宿主也能分页浏览，而不是整页 500。
async function legacyDirectory(path: string) {
  const root = await musicRoot();
  const prefix = path ? `${root}/${path}` : root;
  const page = await hostJSON(`/api/v1/songs?type=local&path_prefix=${encodeURIComponent(prefix)}&limit=1000`);
  const rows: Row[] = page.songs || [];
  const folders = new Map<string, number>();
  const direct: Row[] = [];
  for (const row of rows) {
    const filePath = String(row.file_path || '');
    if (!filePath.startsWith(prefix)) continue;
    const relative = filePath.slice(prefix.length).replace(/^\//, '');
    const slash = relative.indexOf('/');
    if (slash > 0) {
      const name = relative.slice(0, slash);
      folders.set(name, (folders.get(name) || 0) + 1);
    } else {
      direct.push(row);
    }
  }
  return {
    folders: [...folders.entries()]
      .map(([name, count]) => ({ name, path: path ? `${path}/${name}` : name, song_count: count }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    songs: direct,
    total_songs: direct.length,
    music_path: root,
  };
}
async function directoryPage(path: string) {
  const cached = directoryCache.get(path);
  if (cached && Date.now() - cached.at < 30000) return cached.value;
  let value: any = null;
  if (!foldersUnavailable) {
    try {
      value = await hostJSON(`/api/v1/songs/folders?path=${encodeURIComponent(path)}`);
    } catch {
      foldersUnavailable = true;
    }
  }
  if (!value) value = await legacyDirectory(path);
  // Avoid retaining large legacy-host direct-song responses in memory.
  if ((value.songs || []).length <= 200) {
    if (directoryCache.size >= 16) directoryCache.delete(directoryCache.keys().next().value!);
    directoryCache.set(path, { at: Date.now(), value });
  }
  return value;
}
function pageOptions(query: string) {
  const q = new URLSearchParams(query || '');
  const number = (key: string, fallback: number) => {
    const value = Number(q.get(key));
    return q.has(key) && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
  };
  return { q, offset: number('offset', 0), limit: Math.max(1, Math.min(PAGE_SIZE, number('limit', PAGE_SIZE))) };
}
async function hostJSON(path: string): Promise<any> {
  const [host, token] = await Promise.all([songloft.plugin.getHostUrl(), songloft.plugin.getToken()]);
  const response = await fetch(`${host}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`宿主目录接口 HTTP ${response.status}`);
  return response.json();
}
async function songPage(type: string, keyword: string, offset: number, limit: number) {
  return hostJSON(`/api/v1/songs?type=${encodeURIComponent(type)}&keyword=${encodeURIComponent(keyword)}&offset=${offset}&limit=${limit}`);
}
// 2.13.x 的 /songs 忽略 ids/id 过滤参数：校对页按 ID 逐个取详情（限并发），
// 否则会把「全库前 N 首」当成校对列表。
async function songsByIds(ids: number[]): Promise<Row[]> {
  const out: Row[] = [];
  const queue = ids.slice();
  const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
    for (;;) {
      const id = queue.shift();
      if (id === undefined) return;
      try {
        const row = await hostJSON(`/api/v1/songs/${id}`);
        if (row && typeof row === 'object') out.push(row);
      } catch { /* 单曲失败不影响整页 */ }
    }
  });
  await Promise.all(workers);
  return out;
}
async function displaySongs(rows: Row[]) {
  const token = await songloft.plugin.getToken();
  return rows.map(s => {
    let cover = String(s.cover_url || '');
    if (cover && !/^https?:\/\//.test(cover)) cover += `${cover.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`;
    return { id: s.id, type: s.type, title: s.title || '', artist: s.artist || '', album: s.album || '',
      file_path: s.file_path || '', format: s.format || '', duration: s.duration || 0, cover_url: cover,
      has_lyrics: !!s.lyric_url, genre: s.genre || '', year: s.year || '', track: s.track || '' };
  });
}
function arrayValue(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw) { try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch {} }
  return [];
}
async function reviewIndex(keyword = '') {
  const [idsResult, failedRaw, scrapedRaw] = await Promise.all([
    hostJSON(`/api/v1/songs/ids?type=local&keyword=${encodeURIComponent(keyword)}`),
    songloft.storage.get('failed_songs'), songloft.storage.get('scraped_done'),
  ]);
  const ids: number[] = arrayValue(Array.isArray(idsResult) ? idsResult : idsResult.ids).map(Number);
  const failed = new Set(arrayValue(failedRaw).map(v => Number(v.id)));
  const scraped = new Set(arrayValue(scrapedRaw).map(Number));
  const groups = { green: [] as number[], yellow: [] as number[], red: [] as number[] };
  for (const id of ids) groups[failed.has(id) ? 'red' : scraped.has(id) ? 'green' : 'yellow'].push(id);
  return groups;
}

export function registerBrowseRoutes(router: ReturnType<typeof createRouter>) {
  // Browser state and response size stay bounded; only the selected directory/page is loaded.
  // ---- Facet token 模型：同维度多值 OR，跨维度 AND；缺失类（无歌词/无封面）为布尔 chip ----
  interface FacetF { artists: string[]; albums: string[]; years: string[]; formats: string[]; status: string; noLyrics: boolean; noCover: boolean; noAlbum: boolean; noGenre: boolean; noArtist: boolean; }
  function parseFacets(q: URLSearchParams): FacetF {
    const list = (k: string) => (q.get(k) || '').split(',').map(s => s.trim()).filter(Boolean);
    const flag = (k: string) => q.get(k) === '1';
    return { artists: list('artist'), albums: list('album'), years: list('year'), formats: list('format'),
      status: q.get('status') || '', noLyrics: flag('no_lyrics'), noCover: flag('no_cover'),
      noAlbum: flag('no_album'), noGenre: flag('no_genre'), noArtist: flag('no_artist') };
  }
  function facetActive(f: FacetF): boolean {
    return !!(f.artists.length || f.albums.length || f.years.length || f.formats.length || f.status || f.noLyrics || f.noCover || f.noAlbum || f.noGenre || f.noArtist);
  }
  async function statusSets(keyword: string) {
    const groups = await reviewIndex(keyword);
    return { green: new Set(groups.green.map(Number)), yellow: new Set(groups.yellow.map(Number)), red: new Set(groups.red.map(Number)) };
  }
  async function applyFacetFilters(rows: Row[], f: FacetF, keyword: string): Promise<Row[]> {
    let out = rows;
    const lc = (arr: string[]) => arr.map(s => s.toLowerCase());
    if (f.artists.length) { const a = lc(f.artists); out = out.filter(s => a.includes(String(s.artist || '').toLowerCase())); }
    if (f.albums.length) { const a = lc(f.albums); out = out.filter(s => a.includes(String(s.album || '').toLowerCase())); }
    if (f.years.length) out = out.filter(s => f.years.includes(String(s.year || '')));
    if (f.formats.length) { const a = lc(f.formats); out = out.filter(s => a.includes(String(s.format || '').toLowerCase())); }
    if (f.noLyrics) out = out.filter(s => !s.lyric_url);
    if (f.noCover) out = out.filter(s => !s.cover_url);
    if (f.noAlbum) out = out.filter(s => !s.album);
    if (f.noGenre) out = out.filter(s => !s.genre);
    if (f.noArtist) out = out.filter(s => !s.artist);
    if (f.status && f.status !== 'all') {
      const sets = await statusSets(keyword);
      const set = f.status === 'scraped' ? sets.green : f.status === 'failed' ? sets.red : sets.yellow;
      out = out.filter(s => set.has(Number(s.id)));
    }
    return out;
  }
  // 取某目录（含子目录）下的全部本地歌曲
  async function songsUnderPath(path: string, keyword: string, limit: number): Promise<Row[]> {
    const root = await musicRoot();
    const prefix = path ? `${root}/${path}` : root;
    const page = await hostJSON(`/api/v1/songs?type=local&path_prefix=${encodeURIComponent(prefix)}&keyword=${encodeURIComponent(keyword)}&limit=${limit}`);
    return (page && page.songs) || [];
  }

  // Facet 计数（post_filter 等价）：排除自身维度后的「如果再选 X 会有多少」
  router.get('/browse/facets', async req => {
    try {
      const q = pageOptions(req.query || '').q;
      const keyword = q.get('q') || '';
      const exclude = q.get('exclude') || '';
      const f0 = parseFacets(q);
      const without: Partial<FacetF> = {};
      if (exclude === 'artist') without.artists = [];
      if (exclude === 'album') without.albums = [];
      if (exclude === 'year') without.years = [];
      if (exclude === 'format') without.formats = [];
      if (exclude === 'status') without.status = '';
      if (exclude === 'missing') { without.noLyrics = false; without.noCover = false; without.noAlbum = false; without.noGenre = false; without.noArtist = false; }
      const f = { ...f0, ...without };
      const all = await songPage('local', keyword, 0, 100000).then(p => ((p.songs || []) as Row[]).filter(s => (s.type || 'local') === 'local'));
      const rows = await applyFacetFilters(all, f, keyword);
      const uniq = (fn: (s: Row) => string) => { const m = new Map<string, number>(); rows.forEach(s => { const v = fn(s); if (v) m.set(v, (m.get(v) || 0) + 1); }); return Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, 50).map(([v, c]) => ({ v, c })); };
      const sets = await statusSets(keyword);
      const inSet = (set: Set<number>) => rows.filter(s => set.has(Number(s.id))).length;
      // 注意：exclude 只是把自身维度从过滤条件里排除，计数仍要统计自身维度（否则面板永远空）
      return jsonResponse({
        artist: uniq(s => String(s.artist || '')),
        album: uniq(s => String(s.album || '')),
        year: uniq(s => String(s.year || '')).sort((a, b) => b.v.localeCompare(a.v)),
        format: uniq(s => String(s.format || '')),
        status: { pending: inSet(sets.yellow), scraped: inSet(sets.green), failed: inSet(sets.red) },
        missing: { no_lyrics: rows.filter(s => !s.lyric_url).length, no_cover: rows.filter(s => !s.cover_url).length, no_album: rows.filter(s => !s.album).length, no_genre: rows.filter(s => !s.genre).length, no_artist: rows.filter(s => !s.artist).length },
      });
    } catch (e: any) { return jsonResponse({ error: e.message || String(e) }, 500); }
  });
  router.get('/browse', async req => {
    try {
      const { q, offset, limit } = pageOptions(req.query || '');
      const path = q.get('path') || '', keyword = q.get('q') || '', remote = q.get('view') === 'remote';
      // Facet token 过滤：有条件时拉全量后内存过滤再分页（分页/总数才准确）
      const facets = parseFacets(q);
      const filtering = facetActive(facets);
      let rows: Row[] = [], total = 0, folders: Row[] = [], musicPath = '';
      if (remote) {
        const [r, radio] = await Promise.all([songPage('remote', keyword, 0, 1), songPage('radio', keyword, 0, 1)]);
        const remoteCount = Number(r.total || 0), radioCount = Number(radio.total || 0);
        if (offset < remoteCount) {
          const page = await songPage('remote', keyword, offset, limit); rows = page.songs || [];
        }
        if (rows.length < limit && offset + limit > remoteCount) {
          const page = await songPage('radio', keyword, Math.max(0, offset - remoteCount), limit - rows.length);
          rows = rows.concat(page.songs || []);
        }
        total = remoteCount + radioCount;
        if (filtering) {
          const all = await applyFacetFilters(rows.slice(), facets, keyword);
          total = all.length; rows = all.slice(offset, offset + limit);
        }
      } else {
        if (!path || keyword || filtering) {
          const [directory, page] = await Promise.all([directoryPage(path), songPage('local', keyword, offset, limit)]);
          folders = directory.folders || []; musicPath = directory.music_path || '';
          rows = page.songs || []; total = Number(page.total || 0);
          if (filtering) {
            const pool = path
              ? await songsUnderPath(path, keyword, 10000)
              : await songPage('local', keyword, 0, 100000).then(p => p.songs || []);
            const all = await applyFacetFilters(pool, facets, keyword);
            total = all.length; rows = all.slice(offset, offset + limit);
          }
        } else {
          const directory = await directoryPage(path);
          folders = directory.folders || []; musicPath = directory.music_path || '';
          const direct = directory.songs || [];
          total = Number(directory.total_songs ?? direct.length); rows = direct.slice(offset, offset + limit);
          if (filtering) {
            // 过滤 + 目录：在该目录（含子目录）范围内过滤，目录树保持稳定可导航
            const pool = await songsUnderPath(path, keyword, 10000);
            const all = await applyFacetFilters(pool, facets, keyword);
            total = all.length; rows = all.slice(offset, offset + limit);
          }
        }
      }
      return jsonResponse({ songs: await displaySongs(rows.slice(0, limit)), folders, music_path: musicPath, total, offset, limit, path });
    } catch (e: any) { return jsonResponse({ error: e.message || String(e) }, 500); }
  });
  router.get('/browse/stats', async () => {
    try {
      const groups = await reviewIndex();
      return jsonResponse({ total: groups.green.length + groups.yellow.length + groups.red.length,
        green: groups.green.length, yellow: groups.yellow.length, red: groups.red.length });
    } catch (e: any) { return jsonResponse({ error: e.message || String(e) }, 500); }
  });
  router.get('/browse/review', async req => {
    try {
      const { q, offset, limit } = pageOptions(req.query || '');
      const groups = await reviewIndex(q.get('q') || '');
      const kind = q.get('kind') || 'green';
      const ids = groups[kind as keyof typeof groups] || groups.green;
      const page = ids.slice(offset, offset + limit);
      const ordered = page.length ? (await songsByIds(page)).sort((a, b) => page.indexOf(Number(a.id)) - page.indexOf(Number(b.id))) : [];
      return jsonResponse({ songs: await displaySongs(ordered), total: ids.length, offset, limit,
        counts: { green: groups.green.length, yellow: groups.yellow.length, red: groups.red.length } });
    } catch (e: any) { return jsonResponse({ error: e.message || String(e) }, 500); }
  });
}
