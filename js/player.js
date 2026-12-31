/* =========================================================
   音乐站交互脚本
   曲目模型：本地曲目 + 在线曲目（酷我/网易/QQ）
   播放模型：「当前曲目」+「播放上下文队列」，队列决定上一首/下一首怎么走
   模块顺序：工具 → DOM → 状态 → 数据加载 → 渲染 → 在线搜歌
            → 播放控制 → 收藏 → 进度音量 → 频谱 → 键盘
            → 波纹 → 背景粒子 → 初始化
   ========================================================= */

/* ---------- 1. 配置与工具 ---------- */
const LOCAL_PLAYLIST_URL = '/playlist.json';
const ONLINE_PLAYLIST_URL = '/online-playlist.json';
const FAV_REMOTE_URL = '/favorites.json';   // 仓库里的收藏，跨设备同步用
const FAV_KEY = 'music-favs-v2';       // 存的是曲目的稳定 key（local|标题 / online|id）
const FAV_KEY_OLD = 'music-favs-v1';   // 老版本只存标题，用于迁移
const FAV_REMOVED_KEY = 'music-favs-removed'; // 本机取消过的收藏，合并云端时要减掉
const FAV_DIRTY_KEY = 'music-favs-dirty';     // 收藏改过但还没提交
const ONLINE_OVERLAY_KEY = 'music-online-v1';  // 本机新增、还没写进仓库的在线歌
const ONLINE_REMOVED_KEY = 'music-online-removed'; // 本机从仓库歌单里删掉的 id，提交时一并剔除
const LAST_TAB_KEY = 'music-last-tab';         // 上次停在哪个列表，下次打开还停那儿
const HISTORY_KEY = 'music-history';           // 听过的歌（最近的在最前）
const HISTORY_MAX = 120;                       // 最多记多少首
const VOLUME_KEY = 'music-volume';              // 上次的音量
const MUTED_KEY = 'music-muted';                // 上次是否静音
const LAST_TRACK_KEY = 'music-last-track';      // 上次听的那首，刷新后接着显示

// 构建号：从 <script src="/js/player.js?v=..."> 里取，方便在控制台确认线上跑的是哪一版
const BUILD = (function () {
  try {
    const s = document.currentScript && document.currentScript.src;
    const m = s && s.match(/[?&]v=([\w.-]+)/);
    return m ? m[1] : 'dev';
  } catch (e) {
    return 'dev';
  }
})();

// 系统媒体控制句柄（浏览器不支持时为 null）
const mediaSession = navigator.mediaSession || null;

const SOURCE_NAME = { kuwo: '酷我', netease: '网易', qq: 'QQ' };

const $ = (id) => document.getElementById(id);

// 秒数转 3:07
function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}

// 防止歌名里的特殊字符破坏结构
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------- 2. DOM ---------- */
const audio = $('audio');

const searchInput = $('search-input');
const searchBtn = $('search-btn');
const searchList = $('search-list');
const searchStatus = $('search-status');
const searchCount = $('search-count');

const playlistList = $('playlist-list');
const playlistInfo = $('playlist-info');
const playlistTip = $('playlist-tip');
const listFilter = $('list-filter');
const playlistTools = $('playlist-tools');
const syncTip = $('sync-tip');
const exportBtn = $('export-btn');
const revertBtn = $('revert-btn');

const coverImg = $('cover-img');
const trackTitle = $('track-title');
const trackArtist = $('track-artist');
const trackPosPill = $('track-pos-pill');
const trackFormatPill = $('track-format-pill');
const trackStatePill = $('track-state-pill');

const btnPlay = $('play-btn');
const btnPrev = $('prev-btn');
const btnNext = $('next-btn');
const btnFav = $('fav-btn');
const btnRetry = $('retry-btn');
const btnDownload = $('download-btn');
const muteBtn = $('mute-btn');

const progressWrap = $('progress-wrap');
const progressBar = $('progress-bar');
const progressHandle = $('progress-handle');
const curTime = $('cur-time');
const durTime = $('dur-time');
const volume = $('volume');

const stageDiscLabel = $('stage-disc-label');
const stageNow = $('stage-now');
const stageEl = document.querySelector('.stage');
const lyricLayer = $('lyric-layer');
const lyricTrack = $('lyric-track');
const toastEl = $('toast');

/* ---------- 3. 状态 ---------- */
let LOCAL = [];        // 本地曲目
let REPO_ONLINE = [];  // 来自 online-playlist.json（已提交进仓库）
let MINE_ONLINE = [];  // 本机新增，仅存在 localStorage
let ONLINE = [];       // 上面两者合并后的在线歌单

let searchResults = []; // 上一次搜索结果（也是试听的播放上下文）

let current = null;    // 当前曲目对象
let queue = [];        // 播放上下文队列
let qIndex = -1;       // 当前曲目在队列里的下标
let mode = 'list';     // list | single | shuffle
let tab = 'fav';       // local | online | fav（默认停在收藏，进站就能看到喜欢的歌）
let onlineRemoved = new Set(); // 本机从仓库在线歌单里删掉、还没提交的 id
let HISTORY = [];       // 听过的歌，最近的在前
let localLoadError = ''; // 本地歌单加载失败的原因（用来判断是不是登录过期）
let filterText = '';   // 右栏筛选框
let isPlaying = false;
let playRequested = false; // 用户是否点过播放（用来区分"预取失败"和"真有歌放不出来"）
let loadFailed = false;    // 当前这首是否加载失败（避免被"待播放"覆盖状态标签）

/* ---------- 4. 曲目规范化 ---------- */

// 本地歌 → 统一曲目对象
function toLocalTrack(song, i) {
  return {
    kind: 'local',
    id: song.id || '',                    // 歌单里的编号，用来找同名本地歌词（lyrics/021.lrc）
    key: 'local|' + (song.title || i),
    title: song.title || '未知歌曲',
    artist: song.artist || '未知歌手',
    src: song.src,
    cover: song.cover || '',
    format: (String(song.src || '').split('.').pop() || '').toUpperCase()
  };
}

// 在线歌（仓库条目 / 本机条目 / 搜索结果）→ 统一曲目对象
function toOnlineTrack(item) {
  return {
    kind: 'online',
    key: 'online|' + item.id,
    id: item.id,
    source: item.source,
    sourceName: SOURCE_NAME[item.source] || item.source,
    kw: item.kw || '',
    n: item.n || 1,
    br: item.br === 0 ? 0 : 1,
    rid: item.rid || null,
    title: item.title || '未知歌曲',
    artist: item.artist || '未知歌手',
    album: item.album || '',
    duration: item.duration || null,
    cover: item.cover || '',
    quality: item.quality || '',
    addedAt: item.addedAt || null,
    localOnly: !!item.localOnly
  };
}

// 曲目 → 实际播放地址（在线歌走自己的函数层换链 + 代理）
function streamUrl(t) {
  if (!t) return '';
  if (t.kind === 'local') return t.src;

  const q = new URLSearchParams();
  q.set('source', t.source);
  if (t.kw) q.set('kw', t.kw);
  q.set('n', String(t.n || 1));
  q.set('br', String(t.br ? 1 : 0));
  if (t.rid) q.set('id', String(t.rid));
  return '/api/stream?' + q.toString();
}

// 导出成仓库文件时只留需要的字段
function toExportItem(t) {
  return {
    id: t.id,
    source: t.source,
    kw: t.kw,
    n: t.n,
    br: t.br,
    rid: t.rid,
    title: t.title,
    artist: t.artist,
    album: t.album,
    duration: t.duration,
    cover: t.cover,
    quality: t.quality,
    addedAt: t.addedAt || null
  };
}

/* ---------- 5. 收藏 ---------- */
let favs = new Set();
let favsRemoved = new Set();   // 本机取消过的 key，合并云端时减掉，避免"取消又被拉回来"
let favsDirty = false;         // 收藏改过、还没写进仓库

function loadFavs() {
  try {
    const raw = localStorage.getItem(FAV_KEY);
    if (raw) {
      favs = new Set(JSON.parse(raw));
    } else {
      // 从老版本迁移：老版本存的是标题数组
      const old = JSON.parse(localStorage.getItem(FAV_KEY_OLD) || '[]');
      favs = new Set(old.map((title) => 'local|' + title));
      localStorage.setItem(FAV_KEY, JSON.stringify([...favs]));
    }

    favsRemoved = new Set(JSON.parse(localStorage.getItem(FAV_REMOVED_KEY) || '[]'));
    favsDirty = localStorage.getItem(FAV_DIRTY_KEY) === '1';
  } catch (e) {
    favs = new Set();
  }
}

function saveFavs() {
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify([...favs]));
    localStorage.setItem(FAV_REMOVED_KEY, JSON.stringify([...favsRemoved]));
    localStorage.setItem(FAV_DIRTY_KEY, favsDirty ? '1' : '0');
  } catch (e) {}
}

