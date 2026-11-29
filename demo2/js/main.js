'use strict';

/*************************************************************************
 * 14. YARDIMCI FONKSİYONLAR VE AKSİYONLAR
 *************************************************************************/
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toastBanner');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function selectProvince(provId) {
  if (!PROVINCE_MAP[provId]) return;
  state.selectedProvinceId = provId;
  updateMapVisuals();
  renderDistrictDemoPanel();
  renderProvinceDetail();
  renderMilliBakiyeInspector();
  renderTableBody();
}

function selectDistrict(distId) {
  state.selectedDistrictId = distId;
  renderDistrictDemoPanel();
}

function normalizeTargetVotes() {
  const sum = PARTIES.reduce((acc, p) => acc + Math.max(0, Number(state.targetVotes[p.id]) || 0), 0);
  if (sum <= 0) {
    state.targetVotes = { ...PRESETS.base2023 };
  } else {
    for (const p of PARTIES) {
      state.targetVotes[p.id] = Number((((state.targetVotes[p.id] || 0) / sum) * 100).toFixed(2));
    }
  }
  recomputeAndRender();
  showToast("Parti hedefleri orantılı olarak %100'e dengelendi.");
}

function applyPreset(presetName) {
  if (presetName === 'reset') {
    state.targetVotes = { ...PRESETS.base2023 };
    state.uncertaintyNational = 0;
    state.uncertaintyProvince = 0;
    state.uncertaintyDistrict = 0;
    state.ipfEnabled = true;
    state.alliances = [];
    state.voteGroups = [];
  } else if (presetName === 'base2023') {
    state.targetVotes = { ...PRESETS.base2023 };
  } else if (PRESETS[presetName]) {
    state.targetVotes = { ...PRESETS[presetName] };
  }
  recomputeAndRender();
}

function rerollScenario() {
  state.simSeed = (Math.floor(Math.random() * 0x7fffffff) ^ Date.now()) >>> 0;
  state.drawCount += 1;
  if (state.uncertaintyNational === 0 && state.uncertaintyProvince === 0 && state.uncertaintyDistrict === 0) {
    state.uncertaintyNational = 15;
    state.uncertaintyProvince = 20;
    state.uncertaintyDistrict = 20;
    showToast('Örneklem çekmek için varsayılan belirsizlik (15 ulusal · 20 il · 20 ilçe) açıldı.');
  }
  recomputeAndRender();
}

function recomputeAndRender(activeInputPartyId = null) {
  state.baseSeats = computeBaselineSeats(
    state.thresholdEnabled,
    state.seatSystem,
    state.alliances,
    state.allianceMode
  );
  state.sim = runSimulation();
  updatePartyControlsUI(activeInputPartyId);
  renderSummaryCards();
  updateMapVisuals();
  renderDistrictDemoPanel();
  renderProvinceDetail();
  renderTableBody();
}

/*************************************************************************
 * 15. OLAY DİNLEYİCİLERİ VE GÜVENLİ BAŞLATMA (safeBoot)
 *************************************************************************/
