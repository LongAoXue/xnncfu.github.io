// ========== 歌单配置：改这里就行 ==========
const SONGS = [
  {
    title: "夜空中最亮的星",
    artist: "逃跑计划",
    cover: "https://music.myxnncfu.ccwu.cc/covers/1.jpg",
    src:   "https://music.myxnncfu.ccwu.cc/songs/1.mp3"
  },
  {
    title: "海阔天空",
    artist: "Beyond",
    cover: "https://music.myxnncfu.ccwu.cc/covers/2.jpg",
    src:   "https://music.myxnncfu.ccwu.cc/songs/2.mp3"
  }
];
// ==========================================

const audio     = document.getElementById('audio');
const btnPlay   = document.getElementById('btn-play');
const btnPrev   = document.getElementById('btn-prev');
const btnNext   = document.getElementById('btn-next');
const btnMode   = document.getElementById('btn-mode');
const progress  = document.getElementById('progress');
const curTime   = document.getElementById('cur-time');
const durTime   = document.getElementById('dur-time');
const volume    = document.getElementById('volume');
const coverImg  = document.getElementById('cover');
const disc      = document.getElementById('disc');
const songTitle = document.getElementById('song-title');
const songArtist= document.getElementById('song-artist');
const playlistEl= document.getElementById('playlist');

let currentIndex = 0;
let isPlaying = false;
let playMode = 0; // 0顺序 1单曲 2随机
const MODE_TEXT = ['🔁', '🔂', '🔀'];

// 渲染歌单
function renderPlaylist() {
  playlistEl.innerHTML = '';
  SONGS.forEach((song, i) => {
    const li = document.createElement('li');
    li.className = 'playlist-item' + (i === currentIndex ? ' active' : '');
    li.innerHTML = `<span class="idx">${String(i + 1).padStart(2, '0')}</span>
                    <span class="name">${song.title}</span>
                    <span class="artist">${song.artist}</span>`;
    li.addEventListener('click', () => loadSong(i, true));
    playlistEl.appendChild(li);
  });
}

// 加载歌曲
function loadSong(index, autoplay = false) {
  currentIndex = index;
  const song = SONGS[index];
  audio.src = song.src;
  songTitle.textContent = song.title;
  songArtist.textContent = song.artist;
  coverImg.src = song.cover || '';
  document.title = `${song.title} - ${song.artist}`;
  renderPlaylist();
  if (autoplay) play();
}

function play() {
  audio.play().then(() => {
    isPlaying = true;
    btnPlay.textContent = '⏸';
    disc.classList.add('spinning');
  }).catch(err => {
    console.warn('播放失败：', err);
  });
}

function pause() {
  audio.pause();
  isPlaying = false;
  btnPlay.textContent = '▶';
  disc.classList.remove('spinning');
}

function togglePlay() {
  if (!audio.src) { loadSong(0, true); return; }
  isPlaying ? pause() : play();
}

function nextSong(auto = false) {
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
  const prev = (currentIndex - 1 + SONGS.length) % SONGS.length;
  loadSong(prev, isPlaying);
}

// 时间格式化
function fmt(sec) {
  if (!isFinite(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

// 事件绑定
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

// 键盘快捷键
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  if (e.code === 'ArrowRight') nextSong();
  if (e.code === 'ArrowLeft') prevSong();
});

// 初始化
renderPlaylist();
loadSong(0, false);