// 把仓库里的 favorites.json 并进本机收藏（跨设备同步的关键一步）
async function loadRemoteFavs() {
  try {
    const res = await fetch(FAV_REMOTE_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return favs;
    const data = await res.json();
    const remote = Array.isArray(data) ? data : (Array.isArray(data && data.keys) ? data.keys : []);

    let added = 0;
    remote.forEach((key) => {
      if (typeof key !== 'string' || !key) return;
      if (favsRemoved.has(key)) return;   // 本机明确取消过的不再同步回来
      if (!favs.has(key)) {
        favs.add(key);
        added++;
      }
    });

    if (added) {
      saveFavs();
      paintFavBtn();
      renderPlaylist();
      highlightCurrent();
    }
    return favs;
  } catch (e) {
    return favs;
  }
}

// 撤销：放弃本机还没提交的收藏改动，完全回到仓库里那一份
// （误点了取消收藏、或者批量改乱了，点一下就能退回来）
async function revertFavs() {
  if (!favsDirty) {
    toast('现在没有未提交的改动');
    return;
  }

  favsDirty = false;
  favsRemoved = new Set();
  favs = new Set();
  saveFavs();

  await loadRemoteFavs();
  paintFavBtn();
  renderPlaylist();
  highlightCurrent();
  toast('已还原成仓库里的收藏');
}

/* ---------- 6. 数据加载 ---------- */

function loadLocalPlaylist() {
  return fetch(LOCAL_PLAYLIST_URL, { cache: 'no-store' })
    .then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then((data) => {
      LOCAL = (Array.isArray(data) ? data : []).map(toLocalTrack);
      localLoadError = '';
      return LOCAL;
    })
    .catch((err) => {
      // 本地歌单读不到时不要让整页崩掉：在线和收藏还能用，原因记下来给界面提示
      localLoadError = String((err && err.message) || err);
      LOCAL = [];
      return LOCAL;
    });
}

function loadOnlinePlaylist() {
  // 本机删掉、还没提交的条目，加载时先读出来
  try {
    const arr = JSON.parse(localStorage.getItem(ONLINE_REMOVED_KEY) || '[]');
    onlineRemoved = new Set(Array.isArray(arr) ? arr : []);
  } catch (e) {
    onlineRemoved = new Set();
  }

  // 仓库文件可能不存在（第一次用），不存在就当空歌单
  return fetch(ONLINE_PLAYLIST_URL + '?t=' + Date.now(), { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : []))
    .catch(() => [])
    .then((data) => {
      REPO_ONLINE = (Array.isArray(data) ? data : []).map((it) =>
        toOnlineTrack({ ...it, localOnly: false })
      );

      try {
        MINE_ONLINE = (JSON.parse(localStorage.getItem(ONLINE_OVERLAY_KEY) || '[]'))
          .map((it) => toOnlineTrack({ ...it, localOnly: true }));
      } catch (e) {
        MINE_ONLINE = [];
      }

      const seen = new Set();
      ONLINE = [];
      REPO_ONLINE.concat(MINE_ONLINE).forEach((t) => {
        if (seen.has(t.id)) return;
        // 本机删掉但还没提交的歌，先不显示；提交后仓库里也就没有了
        if (onlineRemoved.has(t.id)) return;
        seen.add(t.id);
        ONLINE.push(t);
      });

      // 本机草稿如果已经写进仓库文件了（同 id），就把它从 localStorage 里清掉，
      // 免得右栏一直显示"仅存在本机"，也免得导出的 JSON 里出现重复条目
      const repoIds = new Set(REPO_ONLINE.map((t) => t.id));
      const deduped = MINE_ONLINE.filter((t) => !repoIds.has(t.id));
      if (deduped.length !== MINE_ONLINE.length) {
        MINE_ONLINE = deduped;
        saveMineOnline();
      }

      return ONLINE;
    });
}

function saveMineOnline() {
  try {
    localStorage.setItem(
      ONLINE_OVERLAY_KEY,
      JSON.stringify(MINE_ONLINE.filter((t) => t.localOnly).map(toExportItem))
    );
  } catch (e) {}
}

// 记录本机删掉的仓库条目 id（提交时从 online-playlist.json 里剔除）
function saveOnlineRemoved() {
  try {
    localStorage.setItem(ONLINE_REMOVED_KEY, JSON.stringify([...onlineRemoved]));
  } catch (e) {}
}

/* ---------- 2b. 听过 ---------- */

function loadHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    HISTORY = Array.isArray(arr) ? arr.filter((t) => t && t.key) : [];
  } catch (e) {
    HISTORY = [];
  }
  return HISTORY;
}

function saveHistory() {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(HISTORY.slice(0, HISTORY_MAX)));
  } catch (e) {}
}

// 真正开播时记一笔：已有的挪到最前，没了的截掉
function pushHistory(track) {
  if (!track || !track.key) return;
  const rec = { ...track, playedAt: new Date().toISOString() };
  delete rec.localOnly;
  HISTORY = [rec].concat(HISTORY.filter((t) => t.key !== track.key)).slice(0, HISTORY_MAX);
  saveHistory();
}

function removeHistory(key) {
  HISTORY = HISTORY.filter((t) => t.key !== key);
  saveHistory();
  renderPlaylist();
  toast('已从听过里删掉');
}

/* ---------- 7. 渲染 ---------- */

// 判断是不是"没有真实封面"
function isDefaultCover(src) {
  if (!src) return true;
  return /\/default\.(jpg|png|jpeg|webp)$/i.test(src);
}

// 封面：有真图就显示，否则用渐变唱片占位；同时给舞台唱片贴上同一张图
function paintCover(track) {
  const useImg = track && !isDefaultCover(track.cover);
  coverImg.style.display = 'none';

  stageDiscLabel.style.backgroundImage = '';
  stageDiscLabel.textContent = '♪';

  if (!useImg) return;

  coverImg.onload = () => {
    coverImg.style.display = 'block';
    stageDiscLabel.textContent = '';
    stageDiscLabel.style.backgroundImage = 'url("' + track.cover + '")';
  };
  coverImg.onerror = () => {
    coverImg.style.display = 'none';
    stageDiscLabel.style.backgroundImage = '';
    stageDiscLabel.textContent = '♪';
  };
  coverImg.src = track.cover;
}

// 右栏当前 tab 的曲目数组（含筛选）
function listForTab(which) {
  let list;
  if (which === 'local') list = LOCAL;
  else if (which === 'online') list = ONLINE;
  else if (which === 'history') list = HISTORY;
  else list = LOCAL.concat(ONLINE).filter((t) => favs.has(t.key));

  const kw = filterText.trim().toLowerCase();
  if (kw) {
    list = list.filter(
      (t) =>
        (t.title || '').toLowerCase().includes(kw) ||
        (t.artist || '').toLowerCase().includes(kw)
    );
  }
  return list;
}

// 右栏播放列表
function renderPlaylist() {
  const list = listForTab(tab);

  const label = { local: '本地歌单', online: '在线歌单', fav: '我的收藏', history: '听过' }[tab];
  playlistInfo.textContent = label + ' · ' + list.length + ' 首';
  playlistTip.textContent =
    tab === 'online'
      ? '点 ＋ 存进歌单的歌在这里'
      : tab === 'history'
        ? '播放过的歌自动记在这里'
        : '点击任意一首播放';

  // "在线"和"收藏"都可能存在本机改动，两个 tab 都给同步入口
  playlistTools.hidden = !(tab === 'online' || tab === 'fav');
  exportBtn.style.display = tab === 'online' ? '' : 'none';
  // 收藏有未提交改动时，给一个"撤销"（放弃本机改动，回到仓库那份）
  if (revertBtn) revertBtn.hidden = !(tab === 'fav' && favsDirty);

  if (tab === 'online') {
    const mine = MINE_ONLINE.filter((t) => t.localOnly).length;
    const gone = onlineRemoved.size;
    const bits = [];
    if (mine) bits.push(mine + ' 条仅存在本机');
    if (gone) bits.push(gone + ' 首待从仓库删除');
    syncTip.textContent = bits.length ? bits.join('，') + '，提交后生效' : '全部来自仓库文件';
  } else if (tab === 'fav') {
    syncTip.textContent = favsDirty
      ? favs.size + ' 首 · 有改动还没提交'
      : favs.size + ' 首 · 已和仓库一致';
  }

  // tab 上的小圆点：表示这个列表里还有没同步到仓库的改动
  document.querySelectorAll('.tab').forEach((el) => {
    const which = el.dataset.tab;
    let pending = false;
    if (which === 'online') pending = MINE_ONLINE.some((t) => t.localOnly) || onlineRemoved.size > 0;
    else if (which === 'fav') pending = favsDirty;
    el.classList.toggle('has-pending', pending);
  });

  if (!list.length) {
    const tips = {
      local: '本地歌单是空的<br><span class="tip-small">往 playlist.json 里加歌</span>',
      online: '在线歌单是空的<br><span class="tip-small">在左边搜歌，点 ＋ 加进来</span>',
      fav: '还没有收藏<br><span class="tip-small">点歌曲右侧的 ♡ 试试</span>',
      history: '还没有听过歌<br><span class="tip-small">播放过的歌会自动记在这里</span>'
    };
    playlistList.innerHTML = '<div class="empty-tip">' + tips[tab] + '</div>';
    return;
  }

  const frag = document.createDocumentFragment();

  list.forEach((t, i) => {
    const item = document.createElement('div');
    item.className =
      'track-item ripple-target' +
      (current && current.key === t.key ? ' playing' : '') +
      (t.kind === 'online' ? ' is-online' : '');
    item.dataset.key = t.key;

    const faved = favs.has(t.key);
    const sub = t.kind === 'online'
      ? escapeHtml(t.artist) + ' · ' + t.sourceName
      : escapeHtml(t.artist);

    const pending = t.kind === 'online' && t.localOnly
      ? '<span class="pending-dot" title="仅存在本机"></span>'
      : '';

    const del =
      tab === 'history'
        ? '<button class="btn btn-secondary btn-icon" data-act="hist-del" title="从听过里删掉">✕</button>'
        : t.kind === 'online'
          ? '<button class="btn btn-secondary btn-icon" data-act="del" title="' +
              (t.localOnly ? '从本机歌单移除' : '从在线歌单移除（提交后写回仓库）') +
            '">✕</button>'
          : '';

    item.innerHTML =
      '<span class="track-index">' + String(i + 1).padStart(2, '0') + '</span>' +
      '<span class="track-meta">' +
        '<span class="track-meta-title">' + escapeHtml(t.title) + '</span>' +
        '<span class="track-meta-sub">' + sub + '</span>' +
      '</span>' +
      '<span class="track-actions">' +
        pending + del +
        '<button class="btn btn-secondary btn-icon' + (faved ? ' btn-fav-active' : '') + '" data-act="fav">' +
          (faved ? '♥' : '♡') +
        '</button>' +
      '</span>';

    frag.appendChild(item);
  });

  playlistList.innerHTML = '';
  playlistList.appendChild(frag);
}

