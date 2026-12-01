/**
 * ENGWE Speed Tool – Web Bluetooth App (Bluefy iOS / Chrome)
 */

(function () {
  'use strict';

  const P = window.EngweProtocol;

  const STORAGE_KEYS = {
    safetyAccepted: 'engwe_web_safety_accepted',
    keepSpeed: 'engwe_web_keep_speed',
    keepAssist: 'engwe_web_keep_assist',
    lastSpeed: 'engwe_web_last_speed',
    lastAssist: 'engwe_web_last_assist',
  };

  const DEMO_STATUS = {
    speedKmh: 18.4,
    maxSpeedKmh: 32.0,
    odometer: 1247.3,
    assistLevel: 3,
    batteryPct: 78,
    lightsOn: true,
    temperatureC: 22,
    batteryHealth: 94,
    powerFlag1: 1,
    powerFlag2: 1,
    voltage: 42.56,
    rideTimeMin: 2847,
    isOn: true,
  };

  const state = {
    connected: false,
    connecting: false,
    isDemo: false,
    device: null,
    server: null,
    writeChar: null,
    notifyChar: null,
    frameBuffer: new Uint8Array(0),
    writeQueue: Promise.resolve(),

    model: null,
    isVerified: false,
    status: null,
    confirmedSpeedLimit: null,
    confirmedLights: null,
    confirmedAssist: null,
    pending: null,

    keepSpeed: localStorage.getItem(STORAGE_KEYS.keepSpeed) === 'true',
    keepAssist: localStorage.getItem(STORAGE_KEYS.keepAssist) === 'true',
    demoTimer: null,
    logs: [],
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function log(msg) {
    const ts = new Date().toLocaleTimeString('es-ES', { hour12: false });
    state.logs.push(`[${ts}] ${msg}`);
    if (state.logs.length > 80) state.logs.shift();
    const box = $('logBox');
    if (box) {
      box.textContent = state.logs.join('\n');
      box.scrollTop = box.scrollHeight;
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  // Tabs
  function switchTab(tabName) {
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tabName}`);
    });
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    const titles = {
      scan: 'ENGWE Speed Tool',
      dashboard: 'Dashboard',
      control: 'Velocidad y Asistencia',
      settings: 'Ajustes',
    };
    $('headerTitle').textContent = titles[tabName] || 'ENGWE Speed Tool';
  }

  // Render UI from state
  function render() {
    // Header connection pill
    const pill = $('connPill');
    const pillText = $('connPillText');
    pill.classList.remove('connected', 'demo');
    if (state.isDemo) {
      pill.classList.add('demo');
      pillText.textContent = 'Demo';
    } else if (state.connected) {
      pill.classList.add('connected');
      pillText.textContent = 'Conectada';
    } else if (state.connecting) {
      pillText.textContent = 'Conectando...';
    } else {
      pillText.textContent = 'Desconectada';
    }

    // Demo banners
    document.querySelectorAll('.demo-banner').forEach((b) => {
      b.classList.toggle('visible', state.isDemo);
    });

    // Scan tab buttons
    const scanBtn = $('btnScanEngwe');
    const scanAllBtn = $('btnScanAll');
    const disconnScanBtn = $('btnDisconnectScan');
    scanBtn.disabled = state.connecting;
    scanAllBtn.disabled = state.connecting;
    disconnScanBtn.style.display = state.connected ? 'block' : 'none';

    // Dashboard tab
    const dashEmpty = $('dashEmpty');
    const dashContent = $('dashContent');
    if (!state.connected) {
      dashEmpty.style.display = 'block';
      dashContent.style.display = 'none';
    } else {
      dashEmpty.style.display = 'none';
      dashContent.style.display = 'flex';

      $('dashModel').textContent = state.model || (state.device && state.device.name) || 'Bici ENGWE';
      const badge = $('dashBadge');
      badge.className = 'badge ' + (state.isVerified ? 'verified' : 'unverified');
      badge.textContent = state.isVerified ? '✓ Verificada' : '⚠ Sin verificar';

      const st = state.status;
      $('dashSpeed').textContent = st ? st.speedKmh.toFixed(1) : '0.0';
      $('dashMaxSpeed').textContent = st ? `Máx: ${st.maxSpeedKmh.toFixed(1)} km/h` : 'Máx: --';

      const limitPill = $('dashLimit');
      if (state.confirmedSpeedLimit !== null) {
        limitPill.style.display = 'inline-block';
        limitPill.textContent = `Límite: ${state.confirmedSpeedLimit} km/h`;
      } else {
        limitPill.style.display = 'none';
      }

      $('statBattery').textContent = st ? `${st.batteryPct}%` : '--%';
      $('statBattery').style.color = st
        ? st.batteryPct > 50 ? '#22c55e' : st.batteryPct > 20 ? '#f59e0b' : '#ef4444'
        : '#f0f0ff';
      $('statOdo').textContent = st ? `${st.odometer.toFixed(1)} km` : '-- km';
      $('statAssist').textContent = st ? `Nivel ${st.assistLevel}` : '--';
      $('statVoltage').textContent = st ? `${st.voltage.toFixed(1)} V` : '-- V';
      $('statTemp').textContent = st ? `${st.temperatureC} °C` : '-- °C';
      $('statHealth').textContent = st ? `${st.batteryHealth}%` : '--%';

      const lightsOn = state.confirmedLights !== null ? state.confirmedLights : (st ? st.lightsOn : false);
      const lightsBtn = $('btnLights');
      lightsBtn.classList.toggle('lights-on', lightsOn);
      $('btnLightsText').textContent = lightsOn ? 'Luces ON' : 'Luces OFF';

      const isOn = st ? st.isOn : true;
      const powerBtn = $('btnPower');
      powerBtn.classList.toggle('power-on', isOn);
      powerBtn.classList.toggle('power-off', !isOn);
      $('btnPowerText').textContent = isOn ? 'Apagar bici' : 'Encender bici';
    }

    // Control tab
    const activeSpeed = state.confirmedSpeedLimit;
    $('controlSpeedBadge').textContent = activeSpeed !== null ? `Activo: ${activeSpeed} km/h ✓` : (state.connected ? 'Listo' : 'Desconectada');
    document.querySelectorAll('.speed-btn').forEach((btn) => {
      const val = Number(btn.dataset.speed);
      btn.disabled = !state.connected;
      btn.classList.toggle('selected', activeSpeed === val);
    });

    const activeAssist = state.status ? state.status.assistLevel : (state.confirmedAssist ?? 0);
    $('controlAssistBadge').textContent = `Actual: ${activeAssist}`;
    document.querySelectorAll('.assist-btn').forEach((btn) => {
      const val = Number(btn.dataset.assist);
      btn.disabled = !state.connected;
      btn.classList.toggle('selected', state.connected && activeAssist === val);
    });

    $('chkKeepSpeed').checked = state.keepSpeed;
    $('chkKeepAssist').checked = state.keepAssist;

    // Settings tab
    $('settingsConnCard').style.display = state.connected ? 'block' : 'none';
    if (state.connected) {
      $('settingsModel').textContent = state.model || (state.device && state.device.name) || 'ENGWE Bike';
    }
  }

  // Serialized BLE write
  function writeCommand(frame) {
    if (state.isDemo) {
      log(`[DEMO] TX ${P.bytesToHex(frame)}`);
      return Promise.resolve();
    }
    if (!state.writeChar) {
      return Promise.reject(new Error('No hay conexión Bluetooth activa'));
    }

    state.writeQueue = state.writeQueue.then(async () => {
      if (typeof state.writeChar.writeValueWithResponse === 'function') {
        await state.writeChar.writeValueWithResponse(frame);
      } else {
        await state.writeChar.writeValue(frame);
      }
      log(`TX ${P.bytesToHex(frame)}`);
    });

    return state.writeQueue;
  }

  // Handle incoming BLE notification
  function onCharacteristicValueChanged(event) {
    const value = event.target.value;
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);

    const combined = new Uint8Array(state.frameBuffer.length + bytes.length);
    combined.set(state.frameBuffer);
    combined.set(bytes, state.frameBuffer.length);

    const { frames, remaining } = P.parseFramesWithRemainder(combined);
    state.frameBuffer = remaining;

    for (const frame of frames) {
      if (!frame.valid) {
        log(`Trama inválida cmd=0x${frame.command.toString(16)}`);
        continue;
      }

      switch (frame.command) {
        case P.CMD_STATUS: {
          const parsed = P.parseStatusFrame(frame.payload);
          if (parsed) {
            const prev = state.status;
            state.status = parsed;
            if (prev && !prev.isOn && parsed.isOn) {
              state.confirmedSpeedLimit = 25;
              if (state.keepSpeed) {
                const savedSpeed = Number(localStorage.getItem(STORAGE_KEYS.lastSpeed));
                if (P.speedCommands[savedSpeed] && savedSpeed !== 25) {
                  setTimeout(() => applySpeed(savedSpeed, true), 600);
                }
              }
            }
            if (state.pending && state.pending.type === 'assist' && parsed.assistLevel === state.pending.value) {
              state.confirmedAssist = parsed.assistLevel;
              state.pending = null;
            }
          }
          break;
        }

        case P.CMD_IDENTITY_REPLY: {
          const model = P.parseIdentityFrame(frame.payload);
          state.model = model;
          state.isVerified = model === P.VERIFIED_MODEL;
          log(`Modelo detectado: ${model}`);
          break;
        }

        case P.CMD_LOCK_STATE: {
          log(`Estado bloqueo: ${frame.payload[0] === 0x02 ? 'apagada' : 'encendida'}`);
          break;
        }

        case P.CMD_SPEED_ECHO: {
          if (frame.payload.length >= 1) {
            state.confirmedSpeedLimit = frame.payload[0];
            state.pending = null;
            log(`Velocidad confirmada: ${state.confirmedSpeedLimit} km/h`);
            showToast(`Límite confirmado: ${state.confirmedSpeedLimit} km/h`);
          }
          break;
        }

        case P.CMD_LIGHTS_ECHO: {
          if (frame.payload.length >= 1) {
            state.confirmedLights = frame.payload[0] === 0xff;
            state.pending = null;
            log(`Luces confirmadas: ${state.confirmedLights ? 'ON' : 'OFF'}`);
          }
          break;
        }

        default:
          break;
      }
    }

    render();
  }

  function handleDisconnected() {
    log('Bici desconectada');
    state.connected = false;
    state.connecting = false;
    state.server = null;
    state.writeChar = null;
    state.notifyChar = null;
    state.frameBuffer = new Uint8Array(0);
    state.status = null;
    state.model = null;
    state.isVerified = false;
    state.confirmedSpeedLimit = null;
    state.confirmedLights = null;
    state.confirmedAssist = null;
    state.pending = null;
    render();
    showToast('Bicicleta desconectada');
  }

  // Connect via Web Bluetooth
  async function connectBike(acceptAll) {
    if (!navigator.bluetooth) {
      $('bleWarning').classList.add('visible');
      showToast('Abre esta web en la app Bluefy');
      return;
    }

    if (state.isDemo) stopDemo();

    const scanStatus = $('scanStatus');
    scanStatus.classList.remove('error');

    try {
      state.connecting = true;
      scanStatus.textContent = 'Buscando bicicleta ENGWE por Bluetooth...';
      render();

      const options = acceptAll
        ? { acceptAllDevices: true, optionalServices: [P.ENGWE_SERVICE_UUID] }
        : { filters: [{ namePrefix: 'ENGWE' }], optionalServices: [P.ENGWE_SERVICE_UUID] };

      const device = await navigator.bluetooth.requestDevice(options);
      state.device = device;
      log(`Dispositivo seleccionado: ${device.name || device.id}`);

      device.addEventListener('gattserverdisconnected', handleDisconnected);

      scanStatus.textContent = `Conectando a ${device.name || 'ENGWE'}...`;
      const server = await device.gatt.connect();
      state.server = server;

      const service = await server.getPrimaryService(P.ENGWE_SERVICE_UUID);
      state.writeChar = await service.getCharacteristic(P.ENGWE_WRITE_CHAR_UUID);
      state.notifyChar = await service.getCharacteristic(P.ENGWE_NOTIFY_CHAR_UUID);

      await state.notifyChar.startNotifications();
      state.notifyChar.addEventListener('characteristicvaluechanged', onCharacteristicValueChanged);

      state.connected = true;
      state.connecting = false;
      state.frameBuffer = new Uint8Array(0);
      log('Canal BLE establecido');

      // Query identity
      await writeCommand(P.EngweCommands.readIdentity);

      // Re-apply saved settings if enabled
      if (state.keepSpeed) {
        const savedSpeed = Number(localStorage.getItem(STORAGE_KEYS.lastSpeed));
        if (P.speedCommands[savedSpeed]) {
          setTimeout(() => applySpeed(savedSpeed, true), 700);
        }
      }
      if (state.keepAssist) {
        const savedAssist = Number(localStorage.getItem(STORAGE_KEYS.lastAssist));
        if (P.assistCommands[savedAssist]) {
          setTimeout(() => applyAssist(savedAssist), 1100);
        }
      }

      scanStatus.textContent = `Conectado a ${device.name || 'ENGWE'}`;
      render();
      showToast('¡Conectado a tu ENGWE!');
      switchTab('dashboard');
    } catch (err) {
      state.connecting = false;
      state.connected = false;
      const msg = err && err.message ? err.message : String(err);
      if (msg.toLowerCase().includes('cancel')) {
        scanStatus.textContent = 'Búsqueda cancelada. Asegúrate de tener la bici encendida.';
      } else {
        scanStatus.classList.add('error');
        scanStatus.textContent = `Error: ${msg}`;
        log(`Error BLE: ${msg}`);
      }
      render();
    }
  }

  function disconnectBike() {
    if (state.isDemo) {
      stopDemo();
      return;
    }
    if (state.device && state.device.gatt && state.device.gatt.connected) {
      state.device.gatt.disconnect();
    } else {
      handleDisconnected();
    }
  }

  // Commands
  async function applySpeed(speed, skipConfirm) {
    if (!state.connected) return;
    if (speed > 25 && !skipConfirm) {
      const ok = window.confirm(
        `Aviso (${speed} km/h): En la UE el límite legal en vía pública es 25 km/h. Usa velocidades superiores solo en terreno privado y bajo tu responsabilidad.\n\n¿Aplicar ${speed} km/h igualmente?`
      );
      if (!ok) return;
    }

    localStorage.setItem(STORAGE_KEYS.lastSpeed, String(speed));

    if (state.isDemo) {
      state.confirmedSpeedLimit = speed;
      log(`[DEMO] Velocidad cambiada a ${speed} km/h`);
      showToast(`Límite (Demo): ${speed} km/h`);
      render();
      return;
    }

    try {
      state.pending = { type: 'speed', value: speed };
      await writeCommand(P.speedCommands[speed]);
      showToast(`Enviando ${speed} km/h...`);
    } catch (err) {
      showToast(`Error: ${err.message}`);
    }
  }

  async function applyAssist(level) {
    if (!state.connected) return;
    localStorage.setItem(STORAGE_KEYS.lastAssist, String(level));

    if (state.isDemo) {
      if (state.status) state.status.assistLevel = level;
      state.confirmedAssist = level;
      log(`[DEMO] Asistencia nivel ${level}`);
      render();
      return;
    }

    try {
      state.pending = { type: 'assist', value: level };
      await writeCommand(P.assistCommands[level]);
      showToast(`Asistencia nivel ${level}`);
    } catch (err) {
      showToast(`Error: ${err.message}`);
    }
  }

  async function toggleLights() {
    if (!state.connected || !state.status) return;
    const current = state.confirmedLights !== null ? state.confirmedLights : state.status.lightsOn;
    const next = !current;

    if (state.isDemo) {
      state.status.lightsOn = next;
      state.confirmedLights = next;
      render();
      return;
    }

    try {
      await writeCommand(next ? P.EngweCommands.lightsOn : P.EngweCommands.lightsOff);
    } catch (err) {
      showToast(`Error: ${err.message}`);
    }
  }

  async function togglePower() {
    if (!state.connected || !state.status) return;
    const isOn = state.status.isOn;
    if (isOn && state.status.speedKmh > 0) {
      showToast('Detén la bici antes de apagarla');
      return;
    }

    if (state.isDemo) {
      state.status.isOn = !isOn;
      render();
      return;
    }

    try {
      await writeCommand(isOn ? P.EngweCommands.lock : P.EngweCommands.unlock);
    } catch (err) {
      showToast(`Error: ${err.message}`);
    }
  }

  // Demo mode
  function startDemo() {
    if (state.device && state.device.gatt && state.device.gatt.connected) {
      state.device.gatt.disconnect();
    }
    clearInterval(state.demoTimer);
    state.isDemo = true;
    state.connected = true;
    state.model = P.VERIFIED_MODEL;
    state.isVerified = true;
    state.status = { ...DEMO_STATUS };
    state.confirmedSpeedLimit = 25;
    state.confirmedAssist = 3;
    state.confirmedLights = true;
    log('Modo Demo iniciado');

    let tick = 0;
    state.demoTimer = setInterval(() => {
      tick++;
      const spd = 18 + Math.sin(tick * 0.4) * 8;
      if (state.status) {
        state.status.speedKmh = Math.max(0, Math.round(spd * 10) / 10);
      }
      render();
    }, 1000);

    render();
    switchTab('dashboard');
  }

  function stopDemo() {
    clearInterval(state.demoTimer);
    state.demoTimer = null;
    state.isDemo = false;
    state.connected = false;
    state.status = null;
    state.model = null;
    state.isVerified = false;
    state.confirmedSpeedLimit = null;
    state.confirmedAssist = null;
    state.confirmedLights = null;
    log('Modo Demo finalizado');
    render();
    switchTab('scan');
  }

  // Safety modal
  function openSafetyModal(requireAccept) {
    $('safetyAcceptBtn').style.display = requireAccept ? 'block' : 'none';
    $('safetyCloseBtn').style.display = requireAccept ? 'none' : 'block';
    $('safetyModal').classList.add('open');
  }

  function closeSafetyModal() {
    $('safetyModal').classList.remove('open');
  }

  // Init
  function init() {
    // Check Web Bluetooth availability
    if (!navigator.bluetooth) {
      $('bleWarning').classList.add('visible');
    }

    // Navigation
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Scan buttons
    $('btnScanEngwe').addEventListener('click', () => connectBike(false));
    $('btnScanAll').addEventListener('click', () => connectBike(true));
    $('btnDemoScan').addEventListener('click', startDemo);
    $('btnDisconnectScan').addEventListener('click', disconnectBike);

    // Demo exit buttons
    document.querySelectorAll('.btn-exit-demo').forEach((btn) => {
      btn.addEventListener('click', stopDemo);
    });

    // Dashboard buttons
    $('btnLights').addEventListener('click', toggleLights);
    $('btnPower').addEventListener('click', togglePower);

    // Control buttons
    document.querySelectorAll('.speed-btn').forEach((btn) => {
      btn.addEventListener('click', () => applySpeed(Number(btn.dataset.speed), false));
    });
    document.querySelectorAll('.assist-btn').forEach((btn) => {
      btn.addEventListener('click', () => applyAssist(Number(btn.dataset.assist)));
    });

    $('chkKeepSpeed').addEventListener('change', (e) => {
      state.keepSpeed = e.target.checked;
      localStorage.setItem(STORAGE_KEYS.keepSpeed, String(state.keepSpeed));
    });
    $('chkKeepAssist').addEventListener('change', (e) => {
      state.keepAssist = e.target.checked;
      localStorage.setItem(STORAGE_KEYS.keepAssist, String(state.keepAssist));
    });

    // Settings
    $('btnDisconnectSettings').addEventListener('click', disconnectBike);
    $('rowDemo').addEventListener('click', () => (state.isDemo ? stopDemo() : startDemo()));
    $('rowSafety').addEventListener('click', () => openSafetyModal(false));
    $('rowCheckCompat').addEventListener('click', async () => {
      if (!state.connected) {
        showToast('Conecta primero tu bici en la pestaña Conectar');
        return;
      }
      if (state.isDemo) {
        showToast(`Modelo verificado: ${P.VERIFIED_MODEL}`);
        return;
      }
      try {
        await writeCommand(P.EngweCommands.readIdentity);
        showToast('Consulta de identidad enviada (0x2411)');
      } catch (err) {
        showToast(`Error: ${err.message}`);
      }
    });
    $('rowCopyLog').addEventListener('click', async () => {
      const text = state.logs.join('\n') || 'Sin registros aún';
      try {
        await navigator.clipboard.writeText(text);
        showToast('Registro copiado al portapapeles');
      } catch {
        showToast('No se pudo copiar automáticamente');
      }
    });

    // Safety modal buttons
    $('safetyAcceptBtn').addEventListener('click', () => {
      localStorage.setItem(STORAGE_KEYS.safetyAccepted, 'true');
      closeSafetyModal();
    });
    $('safetyCloseBtn').addEventListener('click', closeSafetyModal);

    if (localStorage.getItem(STORAGE_KEYS.safetyAccepted) !== 'true') {
      openSafetyModal(true);
    }

    log('ENGWE Speed Tool Web lista');
    render();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
