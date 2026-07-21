const socket = io();

// Durum değişkenleri
let playerName = '';
let currentRoomId = null;
let isHost = false;
let myRole = null;
let currentPhase = '';
let selectedTargetId = null;
let alivePlayers = [];

// DOM Elementleri - Ekranlar
const screens = {
    welcome: document.getElementById('screen-welcome'),
    menu: document.getElementById('screen-menu'),
    create: document.getElementById('screen-create'),
    rooms: document.getElementById('screen-rooms'),
    lobby: document.getElementById('screen-lobby'),
    roleReveal: document.getElementById('screen-role-reveal'),
    day: document.getElementById('screen-day'),
    night: document.getElementById('screen-night'),
    morning: document.getElementById('screen-morning'),
    voting: document.getElementById('screen-voting'),
    votingResults: document.getElementById('screen-voting-results'),
    gameover: document.getElementById('screen-gameover')
};

function showScreen(screenName) {
    Object.values(screens).forEach(s => {
        if(s) s.classList.remove('active');
    });
    if(screens[screenName]) screens[screenName].classList.add('active');
}

// ================= Hoşgeldin =================
document.getElementById('btn-login').addEventListener('click', () => {
    let name = document.getElementById('player-name-input').value.trim();
    if(!name) name = 'Oyuncu';
    playerName = name;
    socket.emit('set-name', { name });
});

socket.on('name-set', (res) => {
    if(res.success) {
        document.getElementById('display-name').textContent = playerName;
        showScreen('menu');
    }
});

// ================= Menü =================
document.getElementById('btn-create-menu').addEventListener('click', () => showScreen('create'));
document.getElementById('btn-list-menu').addEventListener('click', () => {
    socket.emit('get-rooms');
    showScreen('rooms');
});
document.querySelectorAll('.btn-back').forEach(btn => {
    btn.addEventListener('click', () => showScreen('menu'));
});

// ================= Oda Oluştur =================
const vampBtns = document.querySelectorAll('.vamp-count-btn');
let selectedVampCount = 1;
vampBtns.forEach(btn => {
    btn.addEventListener('click', (e) => {
        vampBtns.forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        selectedVampCount = parseInt(e.target.dataset.val);
    });
});

document.getElementById('btn-create-room').addEventListener('click', () => {
    const roomName = document.getElementById('create-room-name').value.trim();
    if(!roomName) return alert('Oda ismi girin');
    const password = document.getElementById('create-room-password').value;
    const roles = {
        doctor: document.getElementById('role-doctor').checked,
        hunter: document.getElementById('role-hunter').checked,
        detective: document.getElementById('role-detective').checked
    };
    socket.emit('create-room', { roomName, password, vampireCount: selectedVampCount, roles });
});

// ================= Odaları Gör =================
let cachedRooms = [];

socket.on('rooms-list', (rooms) => {
    cachedRooms = rooms;
    renderRooms(rooms);
});

document.getElementById('search-room-input').addEventListener('input', (e) => {
    const term = e.target.value.toLowerCase();
    const filtered = cachedRooms.filter(r => r.name.toLowerCase().includes(term));
    renderRooms(filtered);
});

function renderRooms(rooms) {
    const container = document.getElementById('room-list-container');
    container.innerHTML = '';
    if(rooms.length === 0) {
        container.innerHTML = '<p style="text-align:center; color:gray">Henüz oda yok veya bulunamadı.</p>';
        return;
    }
    rooms.forEach(r => {
        const div = document.createElement('div');
        div.className = 'room-item-card';
        div.innerHTML = `
            <div class="room-info">
                <h3>${r.name}</h3>
                <div class="room-stats">
                    <span>👤 ${r.hostName || 'Bilinmiyor'}</span>
                    <span>👥 ${r.playerCount}/15</span>
                    <span>🎮 Vampir Köylü</span>
                </div>
            </div>
            <button class="btn-join ${r.hasPassword ? 'btn-red' : 'btn-green'}">${r.hasPassword ? '🔒 Şifreli' : 'Katıl'}</button>
        `;
        
        div.querySelector('.btn-join').addEventListener('click', (e) => {
            e.stopPropagation();
            if(r.hasPassword) {
                pendingJoinRoomId = r.id;
                document.getElementById('password-modal').classList.remove('hidden');
            } else {
                socket.emit('join-room', { roomId: r.id, password: '' });
            }
        });
        container.appendChild(div);
    });
}

