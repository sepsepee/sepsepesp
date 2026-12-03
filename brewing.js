// ============================================================================
// brewing.js — Timemore Dot 최적화 브루잉(레시피 3슬롯 · 최대 10단계 드립) 모듈
// ============================================================================
window.BrewingApp = (function () {
  const BREW_LOG_KEY = 'sepsep_brewing_logs_v1';
  const BREW_RECIPE_KEY = 'sepsep_brewing_recipes_v2';
  const BREW_SLOTS_KEY = 'sepsep_brewing_slots_v1';
  const MAX_STEPS = 10;

  const DEFAULT_STEPS = [
    { label: '뜸들이기 (Bloom)', targetG: 45, endSec: 40 },
    { label: '1차 푸어', targetG: 135, endSec: 80 },
    { label: '2차 푸어 (마무리)', targetG: 225, endSec: 135 }
  ];

  let brewMode = 'auto'; // 'manual' | 'auto' | 'guide'
  let doseG = 15.0;
  let targetRatio = 15;
  let waterTempC = 93;
  let steps = JSON.parse(JSON.stringify(DEFAULT_STEPS));
  try {
    const saved = JSON.parse(localStorage.getItem(BREW_RECIPE_KEY) || 'null');
    if (Array.isArray(saved) && saved.length) steps = saved.slice(0, MAX_STEPS);
  } catch (e) {}

  let customRecipes = [null, null, null];
  try {
    const raw = JSON.parse(localStorage.getItem(BREW_SLOTS_KEY) || 'null');
    if (Array.isArray(raw) && raw.length === 3) customRecipes = raw;
  } catch (e) {}
  let activeRecipeIdx = null;
  let editingRecipeIdx = 0;
  let draftSteps = [];

  let currentWeight = 0.0;
  let currentFlow = 0.0;
  let lastWeight = 0.0;
  let lastWeightTime = Date.now();
  let isRunning = false;
  let isWaitingFirstDrop = false;
  let startTime = null;
  let pausedElapsed = 0;
  let elapsedSec = 0;
  let timerInterval = null;
  let simInterval = null;
  let chartPoints = [];
  let lastAutoSavedBrewId = null;
  let peakWeight = 0;
  let flowSamples = [];
  let cuedSteps = new Set();
  let targetReachedNotified = false;
  let stableSamples = [];
  let autoDoseLocked = false;

  function getTargetTotalG() {
    return brewMode === 'guide' && steps.length ? steps[steps.length - 1].targetG : Math.round(doseG * targetRatio);
  }

  function clearActiveRecipeIfEdited() {
    if (activeRecipeIdx !== null) {
      activeRecipeIdx = null;
      renderBrewRecipesGrid();
    }
  }

  function renderBrewRecipesGrid() {
    const grid = document.getElementById('brewRecipesGrid');
    if (!grid) return;
    grid.innerHTML = customRecipes.map((r, idx) => {
      const isSaved = Boolean(r);
      const isActive = isSaved && activeRecipeIdx === idx;
      if (!isSaved) {
        return `<button type="button" onclick="window.BrewingApp.openRecipeModal(${idx})" class="rounded-xl border border-dashed border-gray-700 bg-[#0c0e12]/70 px-2 py-1.5 flex items-center justify-between gap-1 min-w-0 btn-press"><span class="text-[10px] font-bold text-gray-400">R${idx + 1}</span><span class="text-[10px] text-gray-500">+ 저장</span></button>`;
      }
      return `<div class="rounded-xl border ${isActive ? 'border-cyan-400 bg-cyan-500/15' : 'border-emerald-500/40 bg-[#0e1319]'} px-1.5 py-1 flex items-center justify-between gap-1 min-w-0 transition"><button type="button" onclick="window.BrewingApp.applyRecipe(${idx})" class="flex items-center gap-1 min-w-0 flex-1 text-left"><span class="w-1.5 h-1.5 rounded-full ${isActive ? 'bg-cyan-400' : 'bg-emerald-400'} shrink-0"></span><span class="text-[10px] font-bold ${isActive ? 'text-cyan-200' : 'text-white'} truncate">${r.name}</span></button><button type="button" onclick="window.BrewingApp.openRecipeModal(${idx})" class="text-[9px] px-1 py-0.5 rounded bg-gray-800/90 hover:bg-gray-700 text-cyan-300 font-semibold shrink-0">저장</button></div>`;
    }).join('');
  }

  function updateDisplays() {
    const safeW = Math.max(0, currentWeight);
    const totalTarget = getTargetTotalG();
    document.getElementById('brewWeightDisplay').textContent = safeW.toFixed(1);
    document.getElementById('brewFlowDisplay').textContent = `${Math.max(0, currentFlow).toFixed(1)} g/s`;
    document.getElementById('brewDoseDisplay').textContent = `${doseG.toFixed(1)}g`;
    document.getElementById('brewRatioTargetDisplay').textContent = `1:${targetRatio}`;
    document.getElementById('brewTotalTargetDisplay').textContent = `${totalTarget}g`;
    document.getElementById('brewTempDisplay').textContent = `${waterTempC}°C`;
    document.getElementById('brewLiveRatioDisplay').textContent = doseG > 0 ? `1:${(safeW / doseG).toFixed(1)}` : '1:0.0';
    document.getElementById('brewProgressBar').style.width = `${totalTarget > 0 ? Math.min(100, (safeW / totalTarget) * 100) : 0}%`;

    const zoneEl = document.getElementById('brewFlowZoneBadge');
    if (zoneEl) {
      if (!isRunning || currentFlow <= 0.2) {
        zoneEl.textContent = '대기';
        zoneEl.className = 'text-[9px] px-1.5 py-0.5 rounded bg-gray-800 text-gray-400 font-bold';
      } else if (currentFlow >= 4.0 && currentFlow <= 7.5) {
        zoneEl.textContent = '적정';
        zoneEl.className = 'text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold';
      } else if (currentFlow < 4.0) {
        zoneEl.textContent = '느림';
        zoneEl.className = 'text-[9px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30 font-bold';
      } else {
        zoneEl.textContent = '빠름';
        zoneEl.className = 'text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold';
      }
    }

    const actionLbl = document.getElementById('brewTimerBtnLabel');
    if (isRunning) actionLbl.innerHTML = `<span>⏸ 일시정지</span><span class="text-[11px] font-bold opacity-90">${window.AppCore.formatTime(elapsedSec)}</span>`;
    else if (isWaitingFirstDrop) actionLbl.innerHTML = `<span class="text-xs">💧 물줄기 대기</span><span class="text-[10px] font-semibold opacity-80">첫 물줄기 감지</span>`;
    else if (elapsedSec > 0) actionLbl.innerHTML = `<span>▶ 재개</span><span class="text-[11px] font-bold opacity-90">${window.AppCore.formatTime(elapsedSec)}</span>`;
    else actionLbl.textContent = '▶ 타이머 시작';

    renderGuideSteps();
  }

  function renderGuideSteps() {
    const panel = document.getElementById('brewGuidePanel');
    if (brewMode !== 'guide') { panel.classList.add('hidden'); return; }
    panel.classList.remove('hidden');
    document.getElementById('brewStepCountBadge').textContent = `(${steps.length}/${MAX_STEPS})`;

    let activeIdx = steps.findIndex(st => currentWeight < st.targetG - 1);
    if (activeIdx === -1) activeIdx = steps.length - 1;

    document.getElementById('brewGuideList').innerHTML = steps.map((st, idx) => {
      const done = currentWeight >= st.targetG - 1;
      const isCur = idx === activeIdx && !done;
      const remG = Math.max(0, +(st.targetG - currentWeight).toFixed(0));
      const remSec = Math.max(0, st.endSec - elapsedSec);
      const curHint = isCur ? ` <span class="text-[10px] text-cyan-300 font-bold">(+${remG}g · ${remSec}s)</span>` : '';
      return `<div class="rounded-xl px-2 py-1 border ${isCur ? 'border-cyan-500/70 bg-cyan-500/10' : done ? 'border-emerald-500/35 bg-emerald-500/10' : 'border-gray-800 bg-[#090b0f]'} flex items-center justify-between gap-1 text-[11px]"><div class="flex items-center gap-1.5 min-w-0"><span class="w-4 h-4 rounded-full text-[9px] font-bold flex items-center justify-center shrink-0 ${done ? 'bg-emerald-500 text-gray-950' : isCur ? 'bg-cyan-400 text-gray-950' : 'bg-gray-800 text-gray-400'}">${done ? '✓' : idx + 1}</span><span class="font-semibold text-gray-100 truncate">${st.label}${curHint}</span></div><div class="mono-num text-[11px] shrink-0"><span class="font-bold text-orange-300">${st.targetG}g</span> <span class="text-gray-500">· ${window.AppCore.formatTime(st.endSec)}</span></div></div>`;
    }).join('');
  }

  function renderDraftStepsEditor() {
    document.getElementById('modalStepCountLabel').textContent = `(${draftSteps.length}/${MAX_STEPS})`;
    document.getElementById('addBrewStepBtn').disabled = draftSteps.length >= MAX_STEPS;
    document.getElementById('addBrewStepBtn').className = draftSteps.length >= MAX_STEPS
      ? 'px-3 py-2 rounded-xl bg-gray-900 text-gray-600 border border-gray-800 text-xs font-bold cursor-not-allowed'
      : 'px-3 py-2 rounded-xl bg-gray-800 hover:bg-gray-700 text-cyan-300 border border-cyan-500/30 text-xs font-bold btn-press';

    document.getElementById('guideStepsEditor').innerHTML = draftSteps.map((st, idx) => `
      <div class="grid grid-cols-12 gap-1 items-center text-xs">
        <input data-idx="${idx}" data-field="label" type="text" value="${st.label}" class="col-span-5 bg-[#0b0d11] border border-gray-700 rounded-lg px-2 py-1.5 text-white text-[11px]" />
        <input data-idx="${idx}" data-field="targetG" type="number" value="${st.targetG}" class="col-span-3 mono-num bg-[#0b0d11] border border-gray-700 rounded-lg px-1.5 py-1.5 text-orange-300 text-[11px]" />
        <input data-idx="${idx}" data-field="endSec" type="number" value="${st.endSec}" class="col-span-3 mono-num bg-[#0b0d11] border border-gray-700 rounded-lg px-1.5 py-1.5 text-cyan-300 text-[11px]" />
        <button type="button" onclick="window.BrewingApp.removeDraftStep(${idx})" class="col-span-1 text-gray-500 hover:text-rose-400 font-bold text-xs text-center" title="단계 삭제">✕</button>
      </div>`).join('');
  }

  function syncDraftInputsFromDom() {
    document.querySelectorAll('#guideStepsEditor input').forEach(inp => {
      const i = Number(inp.dataset.idx), f = inp.dataset.field;
      if (!draftSteps[i]) return;
      draftSteps[i][f] = f === 'label' ? (inp.value.trim() || `${i + 1}단계`) : Math.max(1, Number(inp.value) || 0);
    });
  }

  function resizeChart() {
    const canvas = document.getElementById('brewChart');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    canvas.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    drawChart();
  }

  function drawChart() {
    const canvas = document.getElementById('brewChart');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = rect.width, h = rect.height;
    if (w === 0 || h === 0) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255,255,255,0.05)'; ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) { const y = (h / 3) * i; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

    const maxW = Math.max(getTargetTotalG() * 1.1, 100);
    const targetY = h - (getTargetTotalG() / maxW) * (h - 12) - 6;
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.45)'; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(0, targetY); ctx.lineTo(w, targetY); ctx.stroke(); ctx.setLineDash([]);

    if (chartPoints.length < 2) return;
    const maxFlow = 15;
    ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2; ctx.beginPath();
    chartPoints.forEach((pt, idx) => {
      const x = (idx / Math.max(chartPoints.length - 1, 1)) * w;
      const y = h - (Math.min(pt.f, maxFlow) / maxFlow) * (h - 12) - 6;
      idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 2.5; ctx.beginPath();
    chartPoints.forEach((pt, idx) => {
      const x = (idx / Math.max(chartPoints.length - 1, 1)) * w;
      const y = h - (Math.min(pt.w, maxW) / maxW) * (h - 12) - 6;
      idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  function handleWeight(newW, reportedFlow = null) {
    const now = Date.now();
    if (reportedFlow !== null) currentFlow = Math.max(0, reportedFlow);
    else {
      const dt = (now - lastWeightTime) / 1000;
      if (dt >= 0.15) {
        const rf = (newW - lastWeight) / dt;
        currentFlow = rf > 0.05 ? rf : 0.0;
        lastWeight = newW; lastWeightTime = now;
      }
    }
    currentWeight = newW;
    if (newW < 1.0) autoDoseLocked = false;

    const autoDoseEl = document.getElementById('brewAutoDoseToggle');
    if (brewMode !== 'manual' && autoDoseEl && autoDoseEl.checked && !isRunning && !isWaitingFirstDrop && !autoDoseLocked && newW >= 5.0 && newW <= 120.0) {
      stableSamples.push({ t: now, w: newW });
      stableSamples = stableSamples.filter(s => now - s.t <= 900);
      if (stableSamples.length >= 4 && (now - stableSamples[0].t) >= 650) {
        const ws = stableSamples.map(s => s.w);
        if (Math.max(...ws) - Math.min(...ws) <= 0.2) {
          doseG = +newW.toFixed(1);
          autoDoseLocked = true;
          clearActiveRecipeIfEdited();
          window.AppCore.playAlert('step');
          window.AppCore.showToast(`🫘 원두 도징 자동 입력: ${doseG.toFixed(1)}g`);
        }
      }
    } else if (!isRunning && (newW < 5.0 || newW > 120.0)) {
      stableSamples = [];
    }

    if (isWaitingFirstDrop && newW >= 0.5) {
      isWaitingFirstDrop = false;
      window.AppCore.playAlert('step');
      startTimerNow(true);
    }
    if (isRunning) {
      peakWeight = Math.max(peakWeight, currentWeight);
      if (currentFlow > 0.1) flowSamples.push(currentFlow);

      if (!targetReachedNotified && currentWeight >= getTargetTotalG()) {
        targetReachedNotified = true;
        window.AppCore.playAlert('done');
        window.AppCore.showToast(`🎯 목표 물량(${getTargetTotalG()}g) 도달!`);
      }

      const liftEl = document.getElementById('brewLiftStopToggle');
      if (brewMode !== 'manual' && liftEl && liftEl.checked && peakWeight >= 30 && elapsedSec >= 15 && (peakWeight - currentWeight) >= 20) {
        window.AppCore.playAlert('done');
        pauseTimerNow();
        window.AppCore.showToast('☕ 서버 들어올림 감지 · 타이머 자동 정지');
        return;
      }

      chartPoints.push({ t: elapsedSec, w: Math.max(0, currentWeight), f: currentFlow });
      if (chartPoints.length > 240) chartPoints.shift();
      drawChart();
    }
    updateDisplays();
  }

  function startTimerNow(syncDot = true) {
    if (isRunning) return;
    isRunning = true; lastAutoSavedBrewId = null;
    document.getElementById('saveBrewLogBtn').textContent = '브루 저장';
    startTime = Date.now() - pausedElapsed * 1000;
    if (syncDot && window.TimemoreDot.isConnected()) window.TimemoreDot.timerStart();

    const btn = document.getElementById('brewTimerActionBtn');
    btn.className = 'col-span-6 py-2 px-2 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-xs sm:text-sm shadow-lg shadow-rose-600/30 transition btn-press flex items-center justify-center min-w-0 overflow-hidden whitespace-nowrap';

    timerInterval = setInterval(() => {
      elapsedSec = Math.floor((Date.now() - startTime) / 1000);
      pausedElapsed = elapsedSec;
      if (brewMode === 'guide') {
        steps.forEach((st, idx) => {
          if (st.endSec >= 5 && elapsedSec === st.endSec - 3 && !cuedSteps.has(idx)) {
            cuedSteps.add(idx);
            window.AppCore.playAlert('step');
          }
        });
      }
      updateDisplays();
    }, 250);
    updateDisplays();
  }

  function pauseTimerNow() {
    if (!isRunning && !isWaitingFirstDrop) return;
    isRunning = false; isWaitingFirstDrop = false;
    clearInterval(timerInterval); clearInterval(simInterval); simInterval = null;
    if (window.TimemoreDot.isConnected()) window.TimemoreDot.timerStop();

    const btn = document.getElementById('brewTimerActionBtn');
    btn.className = 'col-span-6 py-2 px-2 rounded-2xl bg-gradient-to-r from-cyan-500 to-teal-500 hover:from-cyan-400 hover:to-teal-400 text-gray-950 font-extrabold text-xs sm:text-sm shadow-lg shadow-cyan-500/25 transition btn-press flex items-center justify-center min-w-0 overflow-hidden whitespace-nowrap';

    if (window.AppCore.isAutoSaveEnabled() && (currentWeight >= 5 || elapsedSec >= 10)) {
      const entry = buildBrewEntry(true);
      const logs = window.AppCore.getLogs(BREW_LOG_KEY);
      logs.unshift(entry);
      window.AppCore.setLogs(BREW_LOG_KEY, logs);
      lastAutoSavedBrewId = entry.id;
      document.getElementById('saveBrewLogBtn').textContent = '메모 반영';
      window.AppCore.showToast(`✅ 브루잉 자동 저장됨 (${entry.yield}g · ${entry.timeStr})`);
    }
    updateDisplays();
  }

  function buildBrewEntry(isAuto) {
    const y = Math.max(0, +currentWeight.toFixed(1));
    const recipeName = activeRecipeIdx !== null && customRecipes[activeRecipeIdx] ? customRecipes[activeRecipeIdx].name : '';
    const note = document.getElementById('brewNoteInput').value.trim() || recipeName || (isAuto ? `브루잉 (${brewMode === 'guide' ? '가이드' : '자유'})` : '브루잉 기록');
    return {
      id: Date.now(), type: 'brewing',
      date: new Date().toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
      note, dose: doseG, yield: y, target: getTargetTotalG(),
      timeStr: window.AppCore.formatTime(elapsedSec),
      ratio: doseG > 0 ? `1:${(y / doseG).toFixed(1)}` : '1:0.0',
      temp: waterTempC,
      avgFlow: flowSamples.length ? +(flowSamples.reduce((a, b) => a + b, 0) / flowSamples.length).toFixed(2) : undefined
    };
  }

  function setMode(mode) {
    brewMode = mode;
    const map = { manual: 'brewModeManualBtn', auto: 'brewModeAutoBtn', guide: 'brewModeGuideBtn' };
    Object.entries(map).forEach(([k, id]) => {
      document.getElementById(id).className = k === mode
        ? 'py-1 px-1.5 rounded-lg bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 text-[11px] font-bold whitespace-nowrap btn-press'
        : 'py-1 px-1.5 rounded-lg text-gray-400 hover:text-gray-200 border border-transparent text-[11px] font-semibold whitespace-nowrap btn-press';
    });
    const spBar = document.getElementById('brewSpecialBar');
    if (spBar) spBar.classList.toggle('hidden', mode === 'manual');
    updateDisplays(); drawChart();
  }

  function init() {
    window.TimemoreDot.onWeight((w, f) => {
      if (window.AppCore.getActiveTab() === 'brewing') handleWeight(w, f);
    });

    document.getElementById('brewModeManualBtn').addEventListener('click', () => setMode('manual'));
    document.getElementById('brewModeAutoBtn').addEventListener('click', () => setMode('auto'));
    document.getElementById('brewModeGuideBtn').addEventListener('click', () => setMode('guide'));

    document.getElementById('brewDoseMinusBtn').addEventListener('click', () => { doseG = Math.max(5, +(Math.floor((doseG - 0.01) * 2) / 2).toFixed(1)); clearActiveRecipeIfEdited(); updateDisplays(); drawChart(); });
    document.getElementById('brewDosePlusBtn').addEventListener('click', () => { doseG = Math.min(120, +(Math.ceil((doseG + 0.01) * 2) / 2).toFixed(1)); clearActiveRecipeIfEdited(); updateDisplays(); drawChart(); });
    document.getElementById('brewRatioMinusBtn').addEventListener('click', () => { targetRatio = Math.max(10, targetRatio - 1); clearActiveRecipeIfEdited(); updateDisplays(); drawChart(); });
    document.getElementById('brewRatioPlusBtn').addEventListener('click', () => { targetRatio = Math.min(20, targetRatio + 1); clearActiveRecipeIfEdited(); updateDisplays(); drawChart(); });
    document.getElementById('brewTempMinusBtn').addEventListener('click', () => { waterTempC = Math.max(80, waterTempC - 1); clearActiveRecipeIfEdited(); updateDisplays(); });
    document.getElementById('brewTempPlusBtn').addEventListener('click', () => { waterTempC = Math.min(100, waterTempC + 1); clearActiveRecipeIfEdited(); updateDisplays(); });

    document.getElementById('brewTareBtn').addEventListener('click', () => {
      currentWeight = 0; lastWeight = 0; currentFlow = 0; updateDisplays();
      window.TimemoreDot.tare();
      window.AppCore.showToast('저울 영점(0.0g) 조절됨');
    });

    document.getElementById('brewTimerActionBtn').addEventListener('click', () => {
      if (isRunning || isWaitingFirstDrop) { pauseTimerNow(); return; }
      const autoTare = document.getElementById('brewAutoTareToggle').checked;
      if (brewMode !== 'manual' && elapsedSec === 0) {
        peakWeight = 0; flowSamples = []; cuedSteps.clear(); targetReachedNotified = false;
        if (autoTare) {
          currentWeight = 0; lastWeight = 0;
          if (window.TimemoreDot.isConnected()) window.TimemoreDot.tare();
        }
        isWaitingFirstDrop = true;
        window.AppCore.showToast('💧 첫 물줄기(0.5g) 감지 시 타이머가 자동 시작됩니다.');
        updateDisplays();
      } else {
        startTimerNow(true);
      }
    });

    document.getElementById('brewApplyDoseBtn').addEventListener('click', () => {
      if (currentWeight < 3 || currentWeight > 120) { window.AppCore.showToast('원두 무게(3~120g)를 저울에 올려주세요.'); return; }
      doseG = +currentWeight.toFixed(1);
      clearActiveRecipeIfEdited(); updateDisplays(); drawChart();
      window.AppCore.playAlert('step');
      window.AppCore.showToast(`🫘 원두 도징 ${doseG.toFixed(1)}g 적용됨`);
    });

    document.getElementById('brewResetBtn').addEventListener('click', () => {
      isRunning = false; isWaitingFirstDrop = false;
      clearInterval(timerInterval); clearInterval(simInterval); simInterval = null;
      elapsedSec = 0; pausedElapsed = 0; currentFlow = 0; chartPoints = []; lastAutoSavedBrewId = null;
      peakWeight = 0; flowSamples = []; cuedSteps.clear(); targetReachedNotified = false;
      document.getElementById('saveBrewLogBtn').textContent = '브루 저장';
      if (window.TimemoreDot.isConnected()) window.TimemoreDot.timerReset();
      document.getElementById('brewTimerActionBtn').className = 'col-span-6 py-2 rounded-2xl bg-gradient-to-r from-cyan-500 to-teal-500 hover:from-cyan-400 hover:to-teal-400 text-gray-950 font-extrabold text-sm sm:text-base shadow-lg shadow-cyan-500/25 transition btn-press flex items-center justify-center whitespace-nowrap';
      updateDisplays(); drawChart();
    });

    document.getElementById('simBrewBtn').addEventListener('click', () => {
      if (isRunning) { pauseTimerNow(); return; }
      chartPoints = []; currentWeight = 0; lastWeight = 0;
      startTimerNow(false);
      window.AppCore.showToast('브루잉 시뮬레이션 시작');
      simInterval = setInterval(() => {
        if (!isRunning) { clearInterval(simInterval); return; }
        handleWeight(+(currentWeight + (elapsedSec < 30 ? 0.6 : 1.1)).toFixed(1));
        if (currentWeight >= getTargetTotalG()) pauseTimerNow();
      }, 250);
    });

    document.getElementById('saveBrewLogBtn').addEventListener('click', () => {
      const input = document.getElementById('brewNoteInput');
      const note = input.value.trim();
      if (lastAutoSavedBrewId !== null) {
        const logs = window.AppCore.getLogs(BREW_LOG_KEY);
        const idx = logs.findIndex(x => x.id === lastAutoSavedBrewId);
        if (idx !== -1) {
          if (!note) { window.AppCore.showToast('수정할 메모를 입력해 주세요.'); return; }
          logs[idx].note = note; window.AppCore.setLogs(BREW_LOG_KEY, logs); input.value = '';
          window.AppCore.showToast(`✏️ 브루잉 메모를 '${note}'로 반영했습니다.`);
          return;
        }
      }
      if (currentWeight <= 0.3 && elapsedSec === 0) { window.AppCore.showToast('저장할 브루잉 데이터가 없습니다.'); return; }
      const entry = buildBrewEntry(false);
      const logs = window.AppCore.getLogs(BREW_LOG_KEY);
      logs.unshift(entry); window.AppCore.setLogs(BREW_LOG_KEY, logs); input.value = '';
      window.AppCore.showToast(`✅ 브루잉 기록 저장 완료 (${entry.yield}g)`);
    });

    // Dynamic 1..10 steps modal
    document.getElementById('editBrewGuideBtn').addEventListener('click', () => {
      draftSteps = JSON.parse(JSON.stringify(steps));
      renderDraftStepsEditor();
      document.getElementById('brewGuideModal').classList.remove('hidden');
    });
    document.getElementById('closeBrewGuideBtn').addEventListener('click', () => document.getElementById('brewGuideModal').classList.add('hidden'));
    document.getElementById('addBrewStepBtn').addEventListener('click', () => {
      syncDraftInputsFromDom();
      if (draftSteps.length >= MAX_STEPS) { window.AppCore.showToast(`최대 ${MAX_STEPS}단계까지만 추가할 수 있습니다.`); return; }
      const prev = draftSteps[draftSteps.length - 1] || { targetG: 0, endSec: 0 };
      draftSteps.push({
        label: `${draftSteps.length}차 푸어`,
        targetG: prev.targetG + 45,
        endSec: prev.endSec + 30
      });
      renderDraftStepsEditor();
    });
    document.getElementById('saveBrewGuideBtn').addEventListener('click', () => {
      syncDraftInputsFromDom();
      steps = JSON.parse(JSON.stringify(draftSteps));
      clearActiveRecipeIfEdited();
      try { localStorage.setItem(BREW_RECIPE_KEY, JSON.stringify(steps)); } catch (e) {}
      document.getElementById('brewGuideModal').classList.add('hidden');
      updateDisplays(); drawChart();
      window.AppCore.showToast(`✅ ${steps.length}단계 드립 가이드 적용됨`);
    });

    // Custom Recipe Slots (R1~R3) modal
    const rModal = document.getElementById('brewRecipeSaveModal');
    document.getElementById('closeBrewRecipeModalBtn').addEventListener('click', () => rModal.classList.add('hidden'));
    document.getElementById('confirmBrewRecipeSaveBtn').addEventListener('click', () => {
      const name = document.getElementById('brewRecipeNameInput').value.trim() || `레시피 ${editingRecipeIdx + 1}`;
      customRecipes[editingRecipeIdx] = {
        name, doseG, targetRatio, waterTempC,
        steps: JSON.parse(JSON.stringify(steps))
      };
      activeRecipeIdx = editingRecipeIdx;
      try { localStorage.setItem(BREW_SLOTS_KEY, JSON.stringify(customRecipes)); } catch (e) {}
      renderBrewRecipesGrid();
      rModal.classList.add('hidden');
      window.AppCore.showToast(`✅ 브루잉 레시피 R${editingRecipeIdx + 1} [${name}] 저장됨`);
    });
    document.getElementById('clearBrewRecipeSlotBtn').addEventListener('click', () => {
      customRecipes[editingRecipeIdx] = null;
      if (activeRecipeIdx === editingRecipeIdx) activeRecipeIdx = null;
      try { localStorage.setItem(BREW_SLOTS_KEY, JSON.stringify(customRecipes)); } catch (e) {}
      renderBrewRecipesGrid();
      rModal.classList.add('hidden');
    });

    renderBrewRecipesGrid();
    setMode('auto');
    resizeChart();
    window.addEventListener('resize', resizeChart);
  }

  return {
    init,
    resizeChart,
    getLogKey: () => BREW_LOG_KEY,
    getDose: () => doseG,
    setDose: (v) => { doseG = Math.max(5, Math.min(120, +Number(v).toFixed(1))); clearActiveRecipeIfEdited(); updateDisplays(); drawChart(); },
    getRecipeDraft: () => ({ name: document.getElementById('brewRecipeNameInput').value.trim() || '공유 레시피', doseG, targetRatio, waterTempC, steps: JSON.parse(JSON.stringify(steps)) }),
    importRecipeToSlot: (idx, r) => {
      if (idx < 0 || idx > 2 || !r) return;
      customRecipes[idx] = r;
      try { localStorage.setItem(BREW_SLOTS_KEY, JSON.stringify(customRecipes)); } catch (e) {}
      renderBrewRecipesGrid();
      window.AppCore.showToast(`✅ 공유 브루잉 레시피 [${r.name}] → R${idx + 1} 저장 완료`);
    },
    removeDraftStep: (idx) => {
      syncDraftInputsFromDom();
      if (draftSteps.length <= 1) { window.AppCore.showToast('최소 1단계는 유지해야 합니다.'); return; }
      draftSteps.splice(idx, 1);
      renderDraftStepsEditor();
    },
    applyRecipe: (idx) => {
      const r = customRecipes[idx];
      if (!r) return;
      activeRecipeIdx = idx;
      doseG = r.doseG; targetRatio = r.targetRatio; waterTempC = r.waterTempC;
      steps = JSON.parse(JSON.stringify(r.steps || DEFAULT_STEPS));
      try { localStorage.setItem(BREW_RECIPE_KEY, JSON.stringify(steps)); } catch (e) {}
      renderBrewRecipesGrid(); updateDisplays(); drawChart();
      window.AppCore.showToast(`레시피 [${r.name}] 불러옴 (${steps.length}단계)`);
    },
    openRecipeModal: (idx) => {
      editingRecipeIdx = idx;
      document.getElementById('brewRecipeModalTitle').textContent = `브루잉 레시피 R${idx + 1} 저장`;
      document.getElementById('brewRecipeSummaryBox').textContent = `도징 ${doseG}g · 1:${targetRatio} · ${waterTempC}°C · ${steps.length}단계 (총 ${getTargetTotalG()}g)`;
      document.getElementById('brewRecipeNameInput').value = customRecipes[idx] ? customRecipes[idx].name : `드립 ${idx + 1}`;
      document.getElementById('brewRecipeSaveModal').classList.remove('hidden');
    }
  };
})();
