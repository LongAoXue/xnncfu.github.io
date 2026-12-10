// ==================== 配置 ====================
const PLAYLIST_URL = "/playlist.json";

// ==================== DOM ====================
const audio      = document.getElementById('audio');
const btnPlay    = document.getElementById('btn-play');
const btnPrev    = document.getElementById('btn-prev');
const btnNext    = document.getElementById('btn-next');
const btnMode    = document.getElementById('btn-mode');
const progress   = document.getElementById('progress');
const curTime    = document.getElementById('cur-time');
const durTime    = document.getElementById('dur-time');
const volume     = document.getElementById('volume');
const songTitle  = document.getElementById('song-title');
const songArtist = document.getElementById('song-artist');
const playlistEl = document.getElementById('playlist');
const coverImg   = document.getElementById('cover');   // 没有也没关系
const disc       = document.getElementById('disc');    // 没有也没关系

// ==================== 状态 ====================
let SONGS = [];
let currentIndex = 0;
let isPlaying = false;
let playMode = 0;                                  // 0顺序 1单曲 2随机
const MODE_TEXT = ['🔁', '🔂', '🔀'];

// ==================== 歌单渲染 ====================
function renderPlaylist() {
  playlistEl.innerHTML = '';
  const frag = document.createDocumentFragment();

  SONGS.forEach((song, i) => {
    const li = document.createElement('li');
    li.className = 'playlist-item' + (i === currentIndex ? ' active' : '');
    li.dataset.index = i;
    li.innerHTML =
      `<span class="idx">${String(i + 1).padStart(2, '0')}</span>` +
      `<span class="name">${song.title || '未知歌曲'}</span>` +
      `<span class="artist">${song.artist || ''}</span>`;
    frag.appendChild(li);
  });

  playlistEl.appendChild(frag);
}

// 事件委托：200 首也只绑一个监听器
playlistEl.addEventListener('click', e => {
  const li = e.target.closest('.playlist-item');
  if (!li) return;
  loadSong(Number(li.dataset.index), true);
});

// 只切换高亮，不重建列表（200 首切换才不卡）
function highlightCurrent() {
  const items = playlistEl.children;
  for (let i = 0; i < items.length; i++) {
    items[i].classList.toggle('active', i === currentIndex);
  }
}

// ==================== 播放控制 ====================
function loadSong(index, autoplay = false) {
  if (!SONGS.length) return;
  currentIndex = index;
  const song = SONGS[index];

  audio.src = song.src;
  songTitle.textContent  = song.title || '未知歌曲';
  songArtist.textContent = song.artist || '';
  if (coverImg) coverImg.src = song.cover || '';
  document.title = `${song.title || ''} - ${song.artist || ''}`;

  highlightCurrent();
  if (autoplay) play();
}

function play() {
  audio.play().then(() => {
    isPlaying = true;
    btnPlay.textContent = '⏸';
    if (disc) disc.classList.add('spinning');
  }).catch(err => {
    console.warn('播放失败：', err.name);
  });
}

function pause() {
  audio.pause();
  isPlaying = false;
  btnPlay.textContent = '▶';
  if (disc) disc.classList.remove('spinning');
}

function togglePlay() {
  if (!audio.src) { loadSong(0, true); return; }
  isPlaying ? pause() : play();
}

function nextSong(auto = false) {
  if (!SONGS.length) return;
  let next;
  if (playMode === 2) {
    do { next = Math.floor(Math.random() * SONGS.length); }
    while (SONGS.length > 1 && next === currentIndex);
  } else {
    next = (currentIndex + 1) % SONGS.length;
  }
  loadSong(next, auto || isPlaying);
}

function prevSong() {
  if (!SONGS.length) return;
  const prev = (currentIndex - 1 + SONGS.length) % SONGS.length;
  loadSong(prev, isPlaying);
}

// ==================== 工具 ====================
function fmt(sec) {
  if (!isFinite(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ==================== 事件绑定 ====================
btnPlay.addEventListener('click', togglePlay);
btnNext.addEventListener('click', () => nextSong());
btnPrev.addEventListener('click', prevSong);

btnMode.addEventListener('click', () => {
  playMode = (playMode + 1) % 3;
  btnMode.textContent = MODE_TEXT[playMode];
});

audio.addEventListener('timeupdate', () => {
  if (audio.duration) {
    progress.value = (audio.currentTime / audio.duration) * 100;
    curTime.textContent = fmt(audio.currentTime);
  }
});

audio.addEventListener('loadedmetadata', () => {
  durTime.textContent = fmt(audio.duration);
});

progress.addEventListener('input', () => {
  if (audio.duration) {
    audio.currentTime = (progress.value / 100) * audio.duration;
  }
});

volume.addEventListener('input', () => {
  audio.volume = volume.value;
});
audio.volume = volume.value;

audio.addEventListener('ended', () => {
  if (playMode === 1) {
    audio.currentTime = 0;
    play();
  } else {
    nextSong(true);
  }
});

document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space')       { e.preventDefault(); togglePlay(); }
  if (e.code === 'ArrowRight')  nextSong();
  if (e.code === 'ArrowLeft')   prevSong();
});

// ==================== 初始化：异步加载歌单 ====================
fetch(PLAYLIST_URL)
  .then(r => {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  })
  .then(data => {
    SONGS = data;
    renderPlaylist();
    loadSong(0, false);          // 只加载，不自动播
  })
  .catch(err => {
    console.error('歌单加载失败', err);
    songTitle.textContent  = '歌单加载失败';
    songArtist.textContent = '检查 /playlist.json 是否存在';
  });