document.getElementById('btn-join-cancel').addEventListener('click', () => {
    document.getElementById('password-modal').classList.add('hidden');
});
document.getElementById('btn-join-submit').addEventListener('click', () => {
    const pw = document.getElementById('join-password').value;
    document.getElementById('password-modal').classList.add('hidden');
    socket.emit('join-room', { roomId: pendingJoinRoomId, password: pw });
});

// ================= Lobi =================
socket.on('room-joined', (data) => {
    currentRoomId = data.roomId;
    isHost = data.isHost;
    document.getElementById('lobby-room-name').textContent = data.roomName;
    updateLobbyPlayers(data.players);
    document.getElementById('lobby-chat-messages').innerHTML = ''; // temizle
    
    const btnStart = document.getElementById('btn-start-game');
    const waitText = document.getElementById('lobby-wait-text');
    if(isHost) {
        btnStart.classList.remove('hidden');
        waitText.classList.add('hidden');
    } else {
        btnStart.classList.add('hidden');
        waitText.classList.remove('hidden');
    }
    showScreen('lobby');
});

socket.on('room-updated', (data) => updateLobbyPlayers(data.players));

function updateLobbyPlayers(players) {
    document.getElementById('lobby-player-count').textContent = players.length;
    const ul = document.getElementById('lobby-players-list');
    ul.innerHTML = '';
    players.forEach(p => {
        const li = document.createElement('li');
        li.textContent = p.name + (p.id === socket.id ? ' (Sen)' : '');
        ul.appendChild(li);
    });
}

document.getElementById('btn-leave-room').addEventListener('click', () => {
    socket.emit('leave-room');
    showScreen('menu');
});

// ================= Sohbet Ortak =================
function addChatMessage(containerId, data) {
    const container = document.getElementById(containerId);
    const div = document.createElement('div');
    const timeStr = data.time ? `<span style="font-size: 10px; color: #64748b; margin-left: 5px;">${data.time}</span>` : '';
    if(data.type === 'system') {
        div.className = 'chat-msg msg-sys';
        div.innerHTML = `${data.message} ${timeStr}`;
    } else {
        const isMe = data.senderId === socket.id;
        div.className = `chat-msg ${isMe ? 'msg-me' : 'msg-other'}`;
        div.innerHTML = `<div class="msg-sender">${isMe ? 'Sen' : data.sender} ${timeStr}</div><div>${data.message}</div>`;
    }
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
}

document.getElementById('btn-lobby-send').addEventListener('click', () => {
    const input = document.getElementById('lobby-chat-input');
    if(input.value) { socket.emit('chat-message', { message: input.value }); input.value = ''; }
});
socket.on('chat-message', (data) => addChatMessage(currentPhase === 'day' ? 'day-chat-messages' : 'lobby-chat-messages', data));

// ================= Oyun Başlangıcı & Roller =================
document.getElementById('btn-start-game').addEventListener('click', () => socket.emit('start-game'));

socket.on('game-starting', () => {
    showScreen('roleReveal');
    document.getElementById('role-rolling').classList.remove('hidden');
    document.getElementById('role-result').classList.add('hidden');
});

socket.on('role-assigned', (data) => {
    myRole = data.role;
    document.getElementById('role-rolling').classList.add('hidden');
    const res = document.getElementById('role-result');
    res.classList.remove('hidden');
    
    const nameEl = document.getElementById('reveal-role-name');
    const descEl = document.getElementById('reveal-role-desc');
    
    descEl.textContent = data.description || '';
    nameEl.className = 'role-name-display glow pulse-text';
    
    if(myRole === 'vampire') { nameEl.textContent = 'VAMPİR'; nameEl.style.color = 'var(--vampire)'; }
    else if(myRole === 'doctor') { nameEl.textContent = 'DOKTOR'; nameEl.style.color = 'var(--doctor)'; }
    else if(myRole === 'hunter') { nameEl.textContent = 'AVCI'; nameEl.style.color = 'var(--hunter)'; }
    else if(myRole === 'detective') { nameEl.textContent = 'DEDEKTİF'; nameEl.style.color = 'var(--detective)'; }
    else { nameEl.textContent = 'KÖYLÜ'; nameEl.style.color = 'var(--villager)'; nameEl.classList.remove('glow', 'pulse-text'); }
});

document.getElementById('btn-ready-role').addEventListener('click', () => {
    // Sadece UI'ı kapatıp bekler
    document.getElementById('role-result').innerHTML = '<h2>Oyun Başlıyor...</h2>';
});