// 歌单读不到时，把原因和出路直接摆在列表里，而不是留一句"歌单是空的"
function showLoadErrorTip() {
  if (!localLoadError) return;
  if (LOCAL.length || ONLINE.length) return;

  const expired = /401|403/.test(localLoadError);

  // 一条都没有，停在哪个 tab 都一样空，切到"本地"把话说清楚
  tab = 'local';
  document.querySelectorAll('.tab').forEach((x) => {
    x.classList.toggle('active', x.dataset.tab === 'local');
  });
  renderPlaylist();

  const box = document.createElement('div');
  box.className = 'empty-tip load-error';
  box.innerHTML = expired
    ? '这台设备的访问凭证失效了，歌单取不到<br>' +
      '<span class="tip-small">重新输一次口令就恢复，收藏过的歌不会丢</span><br>' +
      '<a class="btn btn-primary btn-text small" href="/music?logout=1">重新验证</a>'
    : '歌单加载失败：' + escapeHtml(localLoadError) +
      '<br><span class="tip-small">检查 /playlist.json 是否能正常访问</span>';

  playlistList.innerHTML = '';
  playlistList.appendChild(box);

  trackTitle.textContent = expired ? '没能读到歌单' : '歌单加载失败';
  trackArtist.textContent = expired ? '访问凭证可能过期了，重新验证一次' : localLoadError;
}

// 左栏搜索结果：状态条 + 结果行一起重画（哪个源先回来就先显示）
// searchState: { 源名: { ok: null|true|false, count, error, items: [] } }
let searchState = {};
let searchToken = 0;

function paintSearchPanel() {
  const sources = Object.keys(searchState);
  searchList.innerHTML = '';

  // 还没搜过：给个引导
  if (!sources.length) {
    searchList.innerHTML =
      '<div class="empty-tip">输入关键词，搜外部平台的歌<br>' +
      '<span class="tip-small">酷我 / 网易 / QQ 一起搜，失败会自动标灰</span></div>';
    searchStatus.textContent = '输入关键词开始搜歌';
    searchCount.textContent = '0 首';
    return;
  }

  const pending = sources.filter((s) => searchState[s].ok === null).length;
  const failed = sources.filter((s) => searchState[s].ok === false).length;

  // 每个源一条状态
  const strip = document.createElement('div');
  strip.className = 'source-strip';

  sources.forEach((s) => {
    const st = searchState[s];
    const chip = document.createElement('span');
    chip.className = 'source-state ' + (st.ok === null ? 'pending' : st.ok ? 'ok' : 'fail');
    chip.dataset.source = s;
    chip.innerHTML =
      '<span class="source-dot" data-source="' + s + '"></span>' +
      escapeHtml(SOURCE_NAME[s] || s) +
      (st.ok === null ? ' …' : st.ok ? ' ' + st.count : ' ×');
    if (st.error) chip.title = '该源没有返回结果：' + st.error;
    strip.appendChild(chip);
  });

  searchList.appendChild(strip);

  // 结果按固定顺序拼，避免先回来的源把顺序打乱
  searchResults = ['kuwo', 'netease', 'qq']
    .filter((s) => searchState[s])
    .reduce((acc, s) => acc.concat(searchState[s].items), []);

  if (searchResults.length) {
    const frag = document.createDocumentFragment();

    searchResults.forEach((t, i) => {
      const item = document.createElement('div');
      item.className =
        'mini-item ripple-target' +
        (current && current.key === t.key ? ' playing' : '');
      item.dataset.index = i;

      item.innerHTML =
        '<span class="mini-text">' +
          '<span class="mini-title">' + escapeHtml(t.title) + '</span>' +
          '<span class="mini-artist">' +
            escapeHtml(t.artist) + ' · ' + t.sourceName +
            (t.quality ? ' · ' + escapeHtml(t.quality) : '') +
          '</span>' +
        '</span>' +
        '<span class="mini-actions">' +
          '<button class="btn btn-secondary btn-icon" data-act="preview" title="试听">▶</button>' +
          '<button class="btn btn-secondary btn-icon" data-act="add" title="加入在线歌单">＋</button>' +
        '</span>';

      frag.appendChild(item);
    });

    searchList.appendChild(frag);
  } else if (!pending) {
    const allFailed = sources.every((s) => searchState[s].ok === false);
    searchList.insertAdjacentHTML(
      'beforeend',
      allFailed
        ? '<div class="empty-tip">三个源都没有响应<br>' +
          '<span class="tip-small">本地预览没有 /api/search，部署到 Cloudflare 后才能用</span></div>'
        : '<div class="empty-tip">没有找到结果<br>' +
          '<span class="tip-small">换个关键词，或换个源试试</span></div>'
    );
  }

  searchCount.textContent = searchResults.length + ' 首';
  searchStatus.textContent = pending
    ? '搜索中…（' + (sources.length - pending) + '/' + sources.length + ' 个源已返回）'
    : (searchResults.length
        ? '找到 ' + searchResults.length + ' 首' + (failed ? '（' + failed + ' 个源失败）' : '')
        : '没有找到');
}

// 高亮当前曲目（两个列表同步）
function highlightCurrent() {
  [[playlistList, '.track-item'], [searchList, '.mini-item']].forEach(([box, sel]) => {
    box.querySelectorAll(sel).forEach((el) => {
      const key = el.dataset.key;
      const idx = el.dataset.index;
      const isCur = key
        ? !!(current && current.key === key)
        : !!(current && searchResults[Number(idx)] && searchResults[Number(idx)].key === current.key);
      el.classList.toggle('playing', isCur);
    });
  });
}

/* ---------- 8. 在线搜歌 ---------- */

function checkedSources() {
  return [...document.querySelectorAll('.source-box:checked')].map((b) => b.dataset.source);
}

function doSearch() {
  const q = searchInput.value.trim();
  if (!q) {
    toast('先输入歌名或歌手');
    searchInput.focus();
    return;
  }

  const sources = checkedSources();
  if (!sources.length) {
    toast('至少勾选一个音乐源');
    return;
  }

  // 每个源单独请求：谁先回来谁先上屏，不用等最慢的那个
  searchToken += 1;
  const myToken = searchToken;

  searchState = {};
  sources.forEach((s) => {
    searchState[s] = { ok: null, count: 0, error: null, items: [] };
  });
  paintSearchPanel();

  sources.forEach((source) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);

    fetch(
      '/api/search?q=' + encodeURIComponent(q) + '&sources=' + source + '&limit=10',
      { signal: ctrl.signal }
    )
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then((data) => {
        if (myToken !== searchToken) return;

        // 函数层会把"这个源挂了"写在 sources[0].ok 里，HTTP 仍然是 200
        const state = Array.isArray(data.sources) ? data.sources[0] : null;
        if (state && state.ok === false) {
          searchState[source] = {
            ok: false,
            count: 0,
            error: state.error || '没有返回结果',
            items: []
          };
          return;
        }

        const items = Array.isArray(data.items) ? data.items : [];
        searchState[source] = {
          ok: true,
          count: items.length,
          error: null,
          items: items.map(toOnlineTrack)
        };
      })
      .catch((err) => {
        if (myToken !== searchToken) return;
        searchState[source] = {
          ok: false,
          count: 0,
          error: String((err && err.message) || err),
          items: []
        };
      })
      .finally(() => {
        clearTimeout(timer);
        if (myToken !== searchToken) return;
        paintSearchPanel();
      });
  });
}

// 切换右栏 tab（点 tab 和加歌后自动跳转都走这里）
function switchTab(name) {
  tab = name;
  try {
    localStorage.setItem(LAST_TAB_KEY, name); // 下次打开还停在这个列表
  } catch (e) {}
  document.querySelectorAll('.tab').forEach((x) => {
    x.classList.toggle('active', x.dataset.tab === name);
  });
  renderPlaylist();
  highlightCurrent();
}

// 加入在线歌单（本机）
function addToOnline(track) {
  if (ONLINE.some((t) => t.id === track.id)) {
    toast('已经在在线歌单里了');
    return;
  }

  const entry = toOnlineTrack({
    ...toExportItem(track),
    addedAt: new Date().toISOString(),
    localOnly: true
  });

  MINE_ONLINE.push(entry);
  ONLINE.push(entry);
  saveMineOnline();

  // 直接跳到"在线"列表，把刚加的歌滚到眼前闪一下，省得以为没加进去
  switchTab('online');
  requestAnimationFrame(() => {
    const el = Array.prototype.find.call(
      playlistList.querySelectorAll('.track-item'),
      (node) => node.dataset.key === entry.key
    );
    if (!el) return;
    el.classList.add('just-added');
    el.scrollIntoView({ block: 'nearest' });
    setTimeout(() => el.classList.remove('just-added'), 1800);
  });

  $('total-count').textContent = LOCAL.length + ONLINE.length;
  toast('已加入在线歌单：' + entry.title);
}

