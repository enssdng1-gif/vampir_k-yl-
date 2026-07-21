const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3000;

// --- Static files ---
app.use(express.static(path.join(__dirname, 'public')));

// --- Data Structures ---
// rooms = Map<roomId, Room>
const rooms = new Map();
// socketNames = Map<socketId, name>
const socketNames = new Map();
// socketRooms = Map<socketId, roomId>
const socketRooms = new Map();

// --- Helpers ---

function generateRoomId() {
  let id;
  do {
    id = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(id));
  return id;
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getAlivePlayers(room) {
  return [...room.players.values()].filter(p => p.alive);
}

function getAliveVampires(room) {
  return getAlivePlayers(room).filter(p => p.role === 'vampire');
}

function getAliveNonVampires(room) {
  return getAlivePlayers(room).filter(p => p.role !== 'vampire');
}

function getAliveVillagerSide(room) {
  // Everyone who is not a vampire counts as villager side
  return getAlivePlayers(room).filter(p => p.role !== 'vampire');
}

function getPlayerById(room, id) {
  return room.players.get(id);
}

function getRoleDescription(role) {
  const descriptions = {
    vampire: 'Sen bir Vampirsin! Her gece bir köylüyü öldürebilirsin. Diğer vampirlerle birlikte hareket et.',
    villager: 'Sen bir Köylüsün! Gündüz tartışmalarında vampirleri bulmaya çalış.',
    doctor: 'Sen bir Doktorsun! Her gece bir kişiyi vampir saldırısından koruyabilirsin. Kendini sadece bir kez koruyabilirsin.',
    hunter: 'Sen bir Avcısın! Gece bir kişiyi seçerek vampir olup olmadığını test edebilirsin. Vampirse onu öldürürsün, değilse sen ölürsün! Tek hakkın var.',
    detective: 'Sen bir Dedektifsin! Gece bir kişiyi soruşturarak vampir olup olmadığını öğrenebilirsin. 2 hakkın var.'
  };
  return descriptions[role] || '';
}

function playersListForClient(room) {
  return [...room.players.values()].map(p => ({ id: p.id, name: p.name }));
}

function alivePlayersListForClient(room) {
  return getAlivePlayers(room).map(p => ({ id: p.id, name: p.name }));
}

function clearGameTimer(room) {
  if (room.gameState && room.gameState.timer) {
    clearTimeout(room.gameState.timer);
    room.gameState.timer = null;
  }
}

function removePlayerFromRoom(socket) {
  const roomId = socketRooms.get(socket.id);
  if (!roomId) return;

  const room = rooms.get(roomId);
  if (!room) {
    socketRooms.delete(socket.id);
    return;
  }

  const player = room.players.get(socket.id);
  const playerName = player ? player.name : 'Bilinmeyen';

  socket.leave(roomId);
  room.players.delete(socket.id);
  socketRooms.delete(socket.id);

  console.log(`[Room ${roomId}] ${playerName} ayrıldı. Kalan: ${room.players.size}`);

  if (room.players.size === 0) {
    clearGameTimer(room);
    rooms.delete(roomId);
    console.log(`[Room ${roomId}] Oda silindi (boş).`);
    return;
  }

  // Host transfer
  if (room.hostId === socket.id) {
    const firstPlayer = room.players.keys().next().value;
    room.hostId = firstPlayer;
    console.log(`[Room ${roomId}] Yeni host: ${room.players.get(firstPlayer).name}`);
  }

  // Notify room
  io.to(roomId).emit('player-left', { name: playerName });
  io.to(roomId).emit('room-updated', { players: playersListForClient(room) });

  // If game is running, mark player as dead and check win
  if (room.gameState) {
    if (player) {
      player.alive = false;
      const role = player.role;
      // If player disconnects during their turn, advance the phase
      if (room.gameState.phase === 'night-vampire' && role === 'vampire' && getAliveVampires(room).length === 0) {
          afterVampireTurn(room);
      } else if (room.gameState.phase === 'night-doctor' && role === 'doctor') {
          afterDoctorTurn(room);
      } else if (room.gameState.phase === 'night-hunter' && role === 'hunter') {
          afterHunterTurn(room);
      } else if (room.gameState.phase === 'night-detective' && role === 'detective') {
          resolveMorning(room);
      }
    }
    checkWinCondition(room);
  }
}

// --- Win Condition ---
function checkWinCondition(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return false;

  const aliveVampires = getAliveVampires(room);
  const aliveVillagers = getAliveVillagerSide(room);

  if (aliveVampires.length === 0) {
    // Villagers win
    clearGameTimer(room);
    room.gameState.phase = 'gameover';
    const winnerNames = aliveVillagers.map(p => p.name);
    const allPlayers = [...room.players.values()].map(p => ({ name: p.name, role: p.role }));
    io.to(room.id).emit('game-over', { winner: 'villagers', winnerNames, allPlayers });
    console.log(`[Room ${room.id}] Köylüler kazandı!`);
    room.gameState = null;
    return true;
  }

  if (aliveVampires.length >= aliveVillagers.length) {
    // Vampires win
    clearGameTimer(room);
    room.gameState.phase = 'gameover';
    const winnerNames = aliveVampires.map(p => p.name);
    const allPlayers = [...room.players.values()].map(p => ({ name: p.name, role: p.role }));
    io.to(room.id).emit('game-over', { winner: 'vampires', winnerNames, allPlayers });
    console.log(`[Room ${room.id}] Vampirler kazandı!`);
    room.gameState = null;
    return true;
  }

  return false;
}

// --- Role Assignment ---
function assignRoles(room) {
  const playerIds = shuffle([...room.players.keys()]);
  const settings = room.settings;
  let idx = 0;

  // Assign vampires
  for (let i = 0; i < settings.vampireCount; i++) {
    room.players.get(playerIds[idx]).role = 'vampire';
    idx++;
  }

  // Assign special roles if active
  if (settings.roles.doctor && idx < playerIds.length) {
    room.players.get(playerIds[idx]).role = 'doctor';
    idx++;
  }
  if (settings.roles.hunter && idx < playerIds.length) {
    room.players.get(playerIds[idx]).role = 'hunter';
    idx++;
  }
  if (settings.roles.detective && idx < playerIds.length) {
    room.players.get(playerIds[idx]).role = 'detective';
    idx++;
  }

  // Rest are villagers
  for (let i = idx; i < playerIds.length; i++) {
    room.players.get(playerIds[i]).role = 'villager';
  }

  console.log(`[Room ${room.id}] Roller dağıtıldı:`);
  room.players.forEach((p) => {
    console.log(`  ${p.name} -> ${p.role}`);
  });
}

// --- Game Flow ---

function startGame(room) {
  // Init game state
  room.gameState = {
    phase: 'role-reveal',
    round: 0,
    vampireTarget: null,
    vampireVotes: new Map(),
    vampiresReady: new Set(),
    doctorTarget: null,
    doctorSelfUsed: false,
    hunterUsed: false,
    detectiveChances: 2,
    timer: null
  };

  assignRoles(room);

  // Emit game-starting to all
  io.to(room.id).emit('game-starting', {});
  console.log(`[Room ${room.id}] Oyun başlıyor (5sn animasyon)...`);

  // After 5s, reveal roles
  room.gameState.timer = setTimeout(() => {
    room.players.forEach((player) => {
      io.to(player.id).emit('role-assigned', {
        role: player.role,
        description: getRoleDescription(player.role)
      });
    });
    console.log(`[Room ${room.id}] Roller bildirildi.`);

    // After 5s more, start day phase
    room.gameState.timer = setTimeout(() => {
      startDayPhase(room);
    }, 5000);
  }, 5000);
}

function startDayPhase(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  room.gameState.round++;
  room.gameState.phase = 'day';
  room.gameState.dayReadySet = new Set();

  const duration = room.gameState.round === 1 ? 120 : 180;
  const endTime = Date.now() + duration * 1000;

  io.to(room.id).emit('day-chat', { duration, endTime, round: room.gameState.round });
  console.log(`[Room ${room.id}] Gündüz fazı başladı. Tur: ${room.gameState.round}, Süre: ${duration}sn`);

  // Timer to auto-transition to voting
  clearGameTimer(room);
  room.gameState.timer = setTimeout(() => {
    startVotingPhase(room);
  }, duration * 1000);
}

function startVotingPhase(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  room.gameState.phase = 'voting';
  room.gameState.dayVotes = new Map();

  const duration = 20;
  const endTime = Date.now() + duration * 1000;

  const alivePlayers = getAlivePlayers(room).map(p => ({ id: p.id, name: p.name }));

  io.to(room.id).emit('vote-start', { players: alivePlayers, duration, endTime });
  console.log(`[Room ${room.id}] Oylama fazı başladı.`);

  clearGameTimer(room);
  room.gameState.timer = setTimeout(() => {
    resolveVoting(room);
  }, duration * 1000);
}

function resolveVoting(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  const votes = room.gameState.dayVotes;
  const voteCounts = new Map();
  let maxVotes = 0;

  votes.forEach((targetId) => {
    if(targetId === 'skip') return;
    const count = (voteCounts.get(targetId) || 0) + 1;
    voteCounts.set(targetId, count);
    if(count > maxVotes) maxVotes = count;
  });

  const topTargets = [];
  voteCounts.forEach((count, targetId) => {
    if (count === maxVotes) topTargets.push(targetId);
  });

  let executedName = null;
  let isTie = false;

  if (topTargets.length === 1 && maxVotes > 0) {
    const executedId = topTargets[0];
    const target = getPlayerById(room, executedId);
    if(target && target.alive) {
      target.alive = false;
      executedName = target.name;
    }
  } else if (topTargets.length > 1) {
    isTie = true;
  }

  io.to(room.id).emit('vote-results', { executedName, isTie, maxVotes });
  console.log(`[Room ${room.id}] Oylama bitti. Elenen: ${executedName || 'Kimse'} (${maxVotes} oy)`);

  if (checkWinCondition(room)) return;

  clearGameTimer(room);
  room.gameState.timer = setTimeout(() => {
    startNightPhase(room);
  }, 5000);
}

function startNightPhase(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  clearGameTimer(room);
  room.gameState.phase = 'night-vampire';

  // Reset night state
  room.gameState.vampireTarget = null;
  room.gameState.vampireVotes = new Map();
  room.gameState.vampiresReady = new Set();
  room.gameState.doctorTarget = null;

  io.to(room.id).emit('night-start', {});
  console.log(`[Room ${room.id}] Gece başladı.`);

  // Start vampire turn
  startVampireTurn(room);
}

function startVampireTurn(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  room.gameState.phase = 'night-vampire';

  const aliveVampires = getAliveVampires(room);
  const aliveNonVampires = getAliveNonVampires(room);

  // Targets: alive non-vampires
  const targets = aliveNonVampires.map(p => ({ id: p.id, name: p.name }));

  // Send vampire-turn to vampires only
  aliveVampires.forEach(v => {
    io.to(v.id).emit('vampire-turn', { players: targets });
  });

  // Send waiting message to non-vampires
  getAlivePlayers(room).forEach(p => {
    if (p.role !== 'vampire') {
      io.to(p.id).emit('waiting-message', { message: 'Vampirler öldüreceği kişiyi seçiyor...' });
    }
  });

  console.log(`[Room ${room.id}] Vampir turu başladı.`);
}

function resolveVampireVotes(room) {
  const votes = room.gameState.vampireVotes;
  if (votes.size === 0) {
    room.gameState.vampireTarget = null;
    return;
  }

  // Count votes per target
  const voteCounts = new Map();
  votes.forEach((targetId) => {
    voteCounts.set(targetId, (voteCounts.get(targetId) || 0) + 1);
  });

  // Find max
  let maxVotes = 0;
  voteCounts.forEach((count) => {
    if (count > maxVotes) maxVotes = count;
  });

  // Collect targets with max votes
  const topTargets = [];
  voteCounts.forEach((count, targetId) => {
    if (count === maxVotes) topTargets.push(targetId);
  });

  // If tie, pick random
  const chosen = topTargets[Math.floor(Math.random() * topTargets.length)];
  room.gameState.vampireTarget = chosen;

  const targetPlayer = getPlayerById(room, chosen);
  console.log(`[Room ${room.id}] Vampir hedefi: ${targetPlayer ? targetPlayer.name : chosen}`);
}

function afterVampireTurn(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  resolveVampireVotes(room);

  // Notify vampires
  const aliveVampires = getAliveVampires(room);
  aliveVampires.forEach(v => {
    io.to(v.id).emit('all-vampires-ready', {});
  });

  // Check if doctor role is active
  const doctor = getAlivePlayers(room).find(p => p.role === 'doctor');
  if (room.settings.roles.doctor && doctor) {
    startDoctorTurn(room);
  } else {
    // Skip doctor turn
    const hunter = getAlivePlayers(room).find(p => p.role === 'hunter');
    if (room.settings.roles.hunter && hunter && !room.gameState.hunterUsed) {
      startHunterTurn(room);
    } else {
      const detective = getAlivePlayers(room).find(p => p.role === 'detective');
      if (room.settings.roles.detective && detective && room.gameState.detectiveChances > 0) {
        startDetectiveTurn(room);
      } else {
        resolveMorning(room);
      }
    }
  }
}

function startDoctorTurn(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  room.gameState.phase = 'night-doctor';

  const doctor = getAlivePlayers(room).find(p => p.role === 'doctor');
  if (!doctor) {
    afterDoctorTurn(room);
    return;
  }

  const alivePlayers = getAlivePlayers(room);
  const targets = alivePlayers.map(p => ({ id: p.id, name: p.name }));

  io.to(doctor.id).emit('doctor-turn', {
    players: targets,
    canProtectSelf: !room.gameState.doctorSelfUsed
  });

  // Waiting message to others
  getAlivePlayers(room).forEach(p => {
    if (p.role !== 'doctor') {
      io.to(p.id).emit('waiting-message', { message: 'Doktor koruyacağı kişiyi seçiyor...' });
    }
  });

  console.log(`[Room ${room.id}] Doktor turu başladı.`);
}

function afterDoctorTurn(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  const hunter = getAlivePlayers(room).find(p => p.role === 'hunter');
  if (room.settings.roles.hunter && hunter && !room.gameState.hunterUsed) {
    startHunterTurn(room);
  } else {
    const detective = getAlivePlayers(room).find(p => p.role === 'detective');
    if (room.settings.roles.detective && detective && room.gameState.detectiveChances > 0) {
      startDetectiveTurn(room);
    } else {
      resolveMorning(room);
    }
  }
}

function startHunterTurn(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  room.gameState.phase = 'night-hunter';

  const hunter = getAlivePlayers(room).find(p => p.role === 'hunter');
  if (!hunter) {
    afterHunterTurn(room);
    return;
  }

  // Targets: alive players except hunter
  const targets = getAlivePlayers(room)
    .filter(p => p.id !== hunter.id)
    .map(p => ({ id: p.id, name: p.name }));

  io.to(hunter.id).emit('hunter-turn', { players: targets });

  // Waiting message to others
  getAlivePlayers(room).forEach(p => {
    if (p.role !== 'hunter') {
      io.to(p.id).emit('waiting-message', { message: 'Avcı katili arıyor...' });
    }
  });

  console.log(`[Room ${room.id}] Avcı turu başladı.`);
}

function afterHunterTurn(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  const detective = getAlivePlayers(room).find(p => p.role === 'detective');
  if (room.settings.roles.detective && detective && room.gameState.detectiveChances > 0) {
    startDetectiveTurn(room);
  } else {
    resolveMorning(room);
  }
}

function startDetectiveTurn(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  room.gameState.phase = 'night-detective';

  const detective = getAlivePlayers(room).find(p => p.role === 'detective');
  if (!detective) {
    resolveMorning(room);
    return;
  }

  // Targets: alive players except detective
  const targets = getAlivePlayers(room)
    .filter(p => p.id !== detective.id)
    .map(p => ({ id: p.id, name: p.name }));

  io.to(detective.id).emit('detective-turn', {
    players: targets,
    remainingChances: room.gameState.detectiveChances
  });

  // Waiting message to others
  getAlivePlayers(room).forEach(p => {
    if (p.role !== 'detective') {
      io.to(p.id).emit('waiting-message', { message: 'Dedektif araştırıyor...' });
    }
  });

  console.log(`[Room ${room.id}] Dedektif turu başladı.`);
}

function resolveMorning(room) {
  if (!room.gameState || room.gameState.phase === 'gameover') return;

  room.gameState.phase = 'morning';
  const deaths = [];

  // Vampire kill
  if (room.gameState.vampireTarget) {
    const target = getPlayerById(room, room.gameState.vampireTarget);
    if (target && target.alive) {
      // Check if protected by doctor
      if (room.gameState.doctorTarget === room.gameState.vampireTarget) {
        console.log(`[Room ${room.id}] ${target.name} doktor tarafından korundu!`);
      } else {
        target.alive = false;
        deaths.push({ name: target.name });
        console.log(`[Room ${room.id}] ${target.name} vampirler tarafından öldürüldü.`);
      }
    }
  }

  // Announce deaths
  io.to(room.id).emit('morning-results', { deaths });
  console.log(`[Room ${room.id}] Sabah sonuçları: ${deaths.length} ölüm.`);

  // Check win condition
  if (checkWinCondition(room)) return;

  // Continue to day phase
  clearGameTimer(room);
  room.gameState.timer = setTimeout(() => {
    startDayPhase(room);
  }, 4000);
}

// --- Socket.IO ---

io.on('connection', (socket) => {
  console.log(`[Socket] Bağlandı: ${socket.id}`);

  // 1. set-name
  socket.on('set-name', ({ name }) => {
    const finalName = (name && typeof name === 'string' && name.trim().length > 0) ? name.trim().substring(0, 20) : 'Oyuncu';
    socketNames.set(socket.id, finalName);
    socket.emit('name-set', { success: true });
    console.log(`[Socket] ${socket.id} isim ayarladı: ${finalName}`);
  });

  // 2. create-room
  socket.on('create-room', ({ roomName, password, vampireCount, roles }) => {
    const playerName = socketNames.get(socket.id);
    if (!playerName) {
      socket.emit('error', { message: 'Önce isminizi ayarlayın.' });
      return;
    }

    // Leave current room if any
    if (socketRooms.has(socket.id)) {
      removePlayerFromRoom(socket);
    }

    const roomId = generateRoomId();
    const vc = [1, 2, 3].includes(vampireCount) ? vampireCount : 1;
    const roomRoles = {
      doctor: !!(roles && roles.doctor),
      hunter: !!(roles && roles.hunter),
      detective: !!(roles && roles.detective)
    };

    const room = {
      id: roomId,
      name: roomName || `Oda ${roomId}`,
      password: password || null,
      hostId: socket.id,
      players: new Map(),
      settings: {
        vampireCount: vc,
        roles: roomRoles
      },
      gameState: null
    };

    room.players.set(socket.id, {
      id: socket.id,
      name: playerName,
      role: null,
      alive: true
    });

    rooms.set(roomId, room);
    socketRooms.set(socket.id, roomId);
    socket.join(roomId);

    socket.emit('room-joined', {
      roomId,
      roomName: room.name,
      players: playersListForClient(room),
      isHost: true,
      settings: room.settings
    });

    console.log(`[Room ${roomId}] Oda oluşturuldu: "${room.name}" by ${playerName}`);
  });

  // 3. get-rooms
  socket.on('get-rooms', () => {
    const roomList = [];
    rooms.forEach((room) => {
      // Only list rooms that haven't started a game
      if (!room.gameState) {
        roomList.push({
          id: room.id,
          name: room.name,
          hasPassword: !!room.password,
          playerCount: room.players.size,
          hostName: room.players.get(room.hostId)?.name || 'Bilinmiyor'
        });
      }
    });
    socket.emit('rooms-list', roomList);
  });

  // 4. join-room
  socket.on('join-room', ({ roomId, password }) => {
    const playerName = socketNames.get(socket.id);
    if (!playerName) {
      socket.emit('error', { message: 'Önce isminizi ayarlayın.' });
      return;
    }

    const room = rooms.get(roomId);
    if (!room) {
      socket.emit('error', { message: 'Oda bulunamadı.' });
      return;
    }

    if (room.gameState) {
      socket.emit('error', { message: 'Oyun zaten başlamış.' });
      return;
    }

    if (room.password && room.password !== password) {
      socket.emit('error', { message: 'Şifre yanlış.' });
      return;
    }

    // Leave current room if any
    if (socketRooms.has(socket.id)) {
      removePlayerFromRoom(socket);
    }

    room.players.set(socket.id, {
      id: socket.id,
      name: playerName,
      role: null,
      alive: true
    });

    socketRooms.set(socket.id, roomId);
    socket.join(roomId);

    socket.emit('room-joined', {
      roomId: room.id,
      roomName: room.name,
      players: playersListForClient(room),
      isHost: room.hostId === socket.id,
      settings: room.settings
    });

    // Notify others
    socket.to(roomId).emit('player-joined', { name: playerName });
    io.to(roomId).emit('room-updated', { players: playersListForClient(room) });

    console.log(`[Room ${roomId}] ${playerName} katıldı. Toplam: ${room.players.size}`);
  });

  // 5. leave-room
  socket.on('leave-room', () => {
    removePlayerFromRoom(socket);
  });

  // 6. chat-message
  socket.on('chat-message', ({ message }) => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room) return;

    const player = room.players.get(socket.id);
    if (!player) return;

    if (!message || typeof message !== 'string' || message.trim().length === 0) return;

    const trimmedMessage = message.trim().substring(0, 500);

    io.to(roomId).emit('chat-message', {
      sender: player.name,
      message: trimmedMessage,
      time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    });
  });

  // 7. start-game
  socket.on('start-game', () => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room) return;

    if (room.hostId !== socket.id) {
      socket.emit('error', { message: 'Sadece oda sahibi oyunu başlatabilir.' });
      return;
    }

    if (room.gameState) {
      socket.emit('error', { message: 'Oyun zaten başlamış.' });
      return;
    }

    const playerCount = room.players.size;

    if (playerCount < 4) {
      socket.emit('error', { message: 'Oyun başlatmak için en az 4 oyuncu gerekli.' });
      return;
    }

    // Check if we have enough players for all the roles
    const requiredRoles = room.settings.vampireCount
      + (room.settings.roles.doctor ? 1 : 0)
      + (room.settings.roles.hunter ? 1 : 0)
      + (room.settings.roles.detective ? 1 : 0);

    if (requiredRoles >= playerCount) {
      socket.emit('error', { message: `Seçili roller için en az ${requiredRoles + 1} oyuncu gerekli (en az 1 köylü olmalı).` });
      return;
    }

    console.log(`[Room ${roomId}] Oyun başlatılıyor! Oyuncu: ${playerCount}`);
    startGame(room);
  });

  socket.on('day-ready', () => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;
    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'day') return;
    const player = room.players.get(socket.id);
    if (!player || !player.alive) return;

    room.gameState.dayReadySet.add(socket.id);
    console.log(`[Room ${roomId}] ${player.name} gündüzü atlamaya hazır. (${room.gameState.dayReadySet.size}/${getAlivePlayers(room).length})`);

    if (room.gameState.dayReadySet.size >= getAlivePlayers(room).length) {
      startVotingPhase(room);
    }
  });

  socket.on('day-vote', ({ targetId }) => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;
    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'voting') return;
    const player = room.players.get(socket.id);
    if (!player || !player.alive) return;

    room.gameState.dayVotes.set(socket.id, targetId);
  });

  // 8. vampire-select
  socket.on('vampire-select', ({ targetId }) => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'night-vampire') return;

    const player = room.players.get(socket.id);
    if (!player || !player.alive || player.role !== 'vampire') return;

    const target = room.players.get(targetId);
    if (!target || !target.alive || target.role === 'vampire') {
      socket.emit('error', { message: 'Geçersiz hedef.' });
      return;
    }

    room.gameState.vampireVotes.set(socket.id, targetId);
    console.log(`[Room ${roomId}] Vampir ${player.name} -> ${target.name} seçti.`);
  });

  // 9. vampire-ready
  socket.on('vampire-ready', () => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'night-vampire') return;

    const player = room.players.get(socket.id);
    if (!player || !player.alive || player.role !== 'vampire') return;

    room.gameState.vampiresReady.add(socket.id);
    console.log(`[Room ${roomId}] Vampir ${player.name} hazır. (${room.gameState.vampiresReady.size}/${getAliveVampires(room).length})`);

    // Check if all vampires are ready
    if (room.gameState.vampiresReady.size >= getAliveVampires(room).length) {
      console.log(`[Room ${roomId}] Tüm vampirler hazır.`);
      afterVampireTurn(room);
    }
  });

  // 10. vampire-chat
  socket.on('vampire-chat', ({ message }) => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState) return;

    const player = room.players.get(socket.id);
    if (!player || player.role !== 'vampire') return;

    if (!message || typeof message !== 'string' || message.trim().length === 0) return;

    const trimmedMessage = message.trim().substring(0, 500);

    // Send to all alive vampires only
    getAliveVampires(room).forEach(v => {
      io.to(v.id).emit('vampire-chat-message', {
        senderId: player.id,
        sender: player.name,
        message: trimmedMessage
      });
    });
  });

  // 11. doctor-select
  socket.on('doctor-select', ({ targetId }) => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'night-doctor') return;

    const player = room.players.get(socket.id);
    if (!player || !player.alive || player.role !== 'doctor') return;

    const target = room.players.get(targetId);
    if (!target || !target.alive) {
      socket.emit('error', { message: 'Geçersiz hedef.' });
      return;
    }

    // Self-protection check
    if (targetId === socket.id) {
      if (room.gameState.doctorSelfUsed) {
        socket.emit('error', { message: 'Kendinizi sadece bir kez koruyabilirsiniz.' });
        return;
      }
      room.gameState.doctorSelfUsed = true;
    }

    room.gameState.doctorTarget = targetId;
    socket.emit('doctor-target-confirmed', { name: target.name });
    console.log(`[Room ${roomId}] Doktor ${target.name} kişisini koruyor.`);
  });

  // 12. doctor-ready
  socket.on('doctor-ready', () => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'night-doctor') return;

    const player = room.players.get(socket.id);
    if (!player || !player.alive || player.role !== 'doctor') return;

    console.log(`[Room ${roomId}] Doktor hazır.`);
    afterDoctorTurn(room);
  });

  // 13. hunter-select
  socket.on('hunter-select', ({ targetId }) => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'night-hunter') return;

    const player = room.players.get(socket.id);
    if (!player || !player.alive || player.role !== 'hunter') return;

    if (room.gameState.hunterUsed) {
      socket.emit('error', { message: 'Avcı hakkınızı zaten kullandınız.' });
      return;
    }

    const target = room.players.get(targetId);
    if (!target || !target.alive || target.id === socket.id) {
      socket.emit('error', { message: 'Geçersiz hedef.' });
      return;
    }

    room.gameState.hunterUsed = true;

    if (target.role === 'vampire') {
      // Success - vampire dies
      target.alive = false;
      io.to(socket.id).emit('hunter-result', {
        success: true,
        targetName: target.name,
        message: `${target.name} bir vampirdi! Onu öldürdün!`
      });
      console.log(`[Room ${roomId}] Avcı ${target.name} (vampir) öldürdü!`);
    } else {
      // Fail - hunter dies
      player.alive = false;
      io.to(socket.id).emit('hunter-result', {
        success: false,
        targetName: target.name,
        message: `${target.name} vampir değildi! Hayatını kaybettin...`
      });
      console.log(`[Room ${roomId}] Avcı ${target.name} seçti ama vampir değildi. Avcı öldü.`);
    }

    // Short delay then continue
    setTimeout(() => {
      afterHunterTurn(room);
    }, 1500);
  });

  // 14. hunter-skip
  socket.on('hunter-skip', () => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'night-hunter') return;

    const player = room.players.get(socket.id);
    if (!player || !player.alive || player.role !== 'hunter') return;

    console.log(`[Room ${roomId}] Avcı pas geçti.`);
    afterHunterTurn(room);
  });

  // 15. detective-select
  socket.on('detective-select', ({ targetId }) => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'night-detective') return;

    const player = room.players.get(socket.id);
    if (!player || !player.alive || player.role !== 'detective') return;

    if (room.gameState.detectiveChances <= 0) {
      socket.emit('error', { message: 'Soruşturma hakkınız kalmadı.' });
      return;
    }

    const target = room.players.get(targetId);
    if (!target || !target.alive || target.id === socket.id) {
      socket.emit('error', { message: 'Geçersiz hedef.' });
      return;
    }

    room.gameState.detectiveChances--;
    const isVampire = target.role === 'vampire';

    io.to(socket.id).emit('detective-result', {
      targetName: target.name,
      isVampire,
      remainingChances: room.gameState.detectiveChances
    });

    console.log(`[Room ${roomId}] Dedektif ${target.name} soruşturdu -> ${isVampire ? 'VAMPİR!' : 'Vampir değil'}`);

    // Short delay then continue
    setTimeout(() => {
      resolveMorning(room);
    }, 1500);
  });

  // 16. detective-skip
  socket.on('detective-skip', () => {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room || !room.gameState || room.gameState.phase !== 'night-detective') return;

    const player = room.players.get(socket.id);
    if (!player || !player.alive || player.role !== 'detective') return;

    console.log(`[Room ${roomId}] Dedektif pas geçti.`);
    resolveMorning(room);
  });

  // --- Disconnect ---
  socket.on('disconnect', () => {
    console.log(`[Socket] Bağlantı koptu: ${socket.id}`);
    removePlayerFromRoom(socket);
    socketNames.delete(socket.id);
  });
});

// --- Start Server ---
server.listen(PORT, () => {
  console.log(`🧛 Vampir-Köylü sunucusu çalışıyor: http://localhost:${PORT}`);
});
