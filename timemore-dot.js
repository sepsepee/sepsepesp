// ============================================================================
// timemore-dot.js — 멀티 저울 BLE 드라이버 (자동 감지: Timemore Dot + Bookoo Themis)
// ============================================================================
window.TimemoreDot = (function () {
  const DRIVER_STORAGE_KEY = 'sepsep_scale_driver_v2';
  const SCALE_DRIVERS = {
    auto: { id: 'auto', label: '자동 감지 (Dot · Bookoo)' },
    timemore_dot: { id: 'timemore_dot', label: 'Timemore Dot (0xFFF0)' },
    bookoo_themis: { id: 'bookoo_themis', label: 'Bookoo Themis (0x0FFE)' }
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

  let device = null;
  let cmdChar = null;
  let connectedProtocol = 'dot'; // 'dot' | 'bookoo'
  let isConnected = false;
  let wasPaired = false;
  let isConnecting = false;
  let lowBatWarned = false;
  let rxBuffer = [];
  let flowWin = [];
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

  async function writeCmd(cmdKey, label) {
    if (!isConnected || !cmdChar) return false;
    const pkt = connectedProtocol === 'bookoo' ? BOOKOO_CMD[cmdKey] : DOT_CMD[cmdKey];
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
    const preferBookoo = activeDriverId === 'bookoo_themis' || (activeDriverId === 'auto' && (nameUpper.includes('BOOKOO') || nameUpper.includes('THEMIS')));

    let service = null;
    if (preferBookoo) {
      try { service = await server.getPrimaryService(BOOKOO_SERVICE); connectedProtocol = 'bookoo'; } catch (e) {}
    }
    if (!service) {
      try { service = await server.getPrimaryService(DOT_SERVICE); connectedProtocol = 'dot'; } catch (e) {}
    }
    if (!service && !preferBookoo) {
      try { service = await server.getPrimaryService(BOOKOO_SERVICE); connectedProtocol = 'bookoo'; } catch (e) {}
    }
    if (!service) throw new Error('지원되는 저울 BLE 서비스(0xFFF0 / 0x0FFE)를 찾지 못했습니다.');

    const chars = await service.getCharacteristics();
    rxBuffer = [];

    if (connectedProtocol === 'bookoo') {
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
        try {
          await cmdChar.writeValueWithoutResponse(DOT_CMD.INIT_UNIT_G);
          await cmdChar.writeValueWithoutResponse(DOT_CMD.INIT_MODE_STD);
          await cmdChar.writeValueWithoutResponse(DOT_CMD.REQ_BATTERY);
        } catch (e) {}
      }
    }

    isConnected = true;
    document.getElementById('scaleDot').className = 'w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399] shrink-0';
    document.getElementById('connectScaleBtn').style.borderColor = 'rgba(52, 211, 153, 0.45)';
    document.getElementById('scaleStatusText').textContent = device.name || '연결됨';
    window.AppCore.logPacket('SCALE', `${device.name || 'Scale'} 연결 (${connectedProtocol.toUpperCase()})`);
    if (window.AppCore.updateConnectionSlimBar) window.AppCore.updateConnectionSlimBar();
    window.AppCore.showToast(`${device.name || (connectedProtocol === 'bookoo' ? 'Bookoo' : 'Timemore Dot')} 연결 완료`);

    device.addEventListener('gattserverdisconnected', () => {
      isConnected = false; cmdChar = null; lowBatWarned = false;
      document.getElementById('scaleDot').className = 'w-2 h-2 rounded-full bg-gray-600 shrink-0';
      document.getElementById('scaleStatusText').textContent = '연결 끊김';
      document.getElementById('scaleBatteryBadge').textContent = '--%';
      document.getElementById('connectScaleBtn').style.borderColor = '';
      if (window.AppCore.updateConnectionSlimBar) window.AppCore.updateConnectionSlimBar();
      window.AppCore.logPacket('SCALE', '저울 연결 해제됨');
    });
  }

  async function trySilentReconnect() {
    if (isConnected || isConnecting || !navigator.bluetooth || !navigator.bluetooth.getDevices) return false;
    isConnecting = true;
    try {
      const devs = await navigator.bluetooth.getDevices();
      const target = devs.find(d => {
        const n = (d.name || '').toUpperCase();
        if (activeDriverId === 'timemore_dot') return n.startsWith('TIMEMORE');
        if (activeDriverId === 'bookoo_themis') return n.includes('BOOKOO') || n.includes('THEMIS');
        return n.startsWith('TIMEMORE') || n.includes('BOOKOO') || n.includes('THEMIS');
      });
      if (!target) return false;
      await Promise.race([
        bindConnectedScale(target),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))
      ]);
      return true;
    } catch (e) {
      return false;
    } finally {
      isConnecting = false;
    }
  }

  async function connect() {
    if (isConnected && device) {
      wasPaired = false;
      device.gatt.disconnect();
      return;
    }
    if (!window.AppCore || !window.AppCore.checkBluetoothAvailability()) return;

    let filters = [];
    if (activeDriverId === 'timemore_dot') {
      filters = [{ namePrefix: 'TIMEMORE' }, { namePrefix: 'Timemore' }, { services: [DOT_SERVICE] }];
    } else if (activeDriverId === 'bookoo_themis') {
      filters = [{ namePrefix: 'BOOKOO' }, { namePrefix: 'Bookoo' }, { namePrefix: 'Themis' }, { services: [BOOKOO_SERVICE] }];
    } else {
      filters = [
        { namePrefix: 'TIMEMORE' }, { namePrefix: 'Timemore' },
        { namePrefix: 'BOOKOO' }, { namePrefix: 'Bookoo' }, { namePrefix: 'Themis' },
        { services: [DOT_SERVICE] }, { services: [BOOKOO_SERVICE] }
      ];
    }

    try {
      const dev = await navigator.bluetooth.requestDevice({
        filters,
        optionalServices: [DOT_SERVICE, BOOKOO_SERVICE]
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
    forceDisconnect: () => { wasPaired = false; try { if (device && device.gatt && device.gatt.connected) device.gatt.disconnect(); } catch (e) {} },
    onAppResume: () => {}
  };
})();