// 删除在线条目（本机的直接删掉；来自仓库的记一笔，提交时从仓库文件里剔除）
function removeOnline(key) {
  const idx = ONLINE.findIndex((t) => t.key === key);
  if (idx < 0) return;

  const t = ONLINE[idx];
  ONLINE.splice(idx, 1);

  if (t.localOnly) {
    MINE_ONLINE = MINE_ONLINE.filter((x) => x.key !== key);
    saveMineOnline();
  } else {
    // 仓库里的歌：先在本机消失，提交后 online-playlist.json 里也就没有了
    REPO_ONLINE = REPO_ONLINE.filter((x) => x.id !== t.id);
    onlineRemoved.add(t.id);
    saveOnlineRemoved();
  }

  if (current && current.key === key) {
    current = null;
    audio.pause();
    audio.removeAttribute('src');
    setPlaying(false);
  }

  renderPlaylist();
  $('total-count').textContent = LOCAL.length + ONLINE.length;
  toast(t.localOnly ? '已从本机歌单移除' : '已移除，点「提交」写回仓库');
}

// 导出成 online-playlist.json
function exportOnlinePlaylist() {
  const all = REPO_ONLINE.concat(MINE_ONLINE.filter((t) => t.localOnly));
  const data = all.map(toExportItem);

  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8'
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'online-playlist.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);

  toast('已导出 ' + data.length + ' 条，替换仓库里的同名文件即可');
}

/* ---------- 8.5 直接提交到 GitHub ---------- */

const GH = {
  owner: 'LongAoXue',
  repo: 'xnncfu.github.io',
  path: 'online-playlist.json',
  favPath: 'favorites.json',
  branch: 'main'
};
const TOKEN_KEY = 'music-gh-token';   // 记住在本机
const TOKEN_MEM = 'music-gh-token-mem'; // 只在本标签页会话

function readToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_MEM) || '';
  } catch (e) {
    return '';
  }
}

function saveToken(token, remember) {
  try {
    if (remember) {
      localStorage.setItem(TOKEN_KEY, token);
      sessionStorage.removeItem(TOKEN_MEM);
    } else {
      localStorage.removeItem(TOKEN_KEY);
      sessionStorage.setItem(TOKEN_MEM, token);
    }
  } catch (e) {}
}

// 字符串 → base64（必须按 UTF-8 字节走，否则中文歌名会变成乱码提交上去）
function b64EncodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

function b64DecodeUtf8(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// GitHub API 统一入口：把 HTTP 状态码翻译成能看懂的提示
async function ghFetch(path, opts, token) {
  const res = await fetch('https://api.github.com' + path, {
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts && opts.headers ? opts.headers : {})
    }
  });

  if (res.ok) return res.status === 204 ? null : res.json();

  const map = {
    401: 'token 无效或已过期，去 GitHub 重新生成一个',
    403: 'token 权限不够（需要 Contents: Read and write）',
    404: 'token 看不到这个仓库，确认勾选了 xnncfu.github.io',
    409: '仓库刚被别处改过，再点一次提交即可',
    422: '提交内容被 GitHub 拒绝，打开控制台看详情'
  };
  let detail = '';
  try {
    const j = await res.json();
    detail = j && j.message ? j.message : '';
  } catch (e) {}

  throw new Error(map[res.status] || ('GitHub 返回 ' + res.status + (detail ? '：' + detail : '')));
}

// 和仓库里的最新版合并（按 id 去重），避免多设备同时加歌时互相覆盖
function mergeWithRemote(remoteList) {
  const seen = new Set();
  const merged = [];
  remoteList.concat(MINE_ONLINE.filter((t) => t.localOnly)).forEach((t) => {
    const id = t.id || t.key;
    if (seen.has(id)) return;
    seen.add(id);
    merged.push(t);
  });
  return merged;
}

async function commitOnlinePlaylist() {
  const token = readToken();
  if (!token) {
    openTokenModal();
    return;
  }

  const btn = $('commit-btn');
  btn.disabled = true;
  const label0 = btn.textContent;
  btn.textContent = '提交中…';

  const done = [];

  try {
    // 1) 在线歌单：有本机新增、或本机删过歌时才写，免得每次都做无意义的提交
    const mine = MINE_ONLINE.filter((t) => t.localOnly);
    if (mine.length || onlineRemoved.size) {
      const api = '/repos/' + GH.owner + '/' + GH.repo + '/contents/' + GH.path;

      // 先拿最新版本（同时拿到 sha，GitHub 更新文件必须带它）
      let remote = [];
      let sha = null;
      try {
        const info = await ghFetch(api + '?ref=' + GH.branch, {}, token);
        sha = info.sha;
        remote = JSON.parse(b64DecodeUtf8(info.content) || '[]');
        if (!Array.isArray(remote)) remote = [];
      } catch (e) {
        // 文件还不存在就是第一次提交，从这里继续
        if (!/看不到这个仓库|404/.test(String(e && e.message))) throw e;
      }

      // 本机删掉的歌，先从仓库那份里剔出去，再和本机新增的合并
      const kept = remote.filter((it) => !onlineRemoved.has(it && it.id));
      const removedCount = remote.length - kept.length;
      const merged = mergeWithRemote(kept);
      const data = merged.map(toExportItem);
      const body = {
        message: '在线歌单：提交 ' + data.length + ' 首（网页端一键提交）',
        content: b64EncodeUtf8(JSON.stringify(data, null, 2) + '\n'),
        branch: GH.branch
      };
      if (sha) body.sha = sha;

      await ghFetch(api, { method: 'PUT', body: JSON.stringify(body) }, token);

      // 本地立即对齐新状态：都算"仓库里的歌"，草稿和待删记录清空
      REPO_ONLINE = data.map((it) => toOnlineTrack({ ...it, localOnly: false }));
      MINE_ONLINE = [];
      onlineRemoved = new Set();
      saveMineOnline();
      saveOnlineRemoved();
      ONLINE = REPO_ONLINE.slice();
      done.push('在线歌单 ' + data.length + ' 首' + (removedCount ? '（删掉 ' + removedCount + ' 首）' : ''));
    }

    // 2) 收藏：改过就整份覆盖写回仓库，换设备打开时会自动并进来
    if (favsDirty) {
      const api2 = '/repos/' + GH.owner + '/' + GH.repo + '/contents/' + GH.favPath;
      let sha2 = null;
      try {
        const info = await ghFetch(api2 + '?ref=' + GH.branch, {}, token);
        sha2 = info.sha;
      } catch (e) {
        if (!/看不到这个仓库|404/.test(String(e && e.message))) throw e;
      }

      const keys = [...favs].sort();
      const body2 = {
        message: '收藏：同步 ' + keys.length + ' 首（网页端一键提交）',
        content: b64EncodeUtf8(JSON.stringify(keys, null, 2) + '\n'),
        branch: GH.branch
      };
      if (sha2) body2.sha = sha2;

      await ghFetch(api2, { method: 'PUT', body: JSON.stringify(body2) }, token);

      favsDirty = false;
      favsRemoved = new Set();
      saveFavs();
      done.push('收藏 ' + keys.length + ' 首');
    }

    renderPlaylist();
    $('total-count').textContent = LOCAL.length + ONLINE.length;

    // 提交完再从仓库拉一遍收藏：别的设备刚加进来的歌也会一并出现，不用刷新页面
    if (done.length) await loadRemoteFavs();

    if (!done.length) {
      toast('没有需要同步的改动');
    } else {
      toast('已同步到仓库：' + done.join('、') + '，约 1 分钟后全设备生效');
    }
  } catch (err) {
    toast('提交失败：' + String((err && err.message) || err));
  } finally {
    btn.disabled = false;
    btn.textContent = label0;
  }
}

function openTokenModal() {
  const modal = $('token-modal');
  modal.classList.add('show');
  const input = $('token-input');
  input.value = '';
  setTimeout(() => input.focus(), 60);
}

/* ---------- 9. 播放控制 ---------- */

// 点某首歌：把"它所在的那个列表"作为播放上下文
function playTrack(track, list) {
  if (!track) return;

  queue = Array.isArray(list) && list.length ? list.slice() : [track];
  qIndex = queue.findIndex((t) => t.key === track.key);
  if (qIndex < 0) {
    queue = [track];
    qIndex = 0;
  }

  loadTrack(track, true);
}

function loadTrack(track, autoplay) {
  if (!track) return;

  current = track;
  loadFailed = false;          // 换歌就清掉上一次的失败状态
  audio.src = streamUrl(track);

  // 失败后出现的「重试」在这里先收起来，等真出错再显示
  if (btnRetry) btnRetry.hidden = true;

  // 记一下"上次显示的那首"，刷新后接着显示它，而不是每次都跳回第一首
  try {
    localStorage.setItem(LAST_TRACK_KEY, track.key);
  } catch (e) {}

  trackTitle.textContent = track.title;
  trackArtist.textContent = track.artist;

  trackPosPill.textContent = '第 ' + (qIndex + 1) + ' / ' + queue.length + ' 首';

  // 换歌瞬间先把状态写成"加载中"，别让上一首的“加载失败/播放中”留在那儿误导人
  trackStatePill.textContent = autoplay ? '加载中' : '待播放';

  if (track.kind === 'online') {
    trackFormatPill.textContent = track.sourceName + (track.quality ? ' · ' + track.quality : '');
    trackFormatPill.classList.toggle('hi', track.quality === 'FLAC');
    trackFormatPill.classList.add('is-online-pill');
  } else {
    trackFormatPill.textContent = track.format || '—';
    trackFormatPill.classList.toggle('hi', track.format === 'FLAC');
    trackFormatPill.classList.remove('is-online-pill');
  }

  paintCover(track);
  loadLyric(track);
  paintFavBtn();
  paintMediaSession(track);
  renderPlaylist();
  highlightCurrent();

  document.title = track.title + ' - ' + track.artist;
  stageNow.textContent = track.title + ' · ' + track.artist;

  if (autoplay) {
    // 点开就记一笔"听过"，最近的在最前
    pushHistory(track);
    if (tab === 'history') renderPlaylist();
    play();
  }
}