// Rol Hatırlatma Modalı İşlevleri
document.getElementById('btn-show-role').addEventListener('click', () => {
    if(!myRole) return;
    const nameEl = document.getElementById('reminder-role-name');
    const descEl = document.getElementById('reminder-role-desc');
    
    if(myRole === 'vampire') { nameEl.textContent = 'VAMPİR'; nameEl.style.color = 'var(--vampire)'; descEl.textContent = 'Sen bir Vampirsin! Her gece bir köylüyü öldürebilirsin. Diğer vampirlerle birlikte hareket et.'; }
    else if(myRole === 'doctor') { nameEl.textContent = 'DOKTOR'; nameEl.style.color = 'var(--doctor)'; descEl.textContent = 'Sen bir Doktorsun! Her gece bir kişiyi vampir saldırısından koruyabilirsin. Kendini sadece bir kez koruyabilirsin.'; }
    else if(myRole === 'hunter') { nameEl.textContent = 'AVCI'; nameEl.style.color = 'var(--hunter)'; descEl.textContent = 'Sen bir Avcısın! Gece bir kişiyi seçerek vampir olup olmadığını test edebilirsin. Vampirse onu öldürürsün, değilse sen ölürsün! Tek hakkın var.'; }
    else if(myRole === 'detective') { nameEl.textContent = 'DEDEKTİF'; nameEl.style.color = 'var(--detective)'; descEl.textContent = 'Sen bir Dedektifsin! Gece bir kişiyi soruşturarak vampir olup olmadığını öğrenebilirsin. 2 hakkın var.'; }
    else { nameEl.textContent = 'KÖYLÜ'; nameEl.style.color = 'var(--villager)'; descEl.textContent = 'Sen bir Köylüsün! Gündüz tartışmalarında vampirleri bulmaya çalış.'; }

    document.getElementById('role-reminder-modal').classList.remove('hidden');
});

document.getElementById('btn-close-reminder').addEventListener('click', () => {
    document.getElementById('role-reminder-modal').classList.add('hidden');
});

// ================= Gündüz Fazı =================
let timerInterval;
socket.on('day-chat', (data) => {
    currentPhase = 'day';
    showScreen('day');
    document.getElementById('day-round-info').textContent = `(Tur ${data.round})`;
    document.getElementById('btn-day-ready').classList.remove('hidden');
    startTimer(data.endTime, 'day-timer');
});

document.getElementById('btn-day-send').addEventListener('click', () => {
    const input = document.getElementById('day-chat-input');
    if(input.value) { socket.emit('chat-message', { message: input.value }); input.value = ''; }
});

document.getElementById('btn-day-ready').addEventListener('click', () => {
    socket.emit('day-ready');
    document.getElementById('btn-day-ready').classList.add('hidden');
});

function startTimer(endTimeMs, elementId) {
    clearInterval(timerInterval);
    const el = document.getElementById(elementId);
    
    function update() {
        let timeLeft = Math.floor((endTimeMs - Date.now()) / 1000);
        if (timeLeft < 0) timeLeft = 0;
        let m = Math.floor(timeLeft / 60);
        let s = timeLeft % 60;
        el.textContent = `${m.toString().padStart(2,'0')}:${s.toString().padStart(2,'0')}`;
        if(timeLeft <= 0) clearInterval(timerInterval);
    }
    
    update();
    timerInterval = setInterval(update, 1000);
}

// ================= Oylama Fazı =================
socket.on('vote-start', (data) => {
    currentPhase = 'voting';
    showScreen('voting');
    startTimer(data.endTime, 'vote-timer');
    
    document.getElementById('btn-vote-submit').classList.remove('hidden');
    document.getElementById('btn-vote-skip').classList.remove('hidden');
    renderUserList('voting-user-list', data.players, (id) => {
        // Just highlight, no auto emit
    });
});

document.getElementById('btn-vote-skip').addEventListener('click', () => {
    socket.emit('day-vote', { targetId: 'skip' });
    document.getElementById('btn-vote-submit').classList.add('hidden');
    document.getElementById('btn-vote-skip').classList.add('hidden');
});

document.getElementById('btn-vote-submit').addEventListener('click', () => {
    if(!selectedTargetId) return alert('Kimi asacağınızı seçmelisiniz!');
    socket.emit('day-vote', { targetId: selectedTargetId });
    document.getElementById('btn-vote-submit').classList.add('hidden');
    document.getElementById('btn-vote-skip').classList.add('hidden');
});

