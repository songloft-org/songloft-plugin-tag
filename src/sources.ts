/// <reference types="@songloft/plugin-sdk" />
import { searchQQ } from './qq-search';
import { rateLimitWait } from './ratelimit';
import { circuitIsOpen, circuitSuccess, circuitFailure } from './circuit';

// ============================================================
// 刮削源客户端
// ============================================================

import { scoreMatch, setScoreWeights } from './scoring';
import { toSimplified } from './t2s';

const identityText = (value: string) => toSimplified(value).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

export function sameLyricSong(expected: { artist: string; title: string }, found: { artist: string; title: string }): boolean {
  if (!expected.artist || !expected.title || !found.artist || !found.title) return false;
  if (identityText(expected.title) !== identityText(found.title)) return false;
  const names = (value: string) => value.split(/\s*(?:\/|、|;|；|&|＆)\s*/).map(identityText).filter(Boolean);
  return identityText(expected.artist) === identityText(found.artist) || names(expected.artist).every(name => names(found.artist).includes(name));
}

export function lyricsIdentityMatches(text: string, expected: { artist: string; title: string }): boolean {
  const title = text.match(/\[ti:([^\]]+)\]/i)?.[1]?.trim();
  const artist = text.match(/\[ar:([^\]]+)\]/i)?.[1]?.trim();
  // Missing LRC headers are common; explicit conflicting headers are never safe.
  return (!title || identityText(title) === identityText(expected.title)) &&
    (!artist || sameLyricSong(expected, { artist, title: expected.title }));
}

import { ModeOfOperation, utils } from 'aes-js';

// ---- UTF-8 解码（atob 后在 QuickJS 中将二进制字节串转为 Unicode） ----
function utf8Decode(bytes: string): string {
  let r = '';
  let i = 0;
  while (i < bytes.length) {
    const b1 = bytes.charCodeAt(i);
    if (b1 < 0x80) {
      r += String.fromCharCode(b1);
      i += 1;
    } else if ((b1 & 0xE0) === 0xC0 && i + 1 < bytes.length) {
      r += String.fromCharCode(((b1 & 0x1F) << 6) | (bytes.charCodeAt(i + 1) & 0x3F));
      i += 2;
    } else if ((b1 & 0xF0) === 0xE0 && i + 2 < bytes.length) {
      r += String.fromCharCode(((b1 & 0x0F) << 12) | ((bytes.charCodeAt(i + 1) & 0x3F) << 6) | (bytes.charCodeAt(i + 2) & 0x3F));
      i += 3;
    } else {
      i += 1; // 跳过非法字节
    }
  }
  return r;
}