function play() {
  playRequested = true;

  if (!current) {
    const list = listForTab(tab);
    if (!list.length) {
      toast('列表里还没有歌');
      return;
    }
    playTrack(list[0], list);
    return;
  }

  ensureAudioGraph();
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();

  // 真正的"播放中"由 audio 的 playing 事件驱动，这里只处理被浏览器拦下的情况
  audio.play().catch((err) => {
    setPlaying(false);
    // 在线歌的具体原因由 audio 的 error 处理器读取函数层提示后统一弹出，这里不重复弹
    if (err && err.name === 'NotAllowedError') {
      toast('播放失败：需要先点一下页面');
    } else if (!(current && current.kind === 'online')) {
      toast('播放失败：音频地址不可用');
    }
  });
}

function pause() {
  audio.pause();
  setPlaying(false);
}

function togglePlay() {
  isPlaying ? pause() : play();
}

function setPlaying(state) {
  isPlaying = state;
  btnPlay.textContent = state ? '⏸' : '▶';
  trackStatePill.textContent = state
    ? '播放中'
    : (loadFailed
        ? '加载失败'
        : (audio.currentTime > 0 ? '已暂停' : (current ? '待播放' : '未播放')));
  document.body.classList.toggle('is-playing', state);
  document.body.classList.toggle('is-paused', !state);
  stageEl.classList.toggle('is-playing', state);
  paintMediaSessionState();
}

function nextTrack(auto) {
  if (!queue.length) return;

  if (mode === 'single' && auto) {
    audio.currentTime = 0;
    play();
    return;
  }

  let next;
  if (mode === 'shuffle') {
    if (queue.length === 1) {
      next = 0;
    } else {
      do {
        next = Math.floor(Math.random() * queue.length);
      } while (next === qIndex);
    }
  } else {
    next = (qIndex + 1) % queue.length;
  }

  qIndex = next;
  loadTrack(queue[next], auto || isPlaying);
}

function prevTrack() {
  if (!queue.length) return;
  qIndex = (qIndex - 1 + queue.length) % queue.length;
  loadTrack(queue[qIndex], isPlaying);
}

/* ---------- 9b. 系统媒体控制（MediaSession） ---------- */
// 把当前歌报给系统：键盘上的媒体键、Windows 音量浮窗、手机锁屏都能看到歌名和封面，
// 也能直接控制播放。浏览器不支持时整块静默跳过，不影响原有功能。
// 放在顶层声明，避免别处的 setPlaying 抢在它初始化之前调用。
function paintMediaSession(track) {
  if (!mediaSession || typeof window.MediaMetadata === 'undefined') return;
  try {
    if (!track) {
      mediaSession.metadata = null;
      return;
    }
    const artwork = [];
    if (track.cover) {
      artwork.push({
        src: new URL(track.cover, location.origin).href,
        sizes: '512x512',
        type: 'image/jpeg'
      });
    }
    mediaSession.metadata = new MediaMetadata({
      title: track.title || '未知歌曲',
      artist: track.artist || '未知歌手',
      album: track.album || (track.kind === 'online' ? track.sourceName : '本地歌单'),
      artwork
    });
  } catch (e) {}
}

// 播放状态同步给系统（锁屏上的按钮会跟着变）
function paintMediaSessionState() {
  if (!mediaSession) return;
  try {
    mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  } catch (e) {}
}

// 进度也报上去，系统浮窗/锁屏上的进度条才准；不用每次 timeupdate 都报
let lastPosReport = 0;
function paintMediaSessionPosition(force) {
  if (!mediaSession || typeof mediaSession.setPositionState !== 'function') return;
  const now = performance.now();
  if (!force && now - lastPosReport < 500) return;
  const dur = audio.duration;
  if (!dur || !isFinite(dur) || dur <= 0) return;
  try {
    mediaSession.setPositionState({
      duration: dur,
      position: Math.min(Math.max(0, audio.currentTime), dur),
      playbackRate: audio.playbackRate || 1
    });
    lastPosReport = now;
  } catch (e) {}
}

// 媒体键接线：播放/暂停、上一首/下一首、前后 10 秒、拖到指定位置
function bindMediaSession() {
  if (!mediaSession || typeof mediaSession.setActionHandler !== 'function') return;

  const seekBy = (step) => {
    const dur = audio.duration;
    const target = audio.currentTime + step;
    audio.currentTime = dur ? Math.min(Math.max(0, target), dur) : Math.max(0, target);
    paintProgress();
  };

  const handlers = {
    play: () => play(),
    pause: () => pause(),
    previoustrack: () => prevTrack(),
    nexttrack: () => nextTrack(false),
    seekbackward: (d) => seekBy(-((d && d.seekOffset) || 10)),
    seekforward: (d) => seekBy((d && d.seekOffset) || 10),
    seekto: (d) => {
      if (d && typeof d.seekTime === 'number') {
        audio.currentTime = d.seekTime;
        paintProgress();
      }
    }
  };

  Object.keys(handlers).forEach((name) => {
    try {
      mediaSession.setActionHandler(name, handlers[name]);
    } catch (e) {
      // 某些动作浏览器不支持，跳过即可
    }
  });
}

/* ---------- 10. 收藏 ---------- */
function paintFavBtn() {
  const faved = current ? favs.has(current.key) : false;
  btnFav.textContent = faved ? '♥' : '♡';
  btnFav.classList.toggle('btn-fav-active', faved);
}

function toggleFav(track) {
  const target = track || current;
  if (!target) return;

  if (favs.has(target.key)) {
    favs.delete(target.key);
    favsRemoved.add(target.key);
    toast('已取消收藏');
  } else {
    favs.add(target.key);
    favsRemoved.delete(target.key);
    toast('已收藏：' + target.title);
  }

  favsDirty = true;
  saveFavs();
  paintFavBtn();
  renderPlaylist();
  paintSearchPanel();
  highlightCurrent();
}

/* ---------- 11. 进度与音量 ---------- */
function paintProgress() {
  const dur = audio.duration;
  const ratio = dur ? Math.min(1, audio.currentTime / dur) : 0;
  progressBar.style.transform = 'scaleX(' + ratio + ')';
  progressHandle.style.left = (ratio * 100) + '%';
  curTime.textContent = fmtTime(audio.currentTime);
  paintMediaSessionPosition(false);
}

function seekTo(clientX) {
  const rect = progressWrap.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  if (audio.duration) {
    audio.currentTime = ratio * audio.duration;
    paintProgress();
  }
}

let seeking = false;

progressWrap.addEventListener('pointerdown', (e) => {
  seeking = true;
  progressWrap.setPointerCapture(e.pointerId);
  seekTo(e.clientX);
});

progressWrap.addEventListener('pointermove', (e) => {
  if (seeking) seekTo(e.clientX);
});

progressWrap.addEventListener('pointerup', (e) => {
  seeking = false;
  try { progressWrap.releasePointerCapture(e.pointerId); } catch (err) {}
});

progressWrap.addEventListener('pointercancel', () => { seeking = false; });

volume.addEventListener('input', () => {
  audio.volume = Number(volume.value);
  audio.muted = audio.volume === 0;
  try {
    localStorage.setItem(VOLUME_KEY, String(audio.volume));
    localStorage.setItem(MUTED_KEY, audio.muted ? '1' : '0');
  } catch (e) {}
  paintMute();
});

function paintMute() {
  muteBtn.textContent = audio.muted || audio.volume === 0 ? '🔇' : '🔊';
}

// 按钮和快捷键 M 共用，顺便把状态记住，刷新后还是静音
function toggleMute() {
  audio.muted = !audio.muted;
  try {
    localStorage.setItem(MUTED_KEY, audio.muted ? '1' : '0');
  } catch (e) {}
  paintMute();
  toast(audio.muted ? '已静音' : '已取消静音');
}

muteBtn.addEventListener('click', toggleMute);

/* ---------- 12. 频谱可视化 ---------- */
let audioCtx = null;
let analyser = null;
let freqData = null;
let graphState = 'idle';   // idle | ok | failed

const vizCanvas = $('viz-canvas');
const vizCtx = vizCanvas.getContext('2d');

function sizeVizCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const rect = vizCanvas.getBoundingClientRect();
  vizCanvas.width = Math.max(1, Math.floor(rect.width * dpr));
  vizCanvas.height = Math.max(1, Math.floor(rect.height * dpr));
  vizCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function ensureAudioGraph() {
  if (graphState !== 'idle') return;

  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      graphState = 'failed';
      return;
    }
    audioCtx = new AC();
    const source = audioCtx.createMediaElementSource(audio);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.7;
    source.connect(analyser);
    analyser.connect(audioCtx.destination);
    freqData = new Uint8Array(analyser.frequencyBinCount);
    graphState = 'ok';
  } catch (err) {
    graphState = 'failed';
    console.warn('频谱不可用，改用模拟波形：', err);
  }
}