socket.on('vote-results', (data) => {
    currentPhase = 'voting-results';
    showScreen('votingResults');
    clearInterval(timerInterval);
    
    const textEl = document.getElementById('vote-result-text');
    if (data.maxVotes === 0) {
        textEl.innerHTML = 'KİMSE OY ALMADI.<br><span style="font-size:20px; color:white;">Kimse asılmadı.</span>';
        textEl.style.color = 'var(--text-muted)';
    } else if (data.isTie || !data.executedName) {
        textEl.innerHTML = 'EŞİTLİK ÇIKTI!<br><span style="font-size:20px; color:white;">Kimse asılmadı.</span>';
        textEl.style.color = 'white';
    } else {
        textEl.innerHTML = `${data.executedName} ASILDI!<br><span style="font-size:20px; color:white;">(${data.maxVotes} Oy)</span>`;
        textEl.style.color = 'var(--primary)';
    }
});

// ================= Gece Fazı =================
socket.on('night-start', () => {
    currentPhase = 'night';
    showScreen('night');
    hideAllNightViews();
    document.getElementById('night-waiting').classList.remove('hidden');
    document.getElementById('night-wait-message').textContent = 'Gece çöküyor...';
});

socket.on('waiting-message', (data) => {
    hideAllNightViews();
    document.getElementById('night-waiting').classList.remove('hidden');
    document.getElementById('night-wait-message').textContent = data.message;
});

function hideAllNightViews() {
    ['night-waiting', 'night-vampire', 'night-doctor', 'night-hunter', 'night-detective'].forEach(id => {
        document.getElementById(id).classList.add('hidden');
    });
}

function renderUserList(containerId, players, selectCallback) {
    const container = document.getElementById(containerId);
    container.innerHTML = '';
    selectedTargetId = null;
    players.forEach(p => {
        const div = document.createElement('div');
        div.className = 'user-item';
        div.textContent = p.name;
        div.onclick = () => {
            Array.from(container.children).forEach(c => c.classList.remove('selected'));
            div.classList.add('selected');
            selectedTargetId = p.id;
            if(selectCallback) selectCallback(p.id);
        };
        container.appendChild(div);
    });
}

window.toggleUserList = (roleType) => {
    const list = document.getElementById(`${roleType}-user-list`);
    list.classList.toggle('hidden');
};

// Vampir
socket.on('vampire-turn', (data) => {
    hideAllNightViews();
    document.getElementById('night-vampire').classList.remove('hidden');
    document.getElementById('btn-vampire-ready').classList.remove('hidden');
    document.getElementById('vampire-chat-area').classList.remove('hidden');
    renderUserList('vampire-user-list', data.players, (id) => socket.emit('vampire-select', { targetId: id }));
});

document.getElementById('btn-vampire-ready').addEventListener('click', () => {
    if(!selectedTargetId) return alert('Bir kurban seçmelisin!');
    socket.emit('vampire-ready');
    const btn = document.getElementById('btn-vampire-ready');
    btn.textContent = 'HEDEF ONAYLANDI (HAZIR)';
    btn.style.background = 'var(--vampire)';
});

document.getElementById('btn-vamp-send').addEventListener('click', () => {
    const input = document.getElementById('vamp-chat-input');
    if(input.value) { socket.emit('vampire-chat', { message: input.value }); input.value = ''; }
});

socket.on('vampire-chat-message', (data) => {
    addChatMessage('vamp-chat-messages', data);
});

// Doktor
socket.on('doctor-turn', (data) => {
    hideAllNightViews();
    document.getElementById('night-doctor').classList.remove('hidden');
    document.getElementById('btn-doctor-ready').classList.remove('hidden');
    renderUserList('doctor-user-list', data.players, (id) => socket.emit('doctor-select', { targetId: id }));
});

document.getElementById('btn-doctor-ready').addEventListener('click', () => {
    if(!selectedTargetId) return alert('Kimi koruyacağını seçmedin!');
    socket.emit('doctor-ready');
    document.getElementById('btn-doctor-ready').classList.add('hidden');
});

socket.on('doctor-target-confirmed', (data) => {
    const btn = document.getElementById('btn-doctor-ready');
    btn.textContent = `${data.name} KORUNUYOR (HAZIR)`;
    btn.style.background = 'var(--doctor)';
});

