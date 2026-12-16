(() => {
  'use strict';
  const tg = window.Telegram?.WebApp;
  const initData = tg?.initData || '';
  const state = { profile: null, rules: null, world: null, rooms: [], activity: [], currentRoom: null, socket: null, offset: 0, page: 'home', filter: 'all', sort: 'players', roomSearch: '', toastTimer: 0 };
  const $ = (id) => document.getElementById(id);
  const pages = ['home', 'lobby', 'room', 'game', 'profile', 'wallet', 'history', 'leaderboard', 'rules'];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const date = (v) => v ? new Intl.DateTimeFormat('uz-UZ', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(v)) : '—';
  const number = (v) => Number(v || 0).toLocaleString('uz-UZ');

  function toast(message) {
    const node = $('toast'); node.textContent = message; node.classList.add('visible');
    clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => node.classList.remove('visible'), 3000);
  }
  function connection(connected, label = connected ? 'JONLI' : 'ALOQA UZILDI') {
    const el = $('connection-state'); el.classList.toggle('online', connected); el.classList.toggle('offline', !connected); el.querySelector('span').textContent = label;
  }
  async function api(path, method = 'GET', body) {
    const response = await fetch(path, { method, credentials: 'include', headers: { ...(initData ? { Authorization: `tma ${initData}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { if (response.status === 401) $('fatal-panel').hidden = false; throw new Error(result.error || 'Server bilan aloqa amalga oshmadi.'); }
    return result;
  }
  function navigate(page) {
    if (!pages.includes(page)) return;
    state.page = page;
    document.querySelectorAll('.page').forEach((node) => node.classList.toggle('active', node.id === `${page}-page`));
    document.querySelectorAll('.desktop-nav [data-page]').forEach((node) => node.classList.toggle('nav-active', node.dataset.page === page));
    document.querySelectorAll('.mobile-dock [data-page]').forEach((node) => node.classList.toggle('dock-active', node.dataset.page === page));
    if (tg?.BackButton) page === 'home' ? tg.BackButton.hide() : tg.BackButton.show();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (page === 'wallet') refreshWallet();
    if (page === 'history') refreshHistory();
    if (page === 'leaderboard') refreshLeaderboard();
  }
  function initials(name) { return String(name || 'YB').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]).join('').toUpperCase() || 'YB'; }
  function renderProfile(profile) {
    if (!profile) return;
    const name = profile.firstName || 'Omon qoluvchi';
    $('header-credits').textContent = number(profile.credits);
    $('avatar-mini').textContent = initials(name);
    $('profile-avatar-initials').textContent = initials(name);
    const avatar = $('profile-avatar-img');
    avatar.hidden = true;
    avatar.removeAttribute('src');
    if (typeof profile.photoUrl === 'string') {
      try {
        const imageUrl = new URL(profile.photoUrl);
        if (imageUrl.protocol === 'https:') {
          avatar.onload = () => { avatar.hidden = false; $('profile-avatar-initials').hidden = true; };
          avatar.onerror = () => { avatar.hidden = true; $('profile-avatar-initials').hidden = false; };
          avatar.src = imageUrl.href;
        }
      } catch {}
    }
    if (avatar.hidden) $('profile-avatar-initials').hidden = false;
    $('profile-name').textContent = name;
    $('profile-handle').textContent = profile.username ? `@${profile.username}` : (profile.isGuest ? 'Mehmon hisobi' : 'Telegram profili');
    $('profile-id').textContent = profile.isGuest ? 'Mehmon' : profile.id;
    $('profile-games').textContent = number(profile.gamesPlayed);
    $('profile-wins').textContent = number(profile.wins);
    $('profile-registered').textContent = date(profile.registeredAt);
    $('profile-credit-detail').textContent = `${number(profile.credits)} kredit`;
    $('stat-games').textContent = number(profile.gamesPlayed);
  }
  function roomTile(room, compact = false) {
    const countdown = room.status === 'countdown' ? 'TAYMER FAOL' : 'O‘YINCHI KUTILMOQDA';
    const free = Number(room.playerCount) < Number(room.maximumPlayers);
    const playerCount = Number(room.playerCount);
    const capacity = Number(room.maximumPlayers);
    const nearFull = capacity - playerCount <= 2;
    const timeLeft = room.countdownEndsAt ? Math.max(0, Math.ceil((Date.parse(room.countdownEndsAt) - Date.now()) / 1000)) : null;
    const pips = Array.from({ length: capacity }, (_, i) => `<i class="${i < playerCount ? 'occupied' : ''}"></i>`).join('');
    return `<article class="room-tile ${compact ? 'compact' : ''} ${room.status === 'countdown' ? 'room-countdown' : 'room-waiting'} ${nearFull ? 'room-near-full' : ''}"><div class="tile-top"><span class="tile-signal ${room.status === 'countdown' ? 'signal-live' : ''}"><i></i>${room.status === 'countdown' ? 'TAYMER' : 'OCHIQ'}</span><span class="micro">#${esc(room.roomCode)}</span></div><h3>${esc(room.ownerName || 'Xona egasi')} <small>JAMOASI</small></h3><div class="room-pips" aria-label="${playerCount}/${capacity} o‘yinchi">${pips}</div><div class="tile-data"><span>O‘YINCHILAR</span><b>${playerCount}/${capacity}</b></div><div class="tile-data"><span>HOLAT</span><b>${room.status === 'countdown' && timeLeft !== null ? `00:${String(timeLeft).padStart(2, '0')} QOLDI` : countdown}</b></div><div class="tile-bottom"><span>${free ? 'QO‘SHILISH MUMKIN' : 'JOYLAR TO‘LDI'}</span><button data-join-room="${Number(room.id)}" ${free ? '' : 'disabled'}>${free ? 'KIRISH ↗' : 'TO‘LA'}</button></div></article>`;
  }
  function shownRooms() {
    const query = state.roomSearch.trim().toLocaleLowerCase('uz-UZ');
    const rooms = state.rooms.filter((room) => {
      const matchesFilter = state.filter === 'all' || room.status === state.filter;
      const matchesSearch = !query || `${room.roomCode} ${room.ownerName || ''}`.toLocaleLowerCase('uz-UZ').includes(query);
      return matchesFilter && matchesSearch;
    });
    if (state.sort === 'newest') return rooms.reverse();
    if (state.sort === 'code') return rooms.sort((a, b) => String(a.roomCode).localeCompare(String(b.roomCode)));
    return rooms.sort((a, b) => Number(b.playerCount) - Number(a.playerCount));
  }
  function renderRooms() {
    const list = shownRooms();
    $('home-room-list').innerHTML = state.rooms.length ? state.rooms.slice(0, 2).map((room) => roomTile(room, true)).join('') : '<div class="empty-inline">Ochiq kanal jim. Birinchi xonani yarating.</div>';
    $('public-room-list').innerHTML = list.map((room) => roomTile(room)).join('');
    $('rooms-empty').hidden = list.length > 0;
    if (!list.length) {
      $('rooms-empty').querySelector('b').textContent = state.roomSearch ? 'Mos xona topilmadi' : 'Signal topilmadi';
      $('rooms-empty').querySelector('p').textContent = state.roomSearch ? 'Xona kodi yoki egasi ismini boshqacha yozib ko‘ring.' : 'Hozircha ochiq xona yo‘q. Birinchi xonani siz yarating.';
    }
  }
  function renderHome(data) {
    const world = data.world || {};
    $('world-open-rooms').textContent = number(world.openRooms);
    $('lobby-open-count').textContent = number(world.openRooms);
    $('stat-players').textContent = number(world.registeredPlayers);
    $('stat-started').textContent = number(world.startedRooms);
    $('stat-spent').textContent = number(world.creditsSpent);
    $('fee-display').textContent = number(data.rules.entryCredits);
    $('rules-fee').textContent = number(data.rules.entryCredits);
    $('wallet-entry-fee').textContent = `${number(data.rules.entryCredits)} kredit / o‘yinchi`;
    $('home-activity').innerHTML = data.recentActivity?.length ? data.recentActivity.map((x) => `<div class="activity-entry"><span>#${esc(x.room_code)}</span><b>−${number(x.amount)} ◆</b><time>${esc(date(x.created_at))}</time></div>`).join('') : 'Hozircha kredit amaliyoti yo‘q.';
  }
  function renderRoom(room) {
    if (!room) return;
    state.currentRoom = room;
    if (room.serverTime) state.offset = Date.parse(room.serverTime) - Date.now();
    $('room-type-label').textContent = room.roomType === 'private' ? 'PRIVATE / TAKLIF ORQALI' : 'PUBLIC / OCHIQ KANAL';
    $('room-code-label').textContent = `#${room.roomCode}`;
    $('owner-name').textContent = room.ownerName || 'Jamoa egasi';
    $('copy-room-code').hidden = room.roomType !== 'private';
    $('player-count').textContent = `${room.playerCount}/${room.maximumPlayers}`;
    $('lobby-entry-cost').textContent = number(room.entryCredits);
    $('minimum-count').textContent = `${room.minimumPlayers} O‘YINCHI`;
    $('game-room-code').textContent = `#${room.roomCode}`;
    $('game-player-count').textContent = `${room.playerCount} o‘yinchi`;
    $('game-entry-cost').textContent = `${number(room.entryCredits)} kredit`;
    $('game-started-at').textContent = room.startedAt ? date(room.startedAt) : 'Vaqt qayd etilmagan';
    $('room-state').textContent = room.status === 'running' ? 'BOSHLANDI' : room.status === 'countdown' ? 'TAYMER' : 'YIG‘ILMOQDA';
    $('room-state').classList.toggle('active-stamp', room.status === 'countdown' || room.status === 'running');
    $('player-list').innerHTML = (room.players || []).map((player, index) => `<div class="roster-row"><span class="roster-index">${String(index + 1).padStart(2, '0')}</span><span class="roster-avatar">${esc(initials(player.firstName))}</span><span class="roster-name">${esc(player.firstName || 'O‘yinchi')} ${player.isOwner ? '<i>EGASI</i>' : ''}${player.id === state.profile?.id ? '<small> SIZ</small>' : ''}<small>${player.username ? '@' + esc(player.username) : 'PANOH IZLOVCHISI'}</small></span><span class="roster-ready ${player.isReady ? 'is-ready' : ''}">${player.isReady ? '● READY' : 'KUTMOQDA'}</span></div>`).join('');
    const waiting = room.status !== 'running';
    $('lobby-actions').hidden = !waiting;
    $('started-card').hidden = waiting;
    $('lobby-hint').hidden = !waiting;
    const self = (room.players || []).find((p) => p.id === state.profile?.id);
    $('ready-button').disabled = !self || room.status !== 'countdown' || self.isReady;
    $('ready-button').innerHTML = self?.isReady ? '✓ &nbsp; TAYYOR' : '● &nbsp; READY';
    $('lobby-hint').textContent = room.status === 'countdown' ? 'Hamma READY bo‘lsa, xona ertaroq boshlanadi. Istalgan vaqtda chiqishingiz mumkin.' : `Kamida ${room.minimumPlayers} o‘yinchi kerak. Istalgan vaqtda xonadan chiqing.`;
    renderCountdown();
  }
  function renderCountdown() {
    const room = state.currentRoom;
    if (!room || room.status !== 'countdown' || !room.countdownEndsAt) {
      $('countdown').textContent = room?.status === 'running' ? '00:00' : '—:—';
      $('countdown-caption').textContent = room?.status === 'running' ? 'Boshlanish tekshirildi' : '4 o‘yinchi kutilmoqda';
      $('countdown-progress').style.transform = 'scaleX(1)'; return;
    }
    const remain = Math.max(0, Math.ceil((Date.parse(room.countdownEndsAt) - (Date.now() + state.offset)) / 1000));
    $('countdown').textContent = `00:${String(remain).padStart(2, '0')}`;
    $('countdown-caption').textContent = remain ? 'Kredit tekshiruvigacha' : 'Server tekshiruvi kutilmoqda';
    const total = Number(state.rules?.countdownSeconds || 30);
    $('countdown-progress').style.transform = `scaleX(${Math.max(0, Math.min(1, remain / total))})`;
  }
  async function bootstrap() {
    const data = await api('/api/bootstrap'); state.profile = data.profile; state.rules = data.rules; state.world = data.world; state.rooms = data.rooms || [];
    renderProfile(state.profile); renderHome(data); renderRooms();
    if (data.currentRoom) {
      renderRoom(data.currentRoom);
      if (state.page === 'home' || state.page === 'lobby' || state.page === 'room') navigate(data.currentRoom.status === 'running' ? 'game' : 'room');
    }
    else if (state.page === 'room') navigate('home');
    return data;
  }
  async function action(button, job) {
    if (button) button.disabled = true;
    try { await job(); } catch (error) { toast(error.message); }
    finally { if (button?.isConnected) button.disabled = false; }
  }
  async function createRoom(type, button) {
    await action(button, async () => { const { room } = await api('/api/rooms', 'POST', { roomType: type }); renderRoom(room); $('create-dialog').close(); navigate('room'); tg?.HapticFeedback?.notificationOccurred('success'); });
  }
  async function joinRoom(id, button) {
    await action(button, async () => { const { room } = await api(`/api/rooms/${encodeURIComponent(id)}/join`, 'POST', {}); renderRoom(room); navigate('room'); });
  }
  async function leaveRoom(button) {
    const id = state.currentRoom?.id; if (!id) return navigate('home');
    await action(button, async () => { await api(`/api/rooms/${encodeURIComponent(id)}/leave`, 'POST', {}); state.currentRoom = null; navigate('lobby'); toast('Xonadan chiqdingiz.'); await bootstrap(); });
  }
  async function refreshWallet() {
    await action(null, async () => {
      const data = await api('/api/wallet'); $('wallet-credits').textContent = number(data.credits); $('header-credits').textContent = number(data.credits);
      $('wallet-list').innerHTML = data.transactions.map((t) => `<article class="data-row"><span class="ledger-mark">−</span><div><b>O‘yin boshlanishi</b><small>#${esc(t.roomCode)} · ${esc(date(t.createdAt))}</small></div><strong>−${number(t.amount)} ◆</strong></article>`).join('');
      $('wallet-empty').hidden = data.transactions.length > 0;
    });
  }
  async function refreshHistory() {
    await action(null, async () => {
      const { games } = await api('/api/history');
      $('history-list').innerHTML = games.map((g, i) => `<article class="history-card"><span class="history-index">${String(i + 1).padStart(2, '0')}</span><div class="history-main"><div><span class="micro">${g.roomType === 'private' ? 'PRIVATE BUNKER' : 'PUBLIC BUNKER'}</span><h2>#${esc(g.roomCode)}</h2></div><span class="history-status">${g.status === 'running' ? 'BOSHLANGAN' : 'ISHTIROK'}</span></div><div class="history-meta"><span>${esc(date(g.startedAt || g.joinedAt))}</span><b>${g.creditsSpent ? '−' + number(g.creditsSpent) + ' ◆' : 'To‘lov qaydi yo‘q'}</b><span>Natija qayd etilmagan</span></div></article>`).join('');
      $('history-empty').hidden = games.length > 0;
    });
  }
  async function refreshLeaderboard() {
    await action(null, async () => {
      const { players } = await api('/api/leaderboard');
      $('leaderboard-list').innerHTML = players.map((p, i) => `<article class="leader-row"><span class="rank">${String(i + 1).padStart(2, '0')}</span><span class="leader-avatar">${esc(initials(p.firstName))}</span><span class="leader-name"><b>${esc(p.firstName)}</b><small>${p.username ? '@' + esc(p.username) : p.id < 0 ? 'Mehmon' : 'ID ' + esc(p.id)}</small></span><b class="leader-games">${number(p.gamesPlayed)}</b><b class="leader-wins">${number(p.wins)}</b></article>`).join('');
      $('leaderboard-empty').hidden = players.length > 0;
    });
  }
  function connectSocket() {
    if (!window.io) return;
    state.socket = window.io({ auth: initData ? { initData } : {}, withCredentials: true, transports: ['websocket', 'polling'] });
    state.socket.on('connect', async () => { connection(true); try { const { room } = await api('/api/rooms/current'); if (room) { renderRoom(room); if (state.page === 'home' || state.page === 'lobby' || state.page === 'room') navigate(room.status === 'running' ? 'game' : 'room'); } } catch (e) { toast(e.message); } });
    state.socket.on('disconnect', () => connection(false, 'QAYTA ULANMOQDA'));
    state.socket.on('connect_error', () => connection(false, 'ALOQA XATOSI'));
    state.socket.on('room:update', (room) => { state.currentRoom = room; renderRoom(room); if (state.page === 'room' || room.status === 'running') navigate(room.status === 'running' ? 'game' : 'room'); bootstrap().catch(() => {}); });
    state.socket.on('rooms:public', (rooms) => { state.rooms = rooms || []; renderRooms(); });
    state.socket.on('room:left', () => { state.currentRoom = null; navigate('lobby'); toast('Xonadan chiqdingiz.'); bootstrap().catch(() => {}); });
    state.socket.on('room:removed', (message) => { state.currentRoom = null; navigate('lobby'); toast(`Xonadan chiqarildingiz: ${message.reason} Kerak: ${message.requiredCredits} kredit.`); bootstrap().catch(() => {}); });
  }
  function bind() {
    document.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.page)));
    $('brand-home').onclick = () => navigate('home'); $('play-now').onclick = () => navigate('lobby'); $('avatar-mini').onclick = () => navigate('profile'); $('balance-chip').onclick = () => navigate('wallet');
    $('create-open').onclick = () => $('create-dialog').showModal(); $('empty-create').onclick = () => $('create-dialog').showModal();
    $('create-home').onclick = () => { navigate('lobby'); $('create-dialog').showModal(); };
    $('portal-find').onclick = () => navigate('lobby');
    $('portal-create').onclick = () => { navigate('lobby'); $('create-dialog').showModal(); };
    $('explore-world').onclick = () => $('world-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('quick-find').onclick = () => { $('lobby-toolbar').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    $('quick-code').onclick = () => { $('private-entry').scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => $('private-code').focus({ preventScroll: true }), 350); };
    document.querySelectorAll('[data-create]').forEach((b) => b.onclick = () => createRoom(b.dataset.create, b));
    document.querySelectorAll('[data-filter]').forEach((b) => b.onclick = () => { state.filter = b.dataset.filter; document.querySelectorAll('[data-filter]').forEach((x) => x.classList.toggle('selected', x === b)); renderRooms(); });
    $('room-sort').onchange = (e) => { state.sort = e.target.value; renderRooms(); };
    $('room-search').addEventListener('input', (event) => { state.roomSearch = event.currentTarget.value; renderRooms(); });
    $('refresh-rooms').onclick = (e) => action(e.currentTarget, async () => { const { rooms } = await api('/api/rooms/public'); state.rooms = rooms; renderRooms(); });
    $('public-room-list').onclick = (e) => { const b = e.target.closest('[data-join-room]'); if (b) joinRoom(b.dataset.joinRoom, b); };
    $('home-room-list').onclick = (e) => { const b = e.target.closest('[data-join-room]'); if (b) joinRoom(b.dataset.joinRoom, b); };
    $('join-private-form').onsubmit = (e) => { e.preventDefault(); const button = e.currentTarget.querySelector('button'); action(button, async () => { const { room } = await api('/api/rooms/join-private', 'POST', { code: $('private-code').value.trim().toUpperCase() }); $('private-code').value = ''; renderRoom(room); navigate('room'); }); };
    $('ready-button').onclick = (e) => action(e.currentTarget, async () => { const { room } = await api(`/api/rooms/${state.currentRoom.id}/ready`, 'POST', {}); if (room) renderRoom(room); tg?.HapticFeedback?.impactOccurred('light'); });
    $('leave-lobby').onclick = (e) => leaveRoom(e.currentTarget); $('room-back').onclick = () => navigate('lobby');
    $('copy-room-code').onclick = async () => { const code = state.currentRoom?.roomCode; if (!code) return; try { await navigator.clipboard.writeText(code); toast('Xona kodi nusxalandi.'); } catch { toast(`Xona kodi: ${code}`); } };
    $('wallet-refresh').onclick = refreshWallet; $('history-refresh').onclick = refreshHistory; $('leaderboard-refresh').onclick = refreshLeaderboard;
    $('retry-auth').onclick = () => location.reload(); $('create-dialog').addEventListener('click', (e) => { if (e.target === $('create-dialog')) $('create-dialog').close(); });
    tg?.BackButton?.onClick(() => navigate(state.page === 'room' ? 'lobby' : 'home'));
    setInterval(renderCountdown, 250); setInterval(() => { if (document.visibilityState === 'visible') bootstrap().catch(() => {}); }, 30_000);
  }
  function snow() {
    const canvas = $('snow'), ctx = canvas.getContext('2d'); if (!ctx || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let w = 0, h = 0, flakes = [];
    function resize() { const dpr = Math.min(devicePixelRatio || 1, 1.5); w = innerWidth; h = innerHeight; canvas.width = w * dpr; canvas.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); flakes = Array.from({ length: Math.min(64, Math.floor(w / 8)) }, () => ({ x: Math.random() * w, y: Math.random() * h, r: .4 + Math.random() * 1.4, v: .2 + Math.random() * .6, drift: (Math.random() - .5) * .24, a: .12 + Math.random() * .4 })); }
    function frame() { ctx.clearRect(0, 0, w, h); const wind = Math.sin(performance.now() / 3200) * .42; for (const f of flakes) { ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 7); ctx.fillStyle = `rgba(219,237,242,${f.a})`; ctx.fill(); f.y += f.v; f.x += f.drift + wind; if (f.y > h) { f.y = -2; f.x = Math.random() * w; } } requestAnimationFrame(frame); }
    resize(); addEventListener('resize', resize, { passive: true }); frame();
  }
  async function boot() {
    bind(); snow(); tg?.ready(); tg?.expand(); tg?.setHeaderColor?.('#07111b'); tg?.setBackgroundColor?.('#07111b'); tg?.enableClosingConfirmation?.();
    const hero = document.querySelector('.hero');
    const heroArt = document.querySelector('.hero-art');
    if (hero && heroArt && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      hero.addEventListener('pointermove', (event) => {
        const bounds = hero.getBoundingClientRect();
        const x = (event.clientX - bounds.left) / bounds.width - .5;
        const y = (event.clientY - bounds.top) / bounds.height - .5;
        heroArt.style.setProperty('--far-x', `${x * -9}px`);
        heroArt.style.setProperty('--far-y', `${y * -6}px`);
        heroArt.style.setProperty('--mid-x', `${x * -5}px`);
        heroArt.style.setProperty('--mid-y', `${y * -3}px`);
        heroArt.style.setProperty('--mountain-x', `${x * 6}px`);
        heroArt.style.setProperty('--mountain-y', `${y * 4}px`);
        heroArt.style.setProperty('--near-x', `${x * 13}px`);
        heroArt.style.setProperty('--near-y', `${y * 9}px`);
      });
      hero.addEventListener('pointerleave', () => {
        heroArt.style.setProperty('--far-x', '0px'); heroArt.style.setProperty('--far-y', '0px');
        heroArt.style.setProperty('--mid-x', '0px'); heroArt.style.setProperty('--mid-y', '0px');
        heroArt.style.setProperty('--mountain-x', '0px'); heroArt.style.setProperty('--mountain-y', '0px');
        heroArt.style.setProperty('--near-x', '0px'); heroArt.style.setProperty('--near-y', '0px');
      });
    }
    try { await bootstrap(); connectSocket(); connection(false, 'ULANMOQDA'); } catch (e) { $('fatal-panel').hidden = false; toast(e.message); connection(false, 'TASDIQ XATOSI'); }
  }
  boot();
})();