function drawViz() {
  const w = vizCanvas.clientWidth;
  const h = vizCanvas.clientHeight;
  vizCtx.clearRect(0, 0, w, h);

  if (w < 4 || h < 4) {
    requestAnimationFrame(drawViz);
    return;
  }

  const bars = Math.max(26, Math.min(72, Math.floor(w / 12)));
  const gap = 3;
  const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
  const t = performance.now() / 260;

  if (graphState === 'ok' && isPlaying) {
    analyser.getByteFrequencyData(freqData);
  }

  for (let i = 0; i < bars; i++) {
    let level;

    if (graphState === 'ok' && isPlaying) {
      const idx = Math.floor((i / bars) * freqData.length * 0.72);
      level = freqData[idx] / 255;
      // 伽马提亮：把中低音量也顶起来，跳动幅度明显变大
      level = Math.pow(level, 0.55) * 1.25;
    } else {
      const base = isPlaying ? 0.72 : 0.26;
      level = base * (0.3 + 0.7 * Math.abs(Math.sin(t + i * 0.42)));
    }

    level = Math.max(0.08, Math.min(1, level));
    const barH = level * (h - 4);
    const x = i * (barW + gap);
    const y = h - barH;

    const grad = vizCtx.createLinearGradient(0, h, 0, y);
    grad.addColorStop(0, 'rgba(255,123,176,0.95)');
    grad.addColorStop(0.5, 'rgba(255,221,85,0.95)');
    grad.addColorStop(1, 'rgba(74,200,255,0.95)');

    vizCtx.fillStyle = grad;
    vizCtx.shadowColor = 'rgba(255,214,110,0.55)';
    vizCtx.shadowBlur = 8;
    roundRect(vizCtx, x, y, barW, barH, Math.min(3, barW / 2));
    vizCtx.fill();
  }

  vizCtx.shadowBlur = 0;
  requestAnimationFrame(drawViz);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/* ---------- 13. 背景粒子 ---------- */
const bgCanvas = $('bg-canvas');
const bgCtx = bgCanvas.getContext('2d');
let stars = [];
let sparkles = [];   // 会闪烁的四角星
let moon = null;     // 慢慢飘的月亮

function sizeBgCanvas() {
  const dpr = window.devicePixelRatio || 1;
  bgCanvas.width = Math.floor(window.innerWidth * dpr);
  bgCanvas.height = Math.floor(window.innerHeight * dpr);
  bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const w = window.innerWidth;
  const h = window.innerHeight;
  const count = Math.round((w * h) / 26000);
  stars = Array.from({ length: Math.min(90, Math.max(24, count)) }, () => ({
    x: Math.random() * w,
    y: Math.random() * h,
    r: Math.random() * 1.6 + 0.5,
    vx: (Math.random() - 0.5) * 0.16,
    vy: (Math.random() - 0.5) * 0.16,
    alpha: Math.random() * 0.5 + 0.15,
    hue: Math.random() > 0.5 ? '255,214,110' : '135,200,255'
  }));

  // 四角星：少而精，缓慢漂移 + 呼吸闪烁
  sparkles = Array.from({ length: 7 }, () => ({
    x: Math.random() * w,
    y: Math.random() * h,
    size: 3 + Math.random() * 4.5,
    vx: (Math.random() - 0.5) * 0.09,
    vy: (Math.random() - 0.5) * 0.09,
    phase: Math.random() * Math.PI * 2,
    speed: 0.0009 + Math.random() * 0.0016,
    warm: Math.random() > 0.45
  }));

  moon = {
    x: w * 0.82,
    y: h * 0.16,
    r: Math.max(26, Math.min(46, w * 0.032)),
    phase: Math.random() * Math.PI * 2
  };
}

// 四角星：中心实心 + 四个方向渐隐的光刺
function drawSparkle(ctx, x, y, size, alpha, warm) {
  const tint = warm ? '255,226,150' : '190,220,255';
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = alpha;

  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 2.2);
  grad.addColorStop(0, 'rgba(' + tint + ',0.95)');
  grad.addColorStop(1, 'rgba(' + tint + ',0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, size * 2.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(' + tint + ',0.75)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  [0, Math.PI / 2, Math.PI, Math.PI * 1.5].forEach((a) => {
    const len = a === 0 || a === Math.PI ? size * 2.6 : size * 1.7;
    ctx.moveTo(Math.cos(a) * size * 0.4, Math.sin(a) * size * 0.4);
    ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
  });
  ctx.stroke();
  ctx.restore();
}