// Avcı
socket.on('hunter-turn', (data) => {
    hideAllNightViews();
    document.getElementById('night-hunter').classList.remove('hidden');
    renderUserList('hunter-user-list', data.players, (id) => {
        if(confirm('Emin misin? Yanlış kişi ise sen ölürsün!')) {
            socket.emit('hunter-select', { targetId: id });
            hideAllNightViews();
            document.getElementById('night-waiting').classList.remove('hidden');
            document.getElementById('night-wait-message').textContent = 'Ateş edildi...';
        }
    });
});
document.getElementById('btn-hunter-skip').addEventListener('click', () => {
    socket.emit('hunter-skip');
    hideAllNightViews();
    document.getElementById('night-waiting').classList.remove('hidden');
});
socket.on('hunter-result', (data) => alert(data.message)); // basit alert yeterli

// Dedektif
socket.on('detective-turn', (data) => {
    hideAllNightViews();
    document.getElementById('night-detective').classList.remove('hidden');
    document.getElementById('detective-chances').textContent = `Kalan hak: ${data.remainingChances}`;
    renderUserList('detective-user-list', data.players, (id) => socket.emit('detective-select', { targetId: id }));
});
document.getElementById('btn-detective-skip').addEventListener('click', () => {
    socket.emit('detective-skip');
    hideAllNightViews();
    document.getElementById('night-waiting').classList.remove('hidden');
});
socket.on('detective-result', (data) => {
    document.getElementById('detective-result-modal').classList.remove('hidden');
    const text = document.getElementById('det-result-text');
    if(data.isVampire) { text.textContent = 'VAMPİR!'; text.style.color = 'var(--vampire)'; }
    else { text.textContent = `Vampir değil. Kalan hak: ${data.remainingChances}`; text.style.color = 'white'; }
});
document.getElementById('btn-det-ok').addEventListener('click', () => {
    document.getElementById('detective-result-modal').classList.add('hidden');
    hideAllNightViews();
    document.getElementById('night-waiting').classList.remove('hidden');
});

// ================= Sabah =================
socket.on('morning-results', (data) => {
    currentPhase = 'morning';
    showScreen('morning');
    const list = document.getElementById('morning-deaths');
    list.innerHTML = '';
    if(!data.deaths || data.deaths.length === 0) {
        list.innerHTML = '<div class="death-item" style="color:white">Dün gece kimse ölmedi.</div>';
    } else {
        data.deaths.forEach(d => {
            list.innerHTML += `<div class="death-item">🩸 ${d.name} ÖLDÜ</div>`;
        });
    }
});

// ================= Oyun Sonu =================
socket.on('game-over', (data) => {
    currentPhase = 'gameover';
    clearInterval(timerInterval);
    showScreen('gameover');
    
    const title = document.getElementById('winner-team');
    if(data.winner === 'vampires') {
        title.textContent = 'VAMPİRLER KAZANDI!';
        title.style.color = 'var(--vampire)';
    } else {
        title.textContent = 'KÖYLÜLER KAZANDI!';
        title.style.color = 'white';
    }
    
    const ul = document.getElementById('winners-list');
    ul.innerHTML = '';
    data.winnerNames.forEach(n => {
        ul.innerHTML += `<li>${n}</li>`;
    });

    const allRolesUl = document.getElementById('all-roles-list');
    allRolesUl.innerHTML = '';
    if(data.allPlayers) {
        data.allPlayers.forEach(p => {
            let roleColor = 'var(--villager)';
            let roleTR = 'Köylü';
            if(p.role === 'vampire') { roleColor = 'var(--vampire)'; roleTR = 'Vampir'; }
            else if(p.role === 'doctor') { roleColor = 'var(--doctor)'; roleTR = 'Doktor'; }
            else if(p.role === 'hunter') { roleColor = 'var(--hunter)'; roleTR = 'Avcı'; }
            else if(p.role === 'detective') { roleColor = 'var(--detective)'; roleTR = 'Dedektif'; }

            const li = document.createElement('li');
            li.style.marginBottom = '5px';
            li.innerHTML = `<strong>${p.name}</strong> <span style="color:${roleColor}">- ${roleTR}</span>`;
            allRolesUl.appendChild(li);
        });
    }
});

document.getElementById('btn-back-to-menu').addEventListener('click', () => {
    socket.emit('leave-room');
    showScreen('menu');
});

// Hatalar
socket.on('error', (err) => alert(err.message));
