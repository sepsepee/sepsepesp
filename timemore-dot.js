// ============================================================================
// timemore-dot.js — 멀티 저울 BLE 드라이버 (자동 감지: Dot · Bookoo · Acaia Lunar)
// ============================================================================
window.TimemoreDot = (function () {
  const DRIVER_STORAGE_KEY = 'sepsep_scale_driver_v2';
  const SCALE_DRIVERS = {
    auto: { id: 'auto', label: '자동 감지 (Dot · Bookoo · Acaia)' },
    timemore_dot: { id: 'timemore_dot', label: 'Timemore Dot (0xFFF0)' },
    bookoo_themis: { id: 'bookoo_themis', label: 'Bookoo Themis (0x0FFE)' },
    acaia_lunar: { id: 'acaia_lunar', label: 'Acaia Lunar (구형·2021+)' }
  };
  let activeDriverId = 'auto';
  try {
    const savedDrv = localStorage.getItem(DRIVER_STORAGE_KEY);
    if (savedDrv && SCALE_DRIVERS[savedDrv]) activeDriverId = savedDrv;
  } catch (e) {}

  const DOT_SERVICE = 0xfff0;
  const DOT_CMD = {
    TARE: new Uint8Array([0xa5, 0x5a, 0x03, 0x0d, 0x00, 0x00, 0x64, 0xd1]),
    TIMER_START: new Uint8Array([0xa5, 0x5a, 0x03, 0x02, 0x00, 0x01, 0x01, 0x18, 0x67]),
    TIMER_STOP: new Uint8Array([0xa5, 0x5a, 0x03, 0x02, 0x00, 0x01, 0x02, 0x19, 0x27]),
    TIMER_RESET: new Uint8Array([0xa5, 0x5a, 0x03, 0x02, 0x00, 0x01, 0x03, 0xd9, 0xe6]),
    INIT_UNIT_G: new Uint8Array([0xa5, 0x5a, 0x03, 0x06, 0x00, 0x01, 0x00, 0xe8, 0xa7]),
    INIT_MODE_STD: new Uint8Array([0xa5, 0x5a, 0x03, 0x08, 0x00, 0x02, 0x01, 0x00, 0xeb, 0x31]),
    REQ_BATTERY: new Uint8Array([0xa5, 0x5a, 0x02, 0x05, 0x00, 0x00, 0x5a, 0x51])
  };

  const BOOKOO_SERVICE = 0x0ffe;
  const BOOKOO_CMD = {
    TARE: new Uint8Array([0x03, 0x0a, 0x01, 0x00, 0x00, 0x08]),
    TIMER_START: new Uint8Array([0x03, 0x0a, 0x04, 0x00, 0x00, 0x0d]),
    TIMER_STOP: new Uint8Array([0x03, 0x0a, 0x05, 0x00, 0x00, 0x0c]),
    TIMER_RESET: new Uint8Array([0x03, 0x0a, 0x06, 0x00, 0x00, 0x0f])
  };

  const ACAIA_OLD_SERVICE = 0x1820;
  const ACAIA_NEW_SERVICE = '49535343-fe7d-4ae5-8fa9-9fafd205e455';
  const ACAIA_NEW_WRITE = '49535343-8841-43f4-a8d4-ecbe34729bb3';
  const ACAIA_NEW_NOTIFY = '49535343-1e4d-4bd9-ba61-23c647249616';
  const ACAIA_CMD = {
    IDENTIFY: new Uint8Array([0xef, 0xdd, 0x0b, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x30, 0x31, 0x32, 0x33, 0x34, 0x9a, 0x6d]),
    NOTIFY_REQ: new Uint8Array([0xef, 0xdd, 0x0c, 0x09, 0x00, 0x01, 0x01, 0x02, 0x02, 0x05, 0x03, 0x04, 0x15, 0x06]),
    HEARTBEAT: new Uint8Array([0xef, 0xdd, 0x00, 0x02, 0x00, 0x02, 0x00]),
    TARE: new Uint8Array([0xef, 0xdd, 0x04, 0x00, 0x00, 0x00]),
    TIMER_START: new Uint8Array([0xef, 0xdd, 0x0d, 0x00, 0x00, 0x00, 0x00]),
    TIMER_STOP: new Uint8Array([0xef, 0xdd, 0x0d, 0x00, 0x02, 0x00, 0x02]),
    TIMER_RESET: new Uint8Array([0xef, 0xdd, 0x0d, 0x00, 0x01, 0x00, 0x01])
  };

  let device = null;
  let cmdChar = null;
  let connectedProtocol = 'dot'; // 'dot' | 'bookoo' | 'acaia'
  let isConnected = false;
  let wasPaired = false;
  let isConnecting = false;
  let lowBatWarned = false;
  let rxBuffer = [];
  let flowWin = [];
  let acaiaHeartbeatTimer = null;
  const weightListeners = new Set();

  function emitWeight(weightG, flowGs, hwTimerSec) {
    let smoothedFlow = flowGs;
    if (typeof flowGs === 'number') {
      flowWin.push(flowGs);
      if (flowWin.length > 4) flowWin.shift();
      smoothedFlow = +(flowWin.reduce((a, b) => a + b, 0) / flowWin.length).toFixed(1);
    }
    weightListeners.forEach((fn) => {
      try { fn(weightG, smoothedFlow, hwTimerSec); } catch (e) {}
    });
  }

  function updateBatteryUi(pct) {
    if (pct < 0 || pct > 100) return;
    const badge = document.getElementById('scaleBatteryBadge');
    if (!badge) return;
    badge.textContent = `${pct}%`;
    if (pct <= 20) {
      badge.className = 'mono-num text-[11px] font-bold text-rose-300 bg-rose-500/20 px-1.5 py-0.5 rounded-md border border-rose-500/40 shrink-0 whitespace-nowrap';
      if (!lowBatWarned) {
        lowBatWarned = true;
        window.AppCore.showToast(`🪫 저울 배터리 부족 (${pct}%)`);
      }
    }
  }

  function parseDotStream(chunk) {
    for (const b of chunk) rxBuffer.push(b);
    while (rxBuffer.length >= 8) {
      const hdrIdx = rxBuffer.findIndex((_, i) => i + 1 < rxBuffer.length && rxBuffer[i] === 0xa5 && rxBuffer[i + 1] === 0x5a);
      if (hdrIdx === -1) { rxBuffer = rxBuffer.slice(-1); return; }
      if (hdrIdx > 0) rxBuffer = rxBuffer.slice(hdrIdx);
      if (rxBuffer.length < 8) return;

      const opcode = rxBuffer[2], cmd = rxBuffer[3];
      const payloadLen = (rxBuffer[4] << 8) | rxBuffer[5];
      const frameLen = 6 + payloadLen + 2;
      if (rxBuffer.length < frameLen) return;

      const frame = rxBuffer.slice(0, frameLen);
      rxBuffer = rxBuffer.slice(frameLen);

      if ((opcode === 0x01 || opcode === 0x02) && cmd === 0x01 && payloadLen >= 9) {
        const dv = new DataView(new Uint8Array(frame).buffer);
        emitWeight(dv.getInt32(6, false) / 10.0, dv.getInt16(10, false) / 10.0, dv.getUint16(12, false));
      } else if ((opcode === 0x01 || opcode === 0x02) && cmd === 0x05 && payloadLen >= 2) {
        updateBatteryUi(frame[7]);
      }
    }
  }

  function parseBookooPacket(data) {
    if (data.length >= 14 && data[0] === 0x03 && data[1] === 0x0b) {
      const wSign = data[6] === 0x2d ? -1 : 1;
      const wRaw = (data[7] << 16) | (data[8] << 8) | data[9];
      const fSign = data[10] === 0x2d ? -1 : 1;
      const fRaw = (data[11] << 8) | data[12];
      const bat = data[13];
      emitWeight(wSign * (wRaw / 100.0), fSign * (fRaw / 100.0), null);
      if (bat >= 0 && bat <= 100) updateBatteryUi(bat);
    }
  }

  function parseAcaiaStream(chunk) {
    for (const b of chunk) rxBuffer.push(b);
    while (rxBuffer.length >= 6) {
      const hdrIdx = rxBuffer.findIndex((_, i) => i + 1 < rxBuffer.length && rxBuffer[i] === 0xef && rxBuffer[i + 1] === 0xdd);
      if (hdrIdx === -1) { rxBuffer = rxBuffer.slice(-1); return; }
      if (hdrIdx > 0) rxBuffer = rxBuffer.slice(hdrIdx);
      if (rxBuffer.length < 6) return;

      const cmd = rxBuffer[2];
      const lenByte = rxBuffer[3];
      const frameLen = Math.max(6, lenByte + 6);
      if (rxBuffer.length < frameLen) {
        // Handle 10-byte legacy Acaia weight packet if lenByte differs
        if (cmd === 0x0c && rxBuffer.length >= 10 && rxBuffer[4] === 0x05) {
          const val = (rxBuffer[5] & 0xff) | ((rxBuffer[6] & 0xff) << 8);
          const unit = rxBuffer[9] || 1;
          const neg = (rxBuffer[10] || 0) & 0x02;
          const w = (val / Math.pow(10, unit)) * (neg ? -1 : 1);
          emitWeight(+w.toFixed(1), null, null);
          rxBuffer = rxBuffer.slice(10);
          continue;
        }
        return;
      }

      const frame = rxBuffer.slice(0, frameLen);
      rxBuffer = rxBuffer.slice(frameLen);

      if (cmd === 0x08 && frame.length >= 5) {
        const bat = frame[4] & 0x7f;
        if (bat >= 0 && bat <= 100) updateBatteryUi(bat);
      } else if (cmd === 0x0c && frame.length >= 6) {
        const evType = frame[4];
        if (evType === 0x05 && frame.length >= 11) {
          const val = (frame[5] & 0xff) | ((frame[6] & 0xff) << 8) | ((frame[7] & 0xff) << 16);
          const unit = frame[9] || 1;
          const neg = frame[10] & 0x02;
          const w = (val / Math.pow(10, unit)) * (neg ? -1 : 1);
          emitWeight(+w.toFixed(1), null, null);
        } else if (evType === 0x08 && frame.length >= 6) {
          const bat = frame[5] & 0x7f;
          if (bat >= 0 && bat <= 100) updateBatteryUi(bat);
        }
      }
    }
  }

  async function writeCmd(cmdKey, label) {
    if (!isConnected || !cmdChar) return false;
    const pkt = connectedProtocol === 'bookoo'
      ? BOOKOO_CMD[cmdKey]
      : connectedProtocol === 'acaia'
        ? ACAIA_CMD[cmdKey]
        : DOT_CMD[cmdKey];
    if (!pkt) return false;
    try {
      if (cmdChar.properties.writeWithoutResponse) await cmdChar.writeValueWithoutResponse(pkt);
      else await cmdChar.writeValueWithResponse(pkt);
      if (window.AppCore) window.AppCore.logPacket(`TX -> ${connectedProtocol.toUpperCase()}`, label);
      return true;
    } catch (e) {
      if (window.AppCore) window.AppCore.logPacket('SCALE ERR', `${label}: ${e.message}`);
      return false;
    }
  }

  async function bindConnectedScale(selectedDevice) {
    device = selectedDevice;
    wasPaired = true;
    document.getElementById('scaleStatusText').textContent = '연결 중...';
    const server = await device.gatt.connect();

    const nameUpper = (device.name || '').toUpperCase();
    const isAcaiaName = nameUpper.includes('ACAIA') || nameUpper.includes('LUNAR') || nameUpper.includes('PYXIS') || nameUpper.includes('PEARL');
    const isBookooName = nameUpper.includes('BOOKOO') || nameUpper.includes('THEMIS');

    let service = null;
    if (activeDriverId === 'acaia_lunar' || (activeDriverId === 'auto' && isAcaiaName)) {
      try { service = await server.getPrimaryService(ACAIA_NEW_SERVICE); connectedProtocol = 'acaia'; } catch (e) {}
      if (!service) { try { service = await server.getPrimaryService(ACAIA_OLD_SERVICE); connectedProtocol = 'acaia'; } catch (e) {} }
    }
    if (!service && (activeDriverId === 'bookoo_themis' || (activeDriverId === 'auto' && isBookooName))) {
      try { service = await server.getPrimaryService(BOOKOO_SERVICE); connectedProtocol = 'bookoo'; } catch (e) {}
    }
    if (!service) {
      try { service = await server.getPrimaryService(DOT_SERVICE); connectedProtocol = 'dot'; } catch (e) {}
    }
    if (!service) {
      try { service = await server.getPrimaryService(BOOKOO_SERVICE); connectedProtocol = 'bookoo'; } catch (e) {}
    }
    if (!service) {
      try { service = await server.getPrimaryService(ACAIA_NEW_SERVICE); connectedProtocol = 'acaia'; } catch (e) {}
      if (!service) { try { service = await server.getPrimaryService(ACAIA_OLD_SERVICE); connectedProtocol = 'acaia'; } catch (e) {} }
    }
    if (!service) throw new Error('지원되는 저울 BLE 서비스(Dot/Bookoo/Acaia)를 찾지 못했습니다.');

    const chars = await service.getCharacteristics();
    rxBuffer = [];
    flowWin = [];
    clearInterval(acaiaHeartbeatTimer);
    acaiaHeartbeatTimer = null;

    if (connectedProtocol === 'acaia') {
      const notifyChar = chars.find(c => c.uuid.toLowerCase() === ACAIA_NEW_NOTIFY) || chars.find(c => c.uuid.includes('2a80')) || chars.find(c => c.properties.notify);
      const writeChar = chars.find(c => c.uuid.toLowerCase() === ACAIA_NEW_WRITE) || chars.find(c => c.uuid.includes('2a80')) || chars.find(c => c.properties.write || c.properties.writeWithoutResponse);
      if (!notifyChar) throw new Error('Acaia 무게 채널을 찾지 못했습니다.');
      cmdChar = writeChar || null;

      await notifyChar.startNotifications();
      notifyChar.addEventListener('characteristicvaluechanged', (e) => {
        parseAcaiaStream(new Uint8Array(e.target.value.buffer));
      });

      if (cmdChar) {
        const sendRaw = async (pkt) => {
          if (cmdChar.properties.writeWithoutResponse) await cmdChar.writeValueWithoutResponse(pkt);
          else await cmdChar.writeValueWithResponse(pkt);
        };
        try {
          await sendRaw(ACAIA_CMD.IDENTIFY);
          await new Promise(r => setTimeout(r, 120));
          await sendRaw(ACAIA_CMD.NOTIFY_REQ);
        } catch (e) {}
        acaiaHeartbeatTimer = setInterval(() => {
          if (isConnected && cmdChar) sendRaw(ACAIA_CMD.HEARTBEAT).catch(() => {});
        }, 2700);
      }
    } else if (connectedProtocol === 'bookoo') {
      const notifyChar = chars.find(c => c.uuid.includes('ff11')) || chars.find(c => c.properties.notify);
      const writeChar = chars.find(c => c.uuid.includes('ff12')) || chars.find(c => c.properties.write || c.properties.writeWithoutResponse);
      if (!notifyChar) throw new Error('Bookoo 무게 채널(0xFF11)을 찾지 못했습니다.');
      cmdChar = writeChar || null;
      await notifyChar.startNotifications();
      notifyChar.addEventListener('characteristicvaluechanged', (e) => {
        parseBookooPacket(new Uint8Array(e.target.value.buffer));
      });
    } else {
      const notifyChar = chars.find(c => c.uuid.includes('fff1')) || chars.find(c => c.uuid.includes('fff4'));
      const writeChar = chars.find(c => c.uuid.includes('fff2')) || chars.find(c => c.uuid.includes('fff1') && (c.properties.write || c.properties.writeWithoutResponse));
      const isDotProtocol = Boolean(chars.find(c => c.uuid.includes('fff2')));
      if (!notifyChar) throw new Error('저울 Notify 채널을 찾지 못했습니다.');
      cmdChar = writeChar || null;

      await notifyChar.startNotifications();
      notifyChar.addEventListener('characteristicvaluechanged', (e) => {
        const data = new Uint8Array(e.target.value.buffer);
        if (data.length >= 8 && data[0] === 0xa5 && data[1] === 0x5a) parseDotStream(data);
        else if (isDotProtocol && rxBuffer.length > 0) parseDotStream(data);
        else if (data.length >= 5) {
          let raw = data[1] | (data[2] << 8) | (data[3] << 16);
          if (raw & 0x800000) raw -= 0x1000000;
          emitWeight(raw / 10.0, null, null);
          if (data.length >= 6 && data[5] > 0 && data[5] <= 100) updateBatteryUi(data[5]);
        }
      });

      if (cmdChar && isDotProtocol) {
        const waitMs = (ms) => new Promise(r => setTimeout(r, ms));
        try {
          await cmdChar.writeValueWithoutResponse(DOT_CMD.INIT_UNIT_G);
          await waitMs(120);
          await cmdChar.writeValueWithoutResponse(DOT_CMD.INIT_MODE_STD);
          await waitMs(120);
          await cmdChar.writeValueWithoutResponse(DOT_CMD.REQ_BATTERY);
          setTimeout(() => {
            const b = document.getElementById('scaleBatteryBadge');
            if (isConnected && cmdChar && b && b.textContent === '--%') {
              cmdChar.writeValueWithoutResponse(DOT_CMD.REQ_BATTERY).catch(() => {});
            }
          }, 1500);
        } catch (e) {}
      }
    }

    try {
      const batSvc = await server.getPrimaryService(0x180f);
      const batChar = await batSvc.getCharacteristic(0x2a19);
      const batVal = await batChar.readValue();
      if (batVal.byteLength >= 1) updateBatteryUi(batVal.getUint8(0));
    } catch (e) {}

    isConnected = true;
    document.getElementById('scaleDot').className = 'w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399] shrink-0';
    document.getElementById('connectScaleBtn').style.borderColor = 'rgba(52, 211, 153, 0.45)';
    document.getElementById('scaleStatusText').textContent = device.name || '연결됨';
    window.AppCore.logPacket('SCALE', `${device.name || 'Scale'} 연결 (${connectedProtocol.toUpperCase()})`);
    if (window.AppCore.updateConnectionSlimBar) window.AppCore.updateConnectionSlimBar();
    window.AppCore.showToast(`${device.name || connectedProtocol.toUpperCase()} 연결 완료`);

    device.addEventListener('gattserverdisconnected', () => {
      isConnected = false; cmdChar = null; lowBatWarned = false;
      clearInterval(acaiaHeartbeatTimer); acaiaHeartbeatTimer = null;
      document.getElementById('scaleDot').className = 'w-2 h-2 rounded-full bg-gray-600 shrink-0';
      document.getElementById('scaleStatusText').textContent = '연결 끊김';
      document.getElementById('scaleBatteryBadge').textContent = '--%';
      document.getElementById('connectScaleBtn').style.borderColor = '';
      if (window.AppCore.updateConnectionSlimBar) window.AppCore.updateConnectionSlimBar();
      window.AppCore.logPacket('SCALE', '저울 연결 해제됨');
    });
  }

  async function connect() {
    if (isConnected && device) {
      wasPaired = false;
      clearInterval(acaiaHeartbeatTimer); acaiaHeartbeatTimer = null;
      device.gatt.disconnect();
      return;
    }
    if (!window.AppCore || !window.AppCore.checkBluetoothAvailability()) return;

    let filters = [];
    if (activeDriverId === 'timemore_dot') {
      filters = [{ namePrefix: 'TIMEMORE' }, { namePrefix: 'Timemore' }, { services: [DOT_SERVICE] }];
    } else if (activeDriverId === 'bookoo_themis') {
      filters = [{ namePrefix: 'BOOKOO' }, { namePrefix: 'Bookoo' }, { namePrefix: 'Themis' }, { services: [BOOKOO_SERVICE] }];
    } else if (activeDriverId === 'acaia_lunar') {
      filters = [
        { namePrefix: 'ACAIA' }, { namePrefix: 'LUNAR' }, { namePrefix: 'PYXIS' }, { namePrefix: 'PEARL' },
        { services: [ACAIA_OLD_SERVICE] }, { services: [ACAIA_NEW_SERVICE] }
      ];
    } else {
      filters = [
        { namePrefix: 'TIMEMORE' }, { namePrefix: 'Timemore' },
        { namePrefix: 'BOOKOO' }, { namePrefix: 'Bookoo' }, { namePrefix: 'Themis' },
        { namePrefix: 'ACAIA' }, { namePrefix: 'LUNAR' }, { namePrefix: 'PYXIS' }, { namePrefix: 'PEARL' },
        { services: [DOT_SERVICE] }, { services: [BOOKOO_SERVICE] },
        { services: [ACAIA_OLD_SERVICE] }, { services: [ACAIA_NEW_SERVICE] }
      ];
    }

    try {
      const dev = await navigator.bluetooth.requestDevice({
        filters,
        optionalServices: [DOT_SERVICE, BOOKOO_SERVICE, ACAIA_OLD_SERVICE, ACAIA_NEW_SERVICE, 0x180f]
      });
      await bindConnectedScale(dev);
    } catch (err) {
      document.getElementById('scaleStatusText').textContent = '터치하여 연결';
      if (err.name !== 'NotFoundError') window.AppCore.showToast(`저울 연결 실패: ${err.message}`);
    }
  }

  return {
    connect,
    isConnected: () => isConnected,
    tare: () => writeCmd('TARE', '영점(TARE)'),
    timerStart: () => writeCmd('TIMER_START', '타이머 시작'),
    timerStop: () => writeCmd('TIMER_STOP', '타이머 정지'),
    timerReset: () => writeCmd('TIMER_RESET', '타이머 초기화'),
    onWeight: (fn) => weightListeners.add(fn),
    getDrivers: () => Object.values(SCALE_DRIVERS),
    getDriverId: () => activeDriverId,
    setDriverId: (id) => { if (SCALE_DRIVERS[id]) { activeDriverId = id; try { localStorage.setItem(DRIVER_STORAGE_KEY, id); } catch (e) {} } },
    forceDisconnect: () => {
      wasPaired = false;
      clearInterval(acaiaHeartbeatTimer); acaiaHeartbeatTimer = null;
      try { if (device && device.gatt && device.gatt.connected) device.gatt.disconnect(); } catch (e) {}
    },
    onAppResume: () => {}
  };
})();