// 月牙：两个圆错位相减，边缘带柔光
function drawMoon(ctx, m, alpha) {
  ctx.save();
  ctx.translate(m.x, m.y);
  ctx.globalAlpha = alpha;

  const glow = ctx.createRadialGradient(0, 0, m.r * 0.4, 0, 0, m.r * 2.6);
  glow.addColorStop(0, 'rgba(255,236,180,0.28)');
  glow.addColorStop(1, 'rgba(255,236,180,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, m.r * 2.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, 0, m.r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,240,196,0.92)';
  ctx.shadowColor = 'rgba(255,226,150,0.9)';
  ctx.shadowBlur = 18;
  ctx.fill();

  // 挖掉一块做出月牙
  ctx.shadowBlur = 0;
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.arc(m.r * 0.62, -m.r * 0.34, m.r * 0.92, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawStars() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  bgCtx.clearRect(0, 0, w, h);

  const now = performance.now();

  stars.forEach((s) => {
    s.x += s.vx;
    s.y += s.vy;
    if (s.x < 0) s.x = w;
    if (s.x > w) s.x = 0;
    if (s.y < 0) s.y = h;
    if (s.y > h) s.y = 0;

    bgCtx.beginPath();
    bgCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    bgCtx.fillStyle = 'rgba(' + s.hue + ',' + s.alpha + ')';
    bgCtx.shadowColor = 'rgba(' + s.hue + ',0.9)';
    bgCtx.shadowBlur = 6;
    bgCtx.fill();
  });

  bgCtx.shadowBlur = 0;

  sparkles.forEach((sp) => {
    sp.x += sp.vx;
    sp.y += sp.vy;
    if (sp.x < -20) sp.x = w + 20;
    if (sp.x > w + 20) sp.x = -20;
    if (sp.y < -20) sp.y = h + 20;
    if (sp.y > h + 20) sp.y = -20;

    const twinkle = 0.45 + 0.55 * Math.abs(Math.sin(now * sp.speed + sp.phase));
    drawSparkle(bgCtx, sp.x, sp.y, sp.size, 0.35 + twinkle * 0.5, sp.warm);
  });

  if (moon) {
    // 月亮沿很慢的正弦轨迹漂，永远不抢主体内容的视线
    moon.x = w * 0.82 + Math.sin(now * 0.00004 + moon.phase) * w * 0.06;
    moon.y = h * 0.16 + Math.sin(now * 0.00006) * 14;
    drawMoon(bgCtx, moon, 0.5);
  }

  requestAnimationFrame(drawStars);
}

/* ---------- 13.5 舞台里的夜空 ---------- */
// 播放器中间那块大片渐变原本是空的，铺一层慢慢漂的星星和一轮小月亮
const stageCanvas = $('stage-canvas');
const stageCtx = stageCanvas ? stageCanvas.getContext('2d') : null;
let stageStars = [];
let stageSparkles = [];
let stageMoon = null;

function sizeStageCanvas() {
  if (!stageCanvas || !stageCtx) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = stageCanvas.getBoundingClientRect();
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  stageCanvas.width = Math.floor(w * dpr);
  stageCanvas.height = Math.floor(h * dpr);
  stageCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

  stageStars = Array.from({ length: Math.round((w * h) / 9000) }, () => ({
    x: Math.random() * w,
    y: Math.random() * h,
    r: Math.random() * 1.3 + 0.3,
    vx: (Math.random() - 0.5) * 0.09,
    vy: (Math.random() - 0.5) * 0.07,
    alpha: Math.random() * 0.55 + 0.12,
    warm: Math.random() > 0.5
  }));

  stageSparkles = Array.from({ length: 3 }, () => ({
    x: Math.random() * w,
    y: Math.random() * h * 0.8,
    size: 3 + Math.random() * 3.4,
    vx: (Math.random() - 0.5) * 0.05,
    vy: (Math.random() - 0.5) * 0.04,
    phase: Math.random() * Math.PI * 2,
    speed: 0.0007 + Math.random() * 0.0012,
    warm: true
  }));

  stageMoon = { x: w * 0.87, y: h * 0.3, r: Math.max(14, Math.min(30, h * 0.2)), phase: 0 };
}

function drawStageSky() {
  if (!stageCtx || !stageCanvas) return;

  const w = stageCanvas.getBoundingClientRect().width;
  const h = stageCanvas.getBoundingClientRect().height;
  if (w < 4 || h < 4) {
    requestAnimationFrame(drawStageSky);
    return;
  }

  const now = performance.now();
  stageCtx.clearRect(0, 0, w, h);

  stageStars.forEach((s) => {
    s.x += s.vx;
    s.y += s.vy;
    if (s.x < 0) s.x = w;
    if (s.x > w) s.x = 0;
    if (s.y < 0) s.y = h;
    if (s.y > h) s.y = 0;

    const twinkle = 0.6 + 0.4 * Math.sin(now * 0.0012 + s.x);
    stageCtx.beginPath();
    stageCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    stageCtx.fillStyle = s.warm
      ? 'rgba(255,226,150,' + s.alpha * twinkle + ')'
      : 'rgba(170,205,255,' + s.alpha * twinkle + ')';
    stageCtx.fill();
  });

  stageSparkles.forEach((sp) => {
    sp.x += sp.vx;
    sp.y += sp.vy;
    if (sp.x < -10) sp.x = w + 10;
    if (sp.x > w + 10) sp.x = -10;
    if (sp.y < -10) sp.y = h + 10;
    if (sp.y > h + 10) sp.y = -10;

    const twinkle = 0.45 + 0.55 * Math.abs(Math.sin(now * sp.speed + sp.phase));
    drawSparkle(stageCtx, sp.x, sp.y, sp.size, 0.3 + twinkle * 0.45, sp.warm);
  });

  if (stageMoon) {
    stageMoon.x = w * 0.87 + Math.sin(now * 0.00005) * w * 0.05;
    stageMoon.y = h * 0.3 + Math.sin(now * 0.00008 + 1) * 6;
    drawMoon(stageCtx, stageMoon, 0.55);
  }

  requestAnimationFrame(drawStageSky);
}

/* ---------- 13.8 滚动歌词 ---------- */
// 本地曲和在线曲都没有自带 lrc，按「歌名 + 歌手」找一份；找不到就老实藏起来，
// 这时舞台只留频谱跳动（斜向扫光已停），不会出现空壳歌词面板
let lyricLines = [];
let lyricIndex = -1;
let lyricToken = 0;
const lyricCache = new Map();          // 本页内缓存（切歌来回不用再问服务器）

// 歌词落盘缓存：同一首歌只问一次网上，切设备/刷新也不用反复请求
const LYRIC_STORE_KEY = 'music-lyric-v2';        // v1 期间线上词源挂过，旧缓存不可信，升版重来
const LYRIC_TTL = 30 * 24 * 3600 * 1000;   // 30 天
const LYRIC_STORE_MAX = 80;                // 最多留多少首

function loadLyricStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(LYRIC_STORE_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (e) {
    return {};
  }
}

function readLyricFromStore(key) {
  const rec = loadLyricStore()[key];
  if (!rec || !Array.isArray(rec.lines) || !rec.lines.length) return null;
  if (Date.now() - Number(rec.at || 0) > LYRIC_TTL) return null;
  return rec.lines;
}

function saveLyricToStore(key, lines) {
  if (!Array.isArray(lines) || lines.length < 3) return;
  try {
    const store = loadLyricStore();
    store[key] = { at: Date.now(), lines };
    Object.keys(store)
      .sort((a, b) => Number(store[b].at || 0) - Number(store[a].at || 0))
      .slice(LYRIC_STORE_MAX)
      .forEach((k) => { delete store[k]; });
    localStorage.setItem(LYRIC_STORE_KEY, JSON.stringify(store));
  } catch (e) {
    // 配额满了就放弃落盘，内存缓存照旧可用
  }
}

function resetLyric() {
  lyricLines = [];
  lyricIndex = -1;
  if (lyricTrack) {
    lyricTrack.textContent = '';
    lyricTrack.style.transform = 'translateY(0px)';
  }
  if (stageEl) stageEl.classList.remove('has-lyric');
}

function applyLyric(lines, token) {
  if (token !== lyricToken) return;   // 已经切歌了，丢掉过期结果
  lyricLines = Array.isArray(lines) ? lines : [];
  lyricIndex = -1;

  if (!lyricLines.length) {
    resetLyric();
    if (stageEl) stageEl.dataset.lyric = 'empty';
    return;
  }
  if (!lyricTrack || !stageEl) return;
  stageEl.dataset.lyric = 'ok';

  const frag = document.createDocumentFragment();
  lyricLines.forEach((line) => {
    const p = document.createElement('p');
    p.className = 'lyric-line';
    p.textContent = line.text;
    frag.appendChild(p);
  });

  lyricTrack.textContent = '';
  lyricTrack.appendChild(frag);
  lyricTrack.style.transform = 'translateY(0px)';
  stageEl.classList.add('has-lyric');

  syncLyric(audio.currentTime);
}

async function loadLyric(track) {
  if (!track) {
    resetLyric();
    return;
  }

  // 用曲目的稳定 key（含本地/在线区分），比"标题|歌手"更不容易撞车
  const key = track.key || ((track.title || '') + '|' + (track.artist || ''));
  const token = ++lyricToken;
  resetLyric();

  if (lyricCache.has(key)) {
    applyLyric(lyricCache.get(key), token);
    return;
  }

  // 落盘缓存命中就不用再麻烦服务器
  const stored = readLyricFromStore(key);
  if (stored) {
    lyricCache.set(key, stored);
    applyLyric(stored, token);
    return;
  }

  try {
    let url =
      '/api/lyric?title=' + encodeURIComponent(track.title || '') +
      '&artist=' + encodeURIComponent(track.artist || '');
    // 带上曲目编号，服务端会先试仓库里的 lyrics/<编号>.lrc（自己补的词优先）
    if (track.id) url += '&id=' + encodeURIComponent(track.id);
    const res = await fetch(url, { credentials: 'same-origin' });
    const data = await res.json();
    const lines = (data && Array.isArray(data.lines)) ? data.lines : [];
    lyricCache.set(key, lines);
    if (lines.length) saveLyricToStore(key, lines);
    applyLyric(lines, token);
  } catch (err) {
    lyricCache.set(key, []);
    applyLyric([], token);
    if (stageEl) stageEl.dataset.lyric = 'error';
    console.warn('[歌词] 请求失败', key, err);
  }
}

// 二分找当前该唱哪一行，然后把这一行挪到舞台正中
function syncLyric(t) {
  if (!lyricLines.length || !lyricTrack) return;

  let lo = 0;
  let hi = lyricLines.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyricLines[mid].t <= t + 0.12) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (idx === lyricIndex) return;
  lyricIndex = idx;

  const nodes = lyricTrack.children;
  for (let i = 0; i < nodes.length; i++) {
    nodes[i].classList.toggle('active', i === idx);
  }

  if (idx >= 0 && nodes[idx]) {
    const el = nodes[idx];
    const offset = el.offsetTop + el.offsetHeight / 2;
    lyricTrack.style.transform = 'translateY(' + (-offset) + 'px)';
  } else {
    lyricTrack.style.transform = 'translateY(0px)';
  }
}

/* ---------- 14. 提示条 ---------- */
let toastTimer = null;

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}

/* ---------- 15. 事件绑定 ---------- */

// 搜索
searchBtn.addEventListener('click', doSearch);
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doSearch();
});

// 搜索结果：试听 / 加入
searchList.addEventListener('click', (e) => {
  const item = e.target.closest('.mini-item');
  if (!item) return;

  const idx = Number(item.dataset.index);
  const track = searchResults[idx];
  if (!track) return;

  const act = e.target.closest('[data-act]');
  if (act && act.dataset.act === 'add') {
    addToOnline(track);
    return;
  }

  // 点行或点 ▶ 都是试听：以本次搜索结果作为播放上下文
  playTrack(track, searchResults);
});

// 右栏：播放 / 收藏 / 删除
playlistList.addEventListener('click', (e) => {
  const item = e.target.closest('.track-item');
  if (!item) return;

  const key = item.dataset.key;
  const list = listForTab(tab);
  const track = list.find((t) => t.key === key);
  if (!track) return;

  const act = e.target.closest('[data-act]');
  if (act) {
    const kind = act.dataset.act;
    if (kind === 'fav') { toggleFav(track); return; }
    if (kind === 'del') { removeOnline(key); return; }
    if (kind === 'hist-del') { removeHistory(key); return; }
  }

  playTrack(track, list);
});

// 右栏 tab
document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => switchTab(t.dataset.tab));
});

// 右栏筛选
listFilter.addEventListener('input', () => {
  filterText = listFilter.value;
  renderPlaylist();
  highlightCurrent();
});

// 导出在线歌单
exportBtn.addEventListener('click', exportOnlinePlaylist);

// 收藏的"撤销"：放弃本机未提交改动
if (revertBtn) revertBtn.addEventListener('click', revertFavs);

// 播放模式
document.querySelectorAll('.mix-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.mix-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    mode = btn.dataset.mode;
    toast({ list: '列表循环', single: '单曲循环', shuffle: '随机播放' }[mode]);
  });
});

// 播放控制
btnPlay.addEventListener('click', togglePlay);
btnNext.addEventListener('click', () => nextTrack(false));
btnPrev.addEventListener('click', prevTrack);
btnFav.addEventListener('click', () => toggleFav());

// 重试：把当前这首重新挂上重新加载（歌单文件改好后不用刷新整页）
if (btnRetry) {
  btnRetry.addEventListener('click', () => {
    if (!current) return;
    btnRetry.hidden = true;
    toast('重新加载：' + current.title);
    loadTrack(current, true);
  });
}

btnDownload.addEventListener('click', () => {
  if (!current) {
    toast('先选一首歌');
    return;
  }
  if (current.kind === 'online') {
    toast('在线歌曲不提供下载，请到原平台收听');
    return;
  }
  const a = document.createElement('a');
  a.href = current.src;
  a.download = current.title + '.' + (String(current.src).split('.').pop() || 'mp3');
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast('开始下载：' + current.title);
});

// 音频事件
audio.addEventListener('loadedmetadata', () => {
  durTime.textContent = fmtTime(audio.duration);
  paintMediaSessionPosition(true);
});

audio.addEventListener('timeupdate', paintProgress);
audio.addEventListener('timeupdate', () => syncLyric(audio.currentTime));

// 用 playing 而不是 play：play 只是“开始请求播放”，加载失败时也会触发，
// 会让放不出来的歌显示成“播放中”。playing 表示真的出声了。
audio.addEventListener('playing', () => setPlaying(true));
audio.addEventListener('pause', () => setPlaying(false));

audio.addEventListener('ended', () => {
  if (mode === 'single') {
    audio.currentTime = 0;
    play();
  } else {
    nextTrack(true);
  }
});