function bindAllEvents() {
  // Metodoloji çekmecesi
  document.getElementById('toggleMethodologyBtn').addEventListener('click', () => {
    const drawer = document.getElementById('methodologyDrawer');
    const chev = document.getElementById('methodologyChevron');
    const hidden = drawer.classList.toggle('hidden');
    chev.style.transform = hidden ? 'rotate(0deg)' : 'rotate(180deg)';
  });

  document.getElementById('topResetAllBtn').addEventListener('click', () => {
    applyPreset('reset');
    showToast('Tüm ayarlar 2023 başlangıç durumuna sıfırlandı.');
  });

  // Seçim sistemi & baraj
  document.querySelectorAll('.seat-system-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.seatSystem = btn.getAttribute('data-seat-system');
      recomputeAndRender();
    });
  });

  document.getElementById('thresholdToggle').addEventListener('change', (e) => {
    state.thresholdEnabled = e.target.checked;
    recomputeAndRender();
  });

  // Hazır senaryo butonları
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyPreset(btn.getAttribute('data-preset'));
    });
  });

  // Belirsizlik & IPF olayları
  document.getElementById('uncertaintyNationalSlider').addEventListener('input', (e) => {
    state.uncertaintyNational = Number(e.target.value) || 0;
    recomputeAndRender();
  });
  document.getElementById('uncertaintyProvinceSlider').addEventListener('input', (e) => {
    state.uncertaintyProvince = Number(e.target.value) || 0;
    recomputeAndRender();
  });
  document.getElementById('uncertaintyDistrictSlider').addEventListener('input', (e) => {
    state.uncertaintyDistrict = Number(e.target.value) || 0;
    recomputeAndRender();
  });
  document.getElementById('ipfToggle').addEventListener('change', (e) => {
    state.ipfEnabled = e.target.checked;
    recomputeAndRender();
  });
  document.getElementById('rerollUncertaintyBtn').addEventListener('click', rerollScenario);
  document.getElementById('resetUncertaintyBtn').addEventListener('click', () => {
    state.uncertaintyNational = 0;
    state.uncertaintyProvince = 0;
    state.uncertaintyDistrict = 0;
    recomputeAndRender();
  });

  // Demo Tokat ilçe haritası kontrolleri
  document.querySelectorAll('.district-map-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.districtMapMode = btn.getAttribute('data-district-map-mode');
      renderDistrictDemoPanel();
    });
  });
  const distLblToggle = document.getElementById('showDistrictLabelsToggle');
  if (distLblToggle) {
    distLblToggle.addEventListener('change', (e) => {
      state.showDistrictLabels = e.target.checked;
      renderDistrictDemoPanel();
    });
  }

  // Oy dağıtım grupları olayları
  document.getElementById('voteGroupPresetBtn').addEventListener('click', applyVoteGroupPresetBlocks);
  document.getElementById('voteGroupClearBtn').addEventListener('click', () => {
    state.voteGroups = [];
    recomputeAndRender();
  });
  document.getElementById('addVoteGroupBtn').addEventListener('click', () => {
    const inp = document.getElementById('newVoteGroupNameInput');
    addVoteGroup(inp.value);
    inp.value = '';
  });
  document.getElementById('newVoteGroupNameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const inp = e.target;
      addVoteGroup(inp.value);
      inp.value = '';
    }
  });

  // İttifak yönetimi olayları
  document.getElementById('alliancePreset2023Btn').addEventListener('click', applyAlliancePreset2023);
  document.getElementById('allianceClearBtn').addEventListener('click', () => {
    state.alliances = [];
    recomputeAndRender();
  });
  document.getElementById('addAllianceBtn').addEventListener('click', () => {
    const inp = document.getElementById('newAllianceNameInput');
    addAlliance(inp.value);
    inp.value = '';
  });
  document.getElementById('newAllianceNameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const inp = e.target;
      addAlliance(inp.value);
      inp.value = '';
    }
  });
  document.querySelectorAll('.alliance-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.allianceMode = btn.getAttribute('data-alliance-mode');
      recomputeAndRender();
    });
  });

  // Dengeleme ve sıfırlama butonları
  document.getElementById('normalizeVotesBtn').addEventListener('click', normalizeTargetVotes);
  document.getElementById('resetVotesBtn').addEventListener('click', () => applyPreset('base2023'));

  // Harita görünüm kontrolleri
  document.querySelectorAll('.map-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mapMode = btn.getAttribute('data-map-mode');
      renderSummaryCards();
      updateMapVisuals();
    });
  });
  document.getElementById('seatDotSizeSelect').addEventListener('change', (e) => {
    state.seatDotSize = e.target.value;
    updateMapVisuals();
  });
  document.getElementById('showLabelsToggle').addEventListener('change', (e) => {
    state.showLabels = e.target.checked;
    updateMapVisuals();
  });

  // Milli Bakiye denetçisi sekmeleri & filtresi
  document.querySelectorAll('.mb-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mbTab = btn.getAttribute('data-mb-tab');
      renderMilliBakiyeInspector();
    });
  });
  document.getElementById('mbPartyFilterSelect').addEventListener('change', (e) => {
    state.mbPartyFilter = e.target.value;
    renderMilliBakiyeInspector();
  });

  // 81 il tablosu arama & filtre
  document.getElementById('tableSearchInput').addEventListener('input', (e) => {
    state.tableSearch = e.target.value;
    renderTableBody();
  });
  document.getElementById('tableFilterSelect').addEventListener('change', (e) => {
    state.tableFilter = e.target.value;
    renderTableBody();
  });
}

function safeBoot() {
  try {
    buildPartyControlsOnce();
    bindAllEvents();
    initMapCanvas();
    recomputeAndRender();
  } catch (err) {
    console.error('Simülasyon başlatma hatası:', err);
    showToast('Başlatma sırasında bir hata oluştu: ' + (err?.message || err));
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', safeBoot);
} else {
  safeBoot();
}