// ---- SSRF 防护：内网地址拦截 ----
// 提取 URL 中的 hostname（纯字符串解析，不依赖 URL 构造函数）
// 支持 IPv6 方括号地址（如 http://[::1]/）
function extractHostname(url: string): string {
  const m = url.match(/^https?:\/\/(?:\[([^\]]+)\]|([^\/:?#]+))/);
  return m ? (m[1] || m[2]).toLowerCase() : '';
}

// 内网/保留地址匹配（正则，无需 DNS）
const BLOCKED_HOSTNAME = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|0:0:0:0:0:0:0:1)$/i;
const BLOCKED_IP_RANGE = /^(10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+)$/;

function isHostnameAllowed(url: string): boolean {
  if (!/^https?:\/\//.test(url)) return false;          // 仅允许 HTTP(S)
  const host = extractHostname(url);
  if (!host) return false;                               // 空 host 拒绝
  if (BLOCKED_HOSTNAME.test(host)) return false;         // localhost / 127.x / ::1 / 0.0.0.0
  if (BLOCKED_IP_RANGE.test(host)) return false;         // 10.x / 172.16-31 / 192.168 / 169.254
  return true;
}

// ----
// ---- 指数退避重试（弱网减少失败率）----
// 重试耗尽后 throw（错误信号向上传递给熔断器）；HTTP 非 2xx 同样视为源故障 throw。
// 响应合法但无结果时由调用方返回 []。
async function fetchWithRetry(
  url: string,
  init?: any,
  retries = 2,
  baseDelay = 1000
): Promise<any> {
  let lastErr: any = null;
  for (let i = 0; i <= retries; i++) {
    try {
      const resp = await fetch(url, init);
      if (!resp.ok) {
        // 4xx（除 429 限流）重试无意义，直接抛
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          throw Object.assign(new Error(`HTTP ${resp.status}`), { noRetry: true });
        }
        throw new Error(`HTTP ${resp.status}`);
      }
      return resp;
    } catch (e: any) {
      lastErr = e;
      if (i === retries || e.noRetry) break;
      const delay = baseDelay * Math.pow(2, i);
      songloft.log.info(`[retry] ${delay}ms 后重试 (${i + 1}/${retries + 1}): ${e.message || e}`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
  throw lastErr || new Error('fetch failed');
}

// ---- 配置接口 ----
export interface ScraperConfig {
  enable_acoustid: boolean;
  acoustid_api_key: string;       // 默认 'I5CvINoX9AI'
  enable_netease: boolean;
  netease_api_url: string;        // 示例: https://music.163.com/api/cloudsearch/pc
  enable_qqmusic: boolean;
  qqmusic_api_url: string;        // 示例: https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp
  enable_kugou: boolean;
  kugou_api_url: string;          // 示例: https://songsearch.kugou.com/song_search_v2
  enable_kuwo: boolean;
  kuwo_api_url: string;           // 示例: https://kuwo.cn
  enable_migu: boolean;
  /** 评分阈值，低于此分数视为匹配失败（默认 0.7） */
  score_threshold: number;
  /** 标题相似度权重（默认 0.6，与 artist_weight 归一化后生效） */
  title_weight: number;
  /** 艺术家相似度权重（默认 0.4） */
  artist_weight: number;
  /** 广告过滤：自动清理歌词中的推广信息 */
  enable_ad_filter: boolean;
  /** 自定义广告关键词（逗号分隔） */
  ad_filter_keywords: string;
  /** 最大并发数（1-16，默认 2） */
  max_concurrency: number;
  /** 自动监测：定时扫描新文件 */
  enable_auto_scan: boolean;
  /** 自动扫描间隔（分钟，默认 30） */
  auto_scan_interval: number;
  /** 匿名使用统计（安装/升级/日活/月活/版本分布），默认开启 */
  enable_stats: boolean;
  /** 刮削时是否写入封面（关闭则保留下载封面开关，仅不写回） */
  write_cover: boolean;
  /** 刮削时是否写入歌词（关闭则不下载、不写回歌词） */
  write_lyrics: boolean;
  /** 手动下载封面时跳过已有封面的歌曲 */
  skip_existing_cover: boolean;
  /** 手动下载歌词时跳过已有歌词的歌曲 */
  skip_existing_lyrics: boolean;
  /** 页面加载时日志面板默认展开 */
  log_open_default: boolean;
}

export const DEFAULT_CONFIG: ScraperConfig = {
  enable_acoustid: false,
  acoustid_api_key: '',
  enable_netease: false,
  netease_api_url: '',
  enable_qqmusic: false,
  qqmusic_api_url: '',
  enable_kugou: false,
  kugou_api_url: '',
  enable_kuwo: false,
  kuwo_api_url: '',
  enable_migu: false,
  score_threshold: 0.7,
  title_weight: 0.6,
  artist_weight: 0.4,
  enable_ad_filter: true,
  ad_filter_keywords: '',
  max_concurrency: 2,
  enable_auto_scan: false,
  auto_scan_interval: 30,
  enable_stats: true,
  write_cover: true,
  write_lyrics: true,
  skip_existing_cover: false,
  skip_existing_lyrics: false,
  log_open_default: false,
};

// ---- 搜索结果类型 ----
export interface SearchResult {
  artist: string;
  title: string;
  album: string;
  cover_url?: string;
  lyrics?: string;
  release_date?: string;
  genre?: string;
  year?: string;
  track?: string;
  /** 源内 ID，用于查歌词（网易云 songId / QQ songmid / 酷狗 hash） */
  sourceId?: string;
  /** 时长（秒），用于时长惩罚 */
  duration?: number;
  score: number;
  source: string;
}

// ---- AcoustID / MusicBrainz ----
// 使用主程序已计算的 Chromaprint fingerprint，无需插件自行安装 fpcalc。
export async function searchAcoustid(fingerprint: string, duration: number, apiKey: string, onDiagnostic?: (reason: string) => void): Promise<SearchResult[]> {
  if (!fingerprint) {
    songloft.log.warn('[acoustid] 歌曲无指纹，降级到文本搜索');
    return [];
  }

  try {
    // 使用 POST 避免指纹过长导致 URL 414（Chromaprint base64 指纹长度与歌曲时长成正比）
    const body = `client=${encodeURIComponent(apiKey)}&duration=${Math.round(duration)}&fingerprint=${encodeURIComponent(fingerprint)}&meta=recordingids`;

    const resp = await fetch('https://api.acoustid.org/v2/lookup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'songloft-plugin-tag/1.0',
        'X-Fetch-Timeout-Ms': '4000',
      },
      body,
    });

    let data: any;
    try { data = await resp.json(); }
    catch { throw new Error(`HTTP ${resp.status}，服务未返回有效 JSON`); }
    if (data.status !== 'ok') {
      const code = Number(data.error?.code);
      onDiagnostic?.(code === 4
        ? '音频指纹：AcoustID 应用 API Key 无效（错误码 4）。请填写注册应用获得的 Application API Key，不是账户的 User API Key；继续文字搜索'
        : `音频指纹：AcoustID 请求失败（HTTP ${resp.status}${Number.isFinite(code) ? `，业务错误码 ${code}` : ''}），继续文字搜索`);
      return [];
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const results: SearchResult[] = [];
    for (const result of (data.results || []).slice(0, 3)) {
      const recordings = result.recordings || [];
      if (recordings.length === 0) continue;

      const recId = recordings[0].id;
      if (!recId) continue;

      const mbResult = await fetchMusicBrainz(recId);
      if (mbResult) {
        results.push({
          ...mbResult,
          score: result.score || 0,
          source: 'acoustid',
        });
      }
    }
    return results;
  } catch (e: any) {
    onDiagnostic?.(`音频指纹：AcoustID 接口失败（${e.message || e}${/HTTP 400/.test(e.message || '') ? '；请检查 AcoustID Key' : ''}），继续文字搜索`);
    songloft.log.warn(`[acoustid] 搜索失败: ${e.message || e}`);
    return [];
  }
}

async function fetchMusicBrainz(recordingId: string): Promise<{ artist: string; title: string; album: string; duration?: number } | null> {
  try {
    const resp = await fetchWithRetry(
      `https://musicbrainz.org/ws/2/recording/${recordingId}?inc=artists+releases&fmt=json`,
      { headers: { 'User-Agent': 'songloft-plugin-tag/1.0' } }
    );

    const mb = await resp.json();
    const artist = mb['artist-credit']?.[0]?.artist?.name || mb['artist-credit']?.[0]?.name || '';
    const title = mb.title || '';
    const duration = mb.length ? Math.round(mb.length / 1000) : undefined;

    let album = '';
    const releases = mb.releases || [];
    for (const release of releases) {
      if (release.status === 'Official') {
        album = release.title || '';
        break;
      }
    }
    if (!album && releases.length > 0) {
      album = releases[0].title || '';
    }

    if (artist && title) {
      return { artist, title, album, duration };
    }
    return null;
  } catch {
    return null;
  }
}

// ---- 网易云音乐 eapi 加密（基于 aes-js）----
function eapiEncrypt(urlPath: string, body: Record<string, any>): string {
  const json = JSON.stringify(body);
  const message = 'nobody' + urlPath + 'use' + json + 'md5forencrypt';
  // Pure TS MD5
  function md5(s: string): string {
    function r(v: number, n: number): number { return (v << n) | (v >>> (32 - n)) }
    function cm(q: number, a: number, b: number, x: number, s: number, t: number): number { return r((a + q + x + t) | 0, s) + b }
    function ff(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number { return cm((b & c) | (~b & d), a, b, x, s, t) }
    function gg(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number { return cm((b & d) | (c & ~d), a, b, x, s, t) }
    function hh(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number { return cm(b ^ c ^ d, a, b, x, s, t) }
    function ii(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number { return cm(c ^ (b | ~d), a, b, x, s, t) }
    // Use UTF-8 bytes for proper handling of Chinese characters
    const utf8 = utils.utf8.toBytes(s);
    const q: number[] = []; for (let i = 0; i < utf8.length; i++) q.push(utf8[i]);
    const n = q.length, t = n % 64, p = t < 56 ? 56 - t : 120 - t;
    q.push(128); for (let i = 0; i < p - 1; i++) q.push(0);
    const bl = n * 8; for (let i = 0; i < 4; i++) q.push((bl >>> (i * 8)) & 0xff);
    let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
    for (let i = 0; i < q.length; i += 64) {
      const w: number[] = []; for (let j = 0; j < 16; j++) w[j] = q[i + j * 4] | (q[i + j * 4 + 1] << 8) | (q[i + j * 4 + 2] << 16) | (q[i + j * 4 + 3] << 24);
      let aa = a, bb = b, cc = c, dd = d;
      a = ff(a,b,c,d,w[0],7,0xd76aa478);d=ff(d,a,b,c,w[1],12,0xe8c7b756);c=ff(c,d,a,b,w[2],17,0x242070db);b=ff(b,c,d,a,w[3],22,0xc1bdceee);
      a = ff(a,b,c,d,w[4],7,0xf57c0faf);d=ff(d,a,b,c,w[5],12,0x4787c62a);c=ff(c,d,a,b,w[6],17,0xa8304613);b=ff(b,c,d,a,w[7],22,0xfd469501);
      a = ff(a,b,c,d,w[8],7,0x698098d8);d=ff(d,a,b,c,w[9],12,0x8b44f7af);c=ff(c,d,a,b,w[10],17,0xffff5bb1);b=ff(b,c,d,a,w[11],22,0x895cd7be);
      a = ff(a,b,c,d,w[12],7,0x6b901122);d=ff(d,a,b,c,w[13],12,0xfd987193);c=ff(c,d,a,b,w[14],17,0xa679438e);b=ff(b,c,d,a,w[15],22,0x49b40821);
      a = gg(a,b,c,d,w[1],5,0xf61e2562);d=gg(d,a,b,c,w[6],9,0xc040b340);c=gg(c,d,a,b,w[11],14,0x265e5a51);b=gg(b,c,d,a,w[0],20,0xe9b6c7aa);
      a = gg(a,b,c,d,w[5],5,0xd62f105d);d=gg(d,a,b,c,w[10],9,0x02441453);c=gg(c,d,a,b,w[15],14,0xd8a1e681);b=gg(b,c,d,a,w[4],20,0xe7d3fbc8);
      a = gg(a,b,c,d,w[9],5,0x21e1cde6);d=gg(d,a,b,c,w[14],9,0xc33707d6);c=gg(c,d,a,b,w[3],14,0xf4d50d87);b=gg(b,c,d,a,w[8],20,0x455a14ed);
      a = gg(a,b,c,d,w[13],5,0xa9e3e905);d=gg(d,a,b,c,w[2],9,0xfcefa3f8);c=gg(c,d,a,b,w[7],14,0x676f02d9);b=gg(b,c,d,a,w[12],20,0x8d2a4c8a);
      a = hh(a,b,c,d,w[5],4,0xfffa3942);d=hh(d,a,b,c,w[8],11,0x8771f681);c=hh(c,d,a,b,w[11],16,0x6d9d6122);b=hh(b,c,d,a,w[14],23,0xfde5380c);
      a = hh(a,b,c,d,w[1],4,0xa4beea44);d=hh(d,a,b,c,w[4],11,0x4bdecfa9);c=hh(c,d,a,b,w[7],16,0xf6bb4b60);b=hh(b,c,d,a,w[10],23,0xbebfbc70);
      a = hh(a,b,c,d,w[13],4,0x289b7ec6);d=hh(d,a,b,c,w[0],11,0xeaa127fa);c=hh(c,d,a,b,w[3],16,0xd4ef3085);b=hh(b,c,d,a,w[6],23,0x04881d05);
      a = hh(a,b,c,d,w[9],4,0xd9d4d039);d=hh(d,a,b,c,w[12],11,0xe6db99e5);c=hh(c,d,a,b,w[15],16,0x1fa27cf8);b=hh(b,c,d,a,w[2],23,0xc4ac5665);
      a = ii(a,b,c,d,w[0],6,0xf4292244);d=ii(d,a,b,c,w[7],10,0x432aff97);c=ii(c,d,a,b,w[14],15,0xab9423a7);b=ii(b,c,d,a,w[5],21,0xfc93a039);
      a = ii(a,b,c,d,w[12],6,0x655b59c3);d=ii(d,a,b,c,w[3],10,0x8f0ccc92);c=ii(c,d,a,b,w[10],15,0xffeff47d);b=ii(b,c,d,a,w[1],21,0x85845dd1);
      a = ii(a,b,c,d,w[8],6,0x6fa87e4f);d=ii(d,a,b,c,w[15],10,0xfe2ce6e0);c=ii(c,d,a,b,w[6],15,0xa3014314);b=ii(b,c,d,a,w[13],21,0x4e0811a1);
      a = ii(a,b,c,d,w[4],6,0xf7537e82);d=ii(d,a,b,c,w[11],10,0xbd3af235);c=ii(c,d,a,b,w[2],15,0x2ad7d2bb);b=ii(b,c,d,a,w[9],21,0xeb86d391);
      a = (a + aa) | 0; b = (b + bb) | 0; c = (c + cc) | 0; d = (d + dd) | 0;
    }
    function toH(n: number): string { const h = ((n >>> 0) & 0xff).toString(16); return h.length < 2 ? '0' + h : h }
    return toH(a) + toH(a >>> 8) + toH(a >>> 16) + toH(a >>> 24) + toH(b) + toH(b >>> 8) + toH(b >>> 16) + toH(b >>> 24) + toH(c) + toH(c >>> 8) + toH(c >>> 16) + toH(c >>> 24) + toH(d) + toH(d >>> 8) + toH(d >>> 16) + toH(d >>> 24);
  }
  const digest = md5(message);
  const data = urlPath + '-36cd479b6b5-' + json + '-36cd479b6b5-' + digest;
  // AES-128-ECB via aes-js (proven implementation) with manual PKCS7 padding
  const keyBytes = utils.utf8.toBytes('e82ckenh8dichen8');
  const dataBytes = utils.utf8.toBytes(data);
  // PKCS7 pad manually
  const padLen = 16 - (dataBytes.length % 16);
  const padded = new Uint8Array(dataBytes.length + padLen);
  padded.set(dataBytes);
  for (let i = dataBytes.length; i < padded.length; i++) padded[i] = padLen;
  const ecb = new ModeOfOperation.ecb(keyBytes);
  const encrypted = ecb.encrypt(padded);
  return utils.hex.fromBytes(encrypted).toUpperCase();
}

// ---- 网易云音乐 ----
// 约定：网络/HTTP/解析失败 throw（计入熔断），响应合法但无结果返回 []
export async function searchNetease(keyword: string, apiUrl: string): Promise<SearchResult[]> {
  if (!apiUrl || !isHostnameAllowed(apiUrl)) return [];
  // eapi endpoint: use encryption
  if (apiUrl.indexOf('eapi') > -1) {
    const body = { s: keyword, type: 1, limit: 3, offset: 0, total: true };
    const params = eapiEncrypt('/api/cloudsearch/pc', body);
    const resp = await fetchWithRetry(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cookie': 'os=pc; appver=2.9.7; MUSIC_U=; __csrf=', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      body: 'params=' + encodeURIComponent(params),
    });
    const data = await resp.json();
    const songs = data?.result?.songs || [];
    return songs.map((s: any) => ({
      artist: s.ar?.[0]?.name || '',
      title: s.name || '',
      album: s.al?.name || '',
      cover_url: s.al?.picUrl ? s.al.picUrl + '?param=500y500' : undefined,
      sourceId: s.id ? String(s.id) : undefined,
      release_date: undefined,
      genre: s.t?.[0]?.name || '',
      year: s.publishTime ? String(new Date(s.publishTime).getFullYear()) : '',
      track: s.no ? String(s.no) : '',
      score: 0,
      source: 'netease',
    }));
  }
  // Legacy plain POST
  const resp = await fetchWithRetry(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Referer': 'https://music.163.com',
      'User-Agent': 'Mozilla/5.0',
    },
    body: 's=' + encodeURIComponent(keyword) + '&type=1&limit=3',
  });

  const data = await resp.json();
  const songs = data?.result?.songs || [];
  return songs.map((s: any) => ({
    artist: s.ar?.[0]?.name || '',
    title: s.name || '',
    album: s.al?.name || '',
    cover_url: s.al?.picUrl ? s.al.picUrl + '?param=500y500' : undefined,
    sourceId: s.id ? String(s.id) : undefined,
    release_date: undefined,
    genre: s.t?.[0]?.name || '',
    year: s.publishTime ? String(new Date(s.publishTime).getFullYear()) : '',
    track: s.no ? String(s.no) : '',
    score: 0,
    source: 'netease',
  }));
}

// ---- QQ 音乐 ----
export async function searchQQMusic(keyword: string, apiUrl: string): Promise<SearchResult[]> {
  if (!apiUrl || !isHostnameAllowed(apiUrl)) throw new Error('QQ音乐 API 地址不可用');
  return searchQQ(keyword, apiUrl, (url, init) => fetchWithRetry(url, {
    ...init, headers: { ...init?.headers, 'X-Fetch-Timeout-Ms': '5000' },
  }, 1));
}

// ---- 酷狗音乐 ----
export async function searchKuGou(keyword: string, apiUrl: string): Promise<SearchResult[]> {
  if (!apiUrl || !isHostnameAllowed(apiUrl)) return [];
  const resp = await fetchWithRetry(
    `${apiUrl}?keyword=${encodeURIComponent(keyword)}&page=1&pagesize=3`,
    { headers: { 'User-Agent': 'Mozilla/5.0' } }
  );

  const data = await resp.json();
  const songs = data?.data?.lists || [];
  return songs.map((s: any) => ({
    artist: s.SingerName || '',
    title: s.SongName || '',
    album: s.AlbumName || '',
    // 先替换 {size} 占位符，再压缩重复斜杠（保护 :// 协议头）
    cover_url: s.AlbumImg ? s.AlbumImg.replace(/\{size\}/g, '400').replace(/([^:])\/{2,}/g, '$1/') : undefined,
    sourceId: s.Hash || s.FileHash || undefined,
    release_date: undefined,
    genre: '',
    year: '', // Chapter is not a release year.
    track: s.FileSort ? String(s.FileSort) : '',
    score: 0,
    source: 'kugou',
  }));
}


// ---- 咪咕音乐（v1 API）----
export async function searchMiGu(keyword: string): Promise<SearchResult[]> {
  const searchSwitch = JSON.stringify({ song: 1, album: 0, singer: 0, tagSong: 1, mvSong: 0, bestShow: 1 });
  const qs = `text=${encodeURIComponent(keyword)}&pageNo=1&pageSize=10&isCopyright=1&sort=1&searchSwitch=${encodeURIComponent(searchSwitch)}`;
  const resp = await fetchWithRetry(
    `https://c.musicapp.migu.cn/v1.0/content/search_all.do?${qs}`,
    {
      headers: {
        'ua': 'Android_migu',
        'version': '7.0.0',
        'channel': '014021I',
        'User-Agent': 'MIGU/7.0.0 (Android 12)',
        'Referer': 'https://music.migu.cn/',
      },
    }
  );

  const body = await resp.json();

  const songs = body?.songResultData?.result || [];
  return songs.map((s: any) => ({
    artist: (s.singers || []).map((si: any) => si.name).join(',') || '',
    title: s.name || '',
    album: (s.albums || []).map((a: any) => a.name).join(',') || s.album || '',
    cover_url: s.imgItems?.[s.imgItems.length - 1]?.img
      ? (/^https?:\/\//i.test(s.imgItems[s.imgItems.length - 1].img) ? s.imgItems[s.imgItems.length - 1].img
        : `https:${s.imgItems[s.imgItems.length - 1].img.startsWith('//') ? '' : '//d.musicapp.migu.cn'}${s.imgItems[s.imgItems.length - 1].img}`)
      : undefined,
    sourceId: s.contentId ? String(s.contentId) : undefined,
    release_date: undefined,
    genre: s.tagNames || '',
    year: '', // copyright is an availability flag, not a release year.
    track: '', // songId is a service ID, not the album track number.
    score: 0,
    source: 'migu',
  }));
}

// ---- 酷我音乐（v2 API）----
export async function searchKuWo(keyword: string): Promise<SearchResult[]> {
  const url = `https://kuwo.cn/search/searchMusicBykeyWord?vipver=1&client=kt&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&mobi=1&issubtitle=1&show_copyright_off=1&pn=0&rn=10&all=${encodeURIComponent(keyword)}`;
  const resp = await fetchWithRetry(url, {
    headers: {
      'Referer': 'https://kuwo.cn/',
      'User-Agent': 'Mozilla/5.0',
    },
  });

  const data = await resp.json();
  const songs = data?.abslist || [];
  return songs.map((s: any) => ({
    artist: s.ARTIST || '',
    title: s.NAME || '',
    album: s.ALBUM || '',
    cover_url: s.hts_MVPIC || (s.web_albumpic_short ? `https://img1.kuwo.cn/star/albumcover/${s.web_albumpic_short}` : undefined),
    sourceId: s.MUSICRID ? String(s.MUSICRID) : undefined,
    release_date: undefined,
    genre: s.GENRE || '',
    year: s.YEAR || '',
    track: s.track_number || '',
    score: 0,
    source: 'kuwo',
  }));
}

// ============================================================
// 广告过滤
// ============================================================

/** 常见歌词广告模式 */
const AD_PATTERNS = [
  // 下载链接
  /https?:\/\/[^\s]+/i,
  // QQ群/微信群
  /(?:QQ群|qq群|微信群|wx群|加群|群号)[：:\s]*\d+/i,
  // 联系方式
  /(?:微信|wx|QQ|qq)[：:\s]*\S+/i,
  // 版权声明（过长的）
  /(?:版权所有|copyright|©|\(c\)).{20,}/i,
  // 网站推广
  /(?:更多歌词|歌词下载|完整歌词|歌词来源|lyrics?\s*(?:from|by|source))[：:\s]*\S+/i,
  // 插件/APP推广
  /(?:下载|安装|使用)\s*(?:本|此)?(?:插件|软件|APP|app|应用)/i,
];

/** 自定义广告关键词（用户配置） */
let customAdKeywords: string[] = [];

export function setCustomAdKeywords(keywords: string[]): void {
  customAdKeywords = keywords.filter(k => k.trim().length > 0);
}

/** 清理歌词中的广告内容 */
export function filterLyricsAds(lyrics: string): string {
  if (!lyrics) return lyrics;

  const lines = lyrics.split('\n');
  const filtered: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();

    // 保留 LRC 时间戳元信息（如 [ar:...] [ti:...] [by:...]）
    if (/^\[([a-z]+):.*\]$/i.test(trimmed)) {
      filtered.push(line);
      continue;
    }

    // 跳过空行
    if (!trimmed) {
      filtered.push(line);
      continue;
    }

    // 检查内置广告模式
    let isAd = false;
    for (const pattern of AD_PATTERNS) {
      if (pattern.test(trimmed)) {
        isAd = true;
        break;
      }
    }

    // 检查自定义广告关键词
    if (!isAd && customAdKeywords.length > 0) {
      const lower = trimmed.toLowerCase();
      for (const kw of customAdKeywords) {
        if (lower.includes(kw.toLowerCase())) {
          isAd = true;
          break;
        }
      }
    }

    if (!isAd) {
      filtered.push(line);
    }
  }

  return filtered.join('\n');
}

// ============================================================
// 歌词下载
// ============================================================

/** 双语 LRC 合并：按时间戳对齐原文和翻译 */
function mergeBilingualLrc(original: string, translated: string): string {
  const origMap = new Map<string, string>();
  const origLines: string[] = [];
  for (const line of original.split('\n')) {
    const m = line.match(/^(\[\d+:\d+\.\d+\])(.*)$/);
    if (m) { origMap.set(m[1], m[2]); origLines.push(m[1]); }
  }
  const tlMap = new Map<string, string>();
  for (const line of translated.split('\n')) {
    const m = line.match(/^(\[\d+:\d+\.\d+\])(.*)$/);
    if (m && m[2].trim()) tlMap.set(m[1], m[2]);
  }
  // 合并：原文行后紧跟翻译行（如有）
  const merged: string[] = [];
  for (const ts of origLines) {
    merged.push(ts + (origMap.get(ts) || ''));
    const tl = tlMap.get(ts);
    if (tl) merged.push(ts + tl);
  }
  return merged.join('\n');
}

/** 网易云歌词（支持双语合并） */
async function fetchLyricsNetease(songId: string): Promise<string> {
  try {
    const resp = await fetch(
      `https://music.163.com/api/song/lyric?id=${songId}&lv=1&tv=1`,
      {
        headers: {
          'Referer': 'https://music.163.com',
          'User-Agent': 'Mozilla/5.0',
        },
      }
    );
    if (!resp.ok) return '';
    const data = await resp.json();
    const lrc = data?.lrc?.lyric || '';
    const tlrc = data?.tlyric?.lyric || '';
    if (!lrc) return tlrc;
    if (!tlrc) return lrc;
    // 双语合并：按时间戳对齐原文和翻译
    return mergeBilingualLrc(lrc, tlrc);
  } catch {
    return '';
  }
}

/** QQ 音乐歌词 */
async function fetchLyricsQQ(songmid: string): Promise<string> {
  try {
    const resp = await fetch(
      `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${songmid}&format=json&nobase64=1`,
      {
        headers: {
          'Referer': 'https://y.qq.com',
          'User-Agent': 'Mozilla/5.0',
        },
      }
    );
    if (!resp.ok) return '';
    const data = await resp.json();
    return data?.lyric || '';
  } catch {
    return '';
  }
}

/** 酷狗歌词（需要 hash + album_id） */
async function fetchLyricsKuGou(hash: string, albumId?: string): Promise<string> {
  try {
    const aid = albumId || '';
    const resp = await fetch(
      `https://lyrics.kugou.com/download?ver=1&client=pc&hash=${hash}&album_id=${aid}&fmt=lrc`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } }
    );
    if (!resp.ok) return '';
    const data = await resp.json();
    // 酷狗歌词接口返回 {content: "base64(lrc)", ...}
    if (data?.content) {
      try {
        return utf8Decode(atob(data.content));
      } catch {
        return '';
      }
    }
    return '';
  } catch {
    return '';
  }
}

/** 根据搜索结果拉歌词 */
async function fetchLyricsForResult(r: SearchResult, onDiagnostic?: (reason: string) => void): Promise<string> {
  if (!r.sourceId) return '';
  let lyrics = '';
  switch (r.source) {
    case 'netease':
      lyrics = await fetchLyricsNetease(r.sourceId); break;
    case 'qqmusic':
      lyrics = await fetchLyricsQQ(r.sourceId); break;
    case 'kugou':
      lyrics = await fetchLyricsKuGou(r.sourceId); break;
    default:
      return '';
  }
  if (lyrics && !lyricsIdentityMatches(lyrics, r)) {
    songloft.log.warn(`[enrich] 丢弃歌词：${r.source} 的歌词标题或歌手与候选不符`);
    onDiagnostic?.('歌词补充：来源返回的歌词标题或歌手与候选不符，已丢弃');
    return '';
  }
  return lyrics;
}

// ============================================================
// AcoustID 命中后用国内源富化封面 + 歌词
// ============================================================

export interface EnrichResult {
  cover_url?: string;
  lyrics?: string;
  genre?: string;
  year?: string;
  track?: string;
  source?: string;
}

/**
 * 用 AcoustID 匹配到的 artist+title 去已启用的国内源搜索，
 * 对返回结果评分，取最高分的封面 URL 和歌词。
 */
export async function enrichFromChineseSources(
  artist: string,
  title: string,
  candidate: { artist: string; title: string },
  cfg: ScraperConfig,
  onDiagnostic?: (reason: string) => void,
  options?: { skipLyrics?: boolean }
): Promise<EnrichResult> {
  songloft.log.info(`[enrich] 开始 enrichment: ${artist} - ${title}`);
  const keyword = `${artist} ${title}`.trim();
  if (!keyword) return {};

  const allResults: SearchResult[] = [];

  // 并发去国内源搜索（与文本兜底一致的五源并发），统一走熔断器
  const searchWithScoring = async (fn: (kw: string, url: string) => Promise<SearchResult[]>, url: string, sourceName: string) => {
    if (circuitIsOpen(sourceName)) {
      songloft.log.info(`[enrich] ${sourceName} 熔断中，跳过`);
      return;
    }
    try {
      await rateLimitWait(sourceName);
      const results = await fn(keyword, url);
      circuitSuccess(sourceName);
      for (const r of results) {
        r.score = scoreMatch(candidate, r);
      }
      if (results.length > 0) {
        songloft.log.info(`[enrich] ${sourceName} 返回 ${results.length} 条`);
      }
      allResults.push(...results);
    } catch (e: any) {
      circuitFailure(sourceName);
      songloft.log.warn(`[enrich] ${sourceName} 搜索异常: ${e.message || e}`);
    }
  };

  const enrichTasks: Promise<void>[] = [];
  if (cfg.enable_netease && cfg.netease_api_url) {
    enrichTasks.push(searchWithScoring(searchNetease, cfg.netease_api_url, 'netease'));
  }
  if (cfg.enable_qqmusic && cfg.qqmusic_api_url) {
    enrichTasks.push(searchWithScoring(searchQQMusic, cfg.qqmusic_api_url, 'qqmusic'));
  }
  if (cfg.enable_kugou && cfg.kugou_api_url) {
    enrichTasks.push(searchWithScoring(searchKuGou, cfg.kugou_api_url, 'kugou'));
  }
  // 咪咕和酷我无需 URL，按开关启用
  if (cfg.enable_migu) {
    enrichTasks.push(searchWithScoring((kw, _url) => searchMiGu(kw), '-', 'migu'));
  }
  if (cfg.enable_kuwo) {
    enrichTasks.push(searchWithScoring((kw, _url) => searchKuWo(kw), '-', 'kuwo'));
  }

  await Promise.allSettled(enrichTasks);

  // Search providers may match an album name rather than the track. Scores
  // and a matching performer alone cannot authorize unrelated enrichments.
  const matchingResults = allResults.filter(result => sameLyricSong(candidate, result));

  // 选最高分
  let best: SearchResult | null = null;
  let bestScore = -1;
  for (const r of matchingResults) {
    if (r.score > bestScore) {
      bestScore = r.score;
      best = r;
    }
  }

  if (!best) {
    onDiagnostic?.(allResults.length ? '歌词补充：没有歌名、歌手均一致的候选，未采用其他歌曲的歌词' : '歌词补充：来源没有返回可用候选');
    songloft.log.info('[enrich] 国内源无匹配，封面/歌词留空');
    return {};
  }

  songloft.log.info(`[enrich] 选用 ${best.source} (${bestScore.toFixed(2)}) | genre=${best.genre||''} year=${best.year||''} track=${best.track||''}`);

  // 如果最佳结果没有封面，从其他结果中找有封面的
  let coverUrl = best.cover_url;
  if (!coverUrl) {
    for (const r of matchingResults) {
      if (r.cover_url) {
        coverUrl = r.cover_url;
        songloft.log.info(`[enrich] 最佳结果无封面，fallback 到 ${r.source} 的封面`);
        break;
      }
    }
  }

  // 拉歌词（多源兜底：最佳源失败时尝试其他有 sourceId 的源）；关闭歌词写入时不发起下载
  let lyrics = '';
  if (!options?.skipLyrics && best.sourceId) {
    try {
      lyrics = await fetchLyricsForResult(best, onDiagnostic);
      if (lyrics) {
        songloft.log.info(`[enrich] 歌词下载成功 (${best.source}, ${lyrics.length} 字)`);
      }
    } catch (e: any) {
      songloft.log.warn(`[enrich] 歌词下载失败 (${best.source}): ${e.message || e}`);
    }
  }
  // 多源兜底
  if (!options?.skipLyrics && !lyrics) {
    for (const r of matchingResults) {
      if (r.source === best.source || !r.sourceId) continue;
      try {
        lyrics = await fetchLyricsForResult(r, onDiagnostic);
        if (lyrics) {
          songloft.log.info(`[enrich] 歌词兜底成功 (${r.source}, ${lyrics.length} 字)`);
          break;
        }
      } catch { /* ignore */ }
    }
  }

  // 广告过滤
  if (cfg.enable_ad_filter && lyrics) {
    if (cfg.ad_filter_keywords) {
      setCustomAdKeywords(cfg.ad_filter_keywords.split(',').map(k => k.trim()));
    }
    lyrics = filterLyricsAds(lyrics);
  }

  return {
    cover_url: coverUrl,
    lyrics,
    genre: best.genre || '',
    year: best.year || '',
    track: best.track || '',
    source: best.source,
  };
}

export { extractCandidate, extractCandidates } from './candidates';

// ---- 从配置读取/保存 ----
const CONFIG_KEY = 'scraper_config';

export async function loadConfig(): Promise<ScraperConfig> {
  let cfg: ScraperConfig = { ...DEFAULT_CONFIG };
  try {
    const raw = await songloft.storage.get(CONFIG_KEY);
    if (raw && typeof raw === 'object') {
      cfg = { ...DEFAULT_CONFIG, ...raw };
    } else if (raw && typeof raw === 'string') {
      cfg = { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
    }
  } catch { /* ignore */ }
  // 所有刮削路径都经过 loadConfig，在此注入评分权重（唯一必经点）
  setScoreWeights(cfg.title_weight, cfg.artist_weight);
  return cfg;
}
export async function saveConfig(config: ScraperConfig): Promise<void> {
  await songloft.storage.set(CONFIG_KEY, JSON.stringify(config));
}