audio.addEventListener('error', async () => {
  loadFailed = true;
  setPlaying(false);

  // 页面刚打开时 preload 预取失败（比如本地缺文件）不该弹提示，
  // 只有用户点了播放之后再出错才是真的放不出来
  if (!playRequested) {
    trackStatePill.textContent = '待播放';
    return;
  }

  trackStatePill.textContent = '加载失败';
  // 给一个看得见的出路：点 ↻ 重来一次，不用回列表里再找一遍
  if (btnRetry) btnRetry.hidden = false;

  let msg = '这首歌暂时放不出来，换下一首试试';

  // 在线歌失败时，回读函数层给的真实原因（换链失败 / 源不可用）
  // 注意：函数层用 200 + {ok:false} 表达业务失败（5xx 会被 Cloudflare 换成自己的错误页），
  // 所以这里不判 r.ok，直接尝试解析 JSON，解析不出说明是音频字节，忽略即可。
  if (current && current.kind === 'online') {
    try {
      const r = await fetch(streamUrl(current), { headers: { Range: 'bytes=0-1' } });
      const j = await r.json().catch(() => null);
      if (j && j.error) msg = current.sourceName + '：' + j.error;
    } catch (e) {}
  }

  // 本地歌失败时先问一句“文件在不在”，好用的话术比一句“播放失败”省事得多
  if (current && current.kind !== 'online') {
    try {
      const r = await fetch(streamUrl(current), { headers: { Range: 'bytes=0-0' } });
      if (r.status === 404) {
        const fname = decodeURIComponent(String(streamUrl(current)).split('/').pop() || '');
        msg = '仓库里没有这个音频文件：' + fname + '（检查文件名是否和 Release 里的一致）';
      } else if (r.status === 401 || r.status === 403) {
        msg = '访问凭证失效了，刷新页面重新验证一下';
      }
    } catch (e) {}
  }

  toast(msg);

  // 上面等接口回读要几百毫秒，期间别处可能又把标签刷回“待播放”，这里最后再定一次
  trackStatePill.textContent = '加载失败';
});

// 快捷键弹窗
const shortcutModal = $('shortcut-modal');
$('shortcut-toggle-btn').addEventListener('click', () => shortcutModal.classList.add('show'));
$('shortcut-close').addEventListener('click', () => shortcutModal.classList.remove('show'));
shortcutModal.addEventListener('click', (e) => {
  if (e.target === shortcutModal) shortcutModal.classList.remove('show');
});

// 在线歌单：导出 / 一键提交到仓库
$('export-btn').addEventListener('click', exportOnlinePlaylist);
$('commit-btn').addEventListener('click', commitOnlinePlaylist);

// GitHub token 弹窗
const tokenModal = $('token-modal');
$('token-close').addEventListener('click', () => tokenModal.classList.remove('show'));
tokenModal.addEventListener('click', (e) => {
  if (e.target === tokenModal) tokenModal.classList.remove('show');
});
$('token-clear').addEventListener('click', () => {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_MEM);
  } catch (e) {}
  $('token-input').value = '';
  toast('已清除本机保存的 token');
});
$('token-submit').addEventListener('click', () => {
  const token = $('token-input').value.trim();
  if (!token) {
    toast('先粘贴 token');
    return;
  }
  saveToken(token, $('token-remember').checked);
  $('token-input').value = '';
  tokenModal.classList.remove('show');
  commitOnlinePlaylist();
});
$('token-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('token-submit').click();
});

// 键盘
document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    if (e.key === 'Escape') {
      if (tokenModal.classList.contains('show')) tokenModal.classList.remove('show');
      e.target.blur();
    }
    return;
  }

  if (e.key === 'Escape' && tokenModal.classList.contains('show')) {
    tokenModal.classList.remove('show');
    return;
  }

  switch (e.key) {
    case ' ':
      e.preventDefault();
      togglePlay();
      break;
    case 'ArrowRight':
      e.preventDefault();
      audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5);
      paintProgress();
      break;
    case 'ArrowLeft':
      e.preventDefault();
      audio.currentTime = Math.max(0, audio.currentTime - 5);
      paintProgress();
      break;
    case 'ArrowUp':
      e.preventDefault();
      volume.value = Math.min(1, Number(volume.value) + 0.05);
      volume.dispatchEvent(new Event('input'));
      break;
    case 'ArrowDown':
      e.preventDefault();
      volume.value = Math.max(0, Number(volume.value) - 0.05);
      volume.dispatchEvent(new Event('input'));
      break;
    case 'n':
    case 'N':
      nextTrack(false);
      break;
    case 'p':
    case 'P':
      prevTrack();
      break;
    case 'f':
    case 'F':
      toggleFav();
      break;
    case 'm':
    case 'M':
      toggleMute();
      break;
    case '/':
      e.preventDefault();
      searchInput.focus();
      break;
    case 'Escape':
      shortcutModal.classList.remove('show');
      break;
  }
});

/* ---------- 16. 波纹点击效果（全站） ---------- */
// 页面任何位置按下，都从鼠标点朝外推出三层光环，一路扩散到屏幕外面去
const rippleReduced = window.matchMedia('(prefers-reduced-motion: reduce)');

document.addEventListener(
  'pointerdown',
  (e) => {
    if (rippleReduced.matches) return;
    if (e.button !== undefined && e.button > 0) return;

    const x = e.clientX;
    const y = e.clientY;
    // 直径取「点击点到最远那个角」的两倍多一点，保证最大的一圈能铺满整屏并溢出边界
    const far = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const size = far * 2.15;

    const burst = document.createElement('div');
    burst.className = 'ripple-burst';
    burst.style.left = x + 'px';
    burst.style.top = y + 'px';
    burst.dataset.born = String(performance.now());

    // 顺手清掉超时没被回收的旧波（后台节流时定时器会被延后，别让 DOM 越攒越多）
    document.querySelectorAll('.ripple-burst').forEach((old) => {
      if (Number(old.dataset.born || 0) + 3000 < performance.now()) old.remove();
    });

    // 一次点击只出一波（颜色在同一条波前里渐变），不再错峰叠成好几圈
    const ring = document.createElement('span');
    ring.className = 'ripple-ring';
    ring.style.width = size + 'px';
    ring.style.height = size + 'px';
    burst.appendChild(ring);

    document.body.appendChild(burst);

    const kill = () => burst.remove();
    ring.addEventListener('animationend', kill, { once: true });
    // 兜底：动画事件丢失时也要清掉，别把 DOM 越攒越多
    setTimeout(kill, 2200);
  },
  { passive: true }
);

/* ---------- 17. 初始化 ---------- */
function boot() {
  sizeBgCanvas();
  drawStars();

  sizeStageCanvas();
  drawStageSky();

  sizeVizCanvas();
  drawViz();

  // 音量、静音状态记住，别每次打开都跳回 80%
  try {
    const savedVol = Number(localStorage.getItem(VOLUME_KEY));
    if (isFinite(savedVol) && savedVol >= 0 && savedVol <= 1 && localStorage.getItem(VOLUME_KEY) !== null) {
      volume.value = String(savedVol);
    }
    audio.volume = Number(volume.value);
    audio.muted = localStorage.getItem(MUTED_KEY) === '1';
  } catch (e) {
    audio.volume = Number(volume.value);
  }
  paintMute();
  setPlaying(false);
  bindMediaSession();

  loadFavs();
  loadHistory();

  // 打开就定位到上次停留的列表；第一次进站默认落在"我的收藏"
  try {
    const saved = localStorage.getItem(LAST_TAB_KEY);
    if (saved === 'local' || saved === 'online' || saved === 'fav' || saved === 'history') tab = saved;
  } catch (e) {}
  document.querySelectorAll('.tab').forEach((x) => {
    x.classList.toggle('active', x.dataset.tab === tab);
  });
  Promise.all([loadLocalPlaylist(), loadOnlinePlaylist()])
    .then(() => loadRemoteFavs())
    .then(() => {
      $('total-count').textContent = LOCAL.length + ONLINE.length;

      renderPlaylist();
      paintSearchPanel();
      showLoadErrorTip();

      // 刷新后接着显示上次听的那首（只加载不自动播，浏览器本来也不允许自动出声）。
      // 找不到（歌被删了）就退回第一首，行为跟原来一致。
      let lastKey = '';
      try {
        lastKey = localStorage.getItem(LAST_TRACK_KEY) || '';
      } catch (e) {}

      const pool = LOCAL.concat(ONLINE);
      const lastTrack = lastKey ? pool.find((t) => t.key === lastKey) : null;
      const startList = lastTrack
        ? (lastTrack.kind === 'local' ? LOCAL : ONLINE)
        : (LOCAL.length ? LOCAL : ONLINE);

      if (startList.length) {
        queue = startList.slice();
        qIndex = Math.max(0, lastTrack ? queue.findIndex((t) => t.key === lastTrack.key) : 0);
        loadTrack(queue[qIndex], false);
        trackStatePill.textContent = lastTrack ? '上次听到这里' : '待播放';
      } else {
        trackTitle.textContent = '歌单是空的';
        trackArtist.textContent = '往 playlist.json 加本地歌，或在左边搜在线歌';
      }
    })
    .catch((err) => {
      console.error('歌单加载失败：', err);
      trackTitle.textContent = '歌单加载失败';
      trackArtist.textContent = '检查 /playlist.json 是否存在';
      playlistList.innerHTML = '<div class="empty-tip">歌单加载失败<br>打开控制台看具体原因</div>';
    });
}

window.addEventListener('resize', () => {
  sizeBgCanvas();
  sizeStageCanvas();
  sizeVizCanvas();
});

// 页签重新可见时，重新计算画布尺寸（rAF 在后台会自动暂停）
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    sizeVizCanvas();
    sizeStageCanvas();
    sizeBgCanvas();
  }
});

console.info('音乐站构建 ' + BUILD);
boot();
