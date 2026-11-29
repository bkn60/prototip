'use strict';

/*************************************************************************
 * 7. TÜRKİYE HARİTASI MOTORU (YEREL 81 İL SVG HARİTASI - TR-adm1)
 *************************************************************************/
const mapRuntime = {
  viewBox: typeof TURKEY_SVG_VIEWBOX === 'string' ? TURKEY_SVG_VIEWBOX : '-15 -15 1470 660',
  svg: null,
  rootG: null,
  provincesG: null,
  dotsG: null,
  labelsG: null,
  centroids: {}, // provId -> [x, y]
  mode: 'local-svg',
  initialized: false,
};

// Türkçe karakter normalize yardımcısı (Tablo araması ve eşleştirmeler için)
function normalizeTrName(str) {
  return String(str || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/â/g, 'a')
    .replace(/[^a-z0-9]/g, '');
}

function initMapCanvas() {
  const svg = d3.select('#turkeyMapSvg');
  svg.attr('viewBox', mapRuntime.viewBox).attr('preserveAspectRatio', 'xMidYMid meet');
  svg.selectAll('*').remove();

  const defs = svg.append('defs');
  defs
    .append('filter')
    .attr('id', 'selectedGlow')
    .append('feDropShadow')
    .attr('dx', 0)
    .attr('dy', 1.5)
    .attr('stdDeviation', 3)
    .attr('flood-color', '#0f172a')
    .attr('flood-opacity', 0.45);

  const rootG = svg.append('g').attr('class', 'map-root');
  mapRuntime.svg = svg;
  mapRuntime.rootG = rootG;
  mapRuntime.provincesG = rootG.append('g').attr('class', 'provinces-layer').attr('stroke-linecap', 'round').attr('stroke-linejoin', 'round');
  mapRuntime.dotsG = rootG.append('g').attr('class', 'dots-layer pointer-events-none');
  mapRuntime.labelsG = rootG.append('g').attr('class', 'labels-layer pointer-events-none');
  mapRuntime.initialized = true;

  renderLocalSvgMap();
}

function renderLocalSvgMap() {
  const svgData = typeof TURKEY_SVG_PROVINCES !== 'undefined' ? TURKEY_SVG_PROVINCES : {};
  const mappedProvinces = PROVINCES.filter((p) => svgData[p.id] && svgData[p.id].d).map((p) => ({
    ...p,
    _d: svgData[p.id].d,
    _center: svgData[p.id].center,
  }));

  mapRuntime.centroids = {};
  for (const p of mappedProvinces) {
    if (Array.isArray(p._center) && p._center.length === 2) {
      mapRuntime.centroids[p.id] = p._center;
    }
  }

  mapRuntime.provincesG.selectAll('*').remove();
  mapRuntime.provincesG
    .selectAll('path.province-path')
    .data(mappedProvinces, (d) => d.id)
    .join('path')
    .attr('class', 'province-path')
    .attr('data-prov-id', (d) => d.id)
    .attr('d', (d) => d._d)
    .attr('stroke', '#ffffff')
    .attr('stroke-width', 1.35)
    .on('mouseenter', (event, d) => showMapTooltip(event, d.id))
    .on('mousemove', (event) => moveMapTooltip(event))
    .on('mouseleave', () => hideMapTooltip())
    .on('click', (_, d) => selectProvince(d.id));

  mapRuntime.mode = 'local-svg';
  const badge = document.getElementById('mapStatusBadge');
  if (badge) badge.textContent = '81 İl Haritası · Yerel SVG (TR-adm1)';
  if (state.sim) updateMapVisuals();
}

function updateMapVisuals() {
  if (!mapRuntime.initialized || !state.sim) return;
  const sim = state.sim;

  // 1) İl dolgularını güncelle
  mapRuntime.provincesG
    .selectAll('path.province-path')
    .attr('fill', function () {
      const pid = Number(this.getAttribute('data-prov-id'));
      const res = sim.provinceResults[pid];
      if (!res) return '#e2e8f0';
      if (state.mapMode === 'flipped' && !res.flipped) {
        return '#e2e8f0';
      }
      const winParty = PARTY_MAP[res.winnerId];
      return winParty ? winParty.color : '#94a3b8';
    })
    .attr('fill-opacity', function () {
      const pid = Number(this.getAttribute('data-prov-id'));
      const res = sim.provinceResults[pid];
      if (!res) return 0.5;
      if (state.mapMode === 'flipped') {
        return res.flipped ? 0.92 : 0.45;
      }
      // Kazananın oy gücüne göre hafif yoğunluk tonlaması
      const topPct = res.ranked[0]?.val || 30;
      return Math.min(0.95, Math.max(0.55, 0.45 + topPct / 100));
    })
    .attr('stroke', function () {
      const pid = Number(this.getAttribute('data-prov-id'));
      return pid === state.selectedProvinceId ? '#0f172a' : '#ffffff';
    })
    .attr('stroke-width', function () {
      const pid = Number(this.getAttribute('data-prov-id'));
      return pid === state.selectedProvinceId ? 3.2 : 1.35;
    })
    .attr('filter', function () {
      const pid = Number(this.getAttribute('data-prov-id'));
      return pid === state.selectedProvinceId ? 'url(#selectedGlow)' : null;
    });

  // Seçili ili en üste taşı
  mapRuntime.provincesG
    .selectAll('path.province-path')
    .filter(function () {
      return Number(this.getAttribute('data-prov-id')) === state.selectedProvinceId;
    })
    .raise();

  // 2) Vekil Noktaları (Seat Dots)
  mapRuntime.dotsG.selectAll('*').remove();
  if (state.seatDotSize !== 'off') {
    const r = SEAT_DOT_RADII[state.seatDotSize] || 3.55;
    const step = r * 2.15;
    const dotItems = [];

    for (const prov of PROVINCES) {
      const c = mapRuntime.centroids[prov.id];
      if (!c) continue;
      const off = DOT_CENTROID_OFFSETS[prov.id] || [0, 0];
      const cx = c[0] + off[0];
      const cy = c[1] + off[1];
      const res = sim.provinceResults[prov.id];

      // Vekilleri parti sırasına göre diz (önce Direkt, sonra Milli Bakiye)
      const seatsList = [];
      const sortedParties = PARTIES.slice().sort((a, b) => (res.seats[b.id] || 0) - (res.seats[a.id] || 0));
      for (const p of sortedParties) {
        const s1 = res.stage1Seats ? (res.stage1Seats[p.id] || 0) : (res.seats[p.id] || 0);
        const s3 = res.stage3Seats ? (res.stage3Seats[p.id] || 0) : 0;
        for (let k = 0; k < s1; k++) seatsList.push({ color: p.color, isMB: false });
        for (let k = 0; k < s3; k++) seatsList.push({ color: p.color, isMB: true });
      }

      // Büyük illerde (İstanbul 98 MV vb.) daha kompakt spiral kümeleme
      const n = seatsList.length;
      const localStep = n > 25 ? step * 0.72 : n > 12 ? step * 0.85 : step;
      const localR = n > 25 ? r * 0.78 : n > 12 ? r * 0.88 : r;

      for (let idx = 0; idx < n; idx++) {
        const angle = idx * 2.399963; // Altın açı (Phyllotaxis)
        const dist = n === 1 ? 0 : localStep * 0.52 * Math.sqrt(idx + 0.5);
        dotItems.push({
          x: cx + Math.cos(angle) * dist,
          y: cy + Math.sin(angle) * dist,
          r: localR,
          color: seatsList[idx].color,
          isMB: seatsList[idx].isMB,
        });
      }
    }

    mapRuntime.dotsG
      .selectAll('circle')
      .data(dotItems)
      .join('circle')
      .attr('cx', (d) => d.x)
      .attr('cy', (d) => d.y)
      .attr('r', (d) => d.r)
      .attr('fill', (d) => d.color)
      .attr('stroke', (d) => (d.isMB ? '#0f172a' : '#ffffff'))
      .attr('stroke-width', (d) => (d.isMB ? 1.65 : 0.95));
  }

  // 3) İl Etiketleri
  mapRuntime.labelsG.selectAll('*').remove();
  if (state.showLabels) {
    const labelData = PROVINCES.filter((p) => mapRuntime.centroids[p.id]).map((p) => ({
      id: p.id,
      text: `${p.plate} ${p.name}`,
      x: mapRuntime.centroids[p.id][0],
      y: mapRuntime.centroids[p.id][1] + (state.seatDotSize === 'off' ? 4 : -14),
    }));

    mapRuntime.labelsG
      .selectAll('text')
      .data(labelData)
      .join('text')
      .attr('x', (d) => d.x)
      .attr('y', (d) => d.y)
      .attr('text-anchor', 'middle')
      .attr('font-size', '11px')
      .attr('font-weight', '700')
      .attr('fill', '#0f172a')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 3.2)
      .attr('paint-order', 'stroke')
      .text((d) => d.text);
  }
}

/*************************************************************************
 * 8. HARİTA TOOLTIP GÖSTERİMİ
 *************************************************************************/
function showMapTooltip(event, provId) {
  const tooltipEl = document.getElementById('mapTooltip');
  if (!tooltipEl || !state.sim) return;
  const res = state.sim.provinceResults[provId];
  if (!res) return;
  const prov = res.province;

  const winParty = PARTY_MAP[res.winnerId];
  const baseWinParty = PARTY_MAP[res.baseWinnerId];
  const changeLine = res.flipped
    ? `<div class="mt-1.5 text-[10.5px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-200">
         El Değiştirdi: ${baseWinParty.short} → ${winParty.short}
       </div>`
    : '';

  const top4Html = res.ranked
    .slice(0, 4)
    .map((item) => {
      const p = PARTY_MAP[item.id];
      const sign = item.diff > 0.005 ? '+' : '';
      const diffColor =
        item.diff > 0.005 ? 'text-emerald-400' : item.diff < -0.005 ? 'text-rose-400' : 'text-slate-400';
      return `
        <div class="flex items-center justify-between gap-2 py-0.5 tabular-nums">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${p.color}"></span>
            <span class="truncate text-slate-200">${p.short}</span>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <span class="font-bold text-white">%${item.val.toFixed(2)}</span>
            <span class="w-12 text-right text-[11px] ${diffColor}">${sign}${item.diff.toFixed(2)}</span>
          </div>
        </div>
      `;
    })
    .join('');

  const allianceTipHtml =
    res.allianceBreakdown && res.allianceBreakdown.length > 0
      ? `<div class="mt-2 pt-1.5 border-t border-slate-800 flex flex-wrap gap-1">
           ${res.allianceBreakdown
             .map(
               (ab) => `
               <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-[10px] font-bold text-amber-200 tabular-nums">
                 <span class="w-2 h-2 rounded-full" style="background:${ab.color}"></span>
                 <span>${escapeHtml(ab.name)}: ${ab.totalSeats} MV (%${ab.votePct.toFixed(1)})</span>
               </span>`
             )
             .join('')}
         </div>`
      : '';

  const seatChipsHtml = PARTIES
    .filter((p) => (res.seats[p.id] || 0) > 0)
    .sort((a, b) => (res.seats[b.id] || 0) - (res.seats[a.id] || 0))
    .map((p) => {
      const totalS = res.seats[p.id];
      const mbS = res.stage3Seats ? (res.stage3Seats[p.id] || 0) : 0;
      const mbTag = mbS > 0 ? `<span class="text-indigo-300 text-[9.5px]">+${mbS}MB</span>` : '';
      return `
        <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10.5px] font-bold text-white tabular-nums">
          <span class="w-2 h-2 rounded-full" style="background:${p.color}"></span>
          <span>${p.short}: ${totalS}</span>${mbTag}
        </span>
      `;
    })
    .join('');

  tooltipEl.innerHTML = `
    <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-700/80">
      <div class="font-extrabold text-sm text-white">${prov.plate} ${prov.name}</div>
      <span class="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">${prov.mv} MV</span>
    </div>
    ${changeLine}
    <div class="mt-2 space-y-0.5">${top4Html}</div>
    ${allianceTipHtml}
    ${
      seatChipsHtml
        ? `<div class="mt-2 pt-1.5 border-t border-slate-800 flex flex-wrap gap-1">${seatChipsHtml}</div>`
        : ''
    }
    <div class="mt-1.5 pt-1.5 border-t border-slate-800 text-[10px] text-slate-400">
      ${
        typeof PROVINCE_DISTRICTS_DATA !== 'undefined' && PROVINCE_DISTRICTS_DATA[provId]
          ? 'Tıklayarak hesaplama kanıtını ve <span class="text-amber-300 font-bold">ilçe haritasını (Demo)</span> açın'
          : 'Tıklayarak hesaplama kanıtını açın'
      }
    </div>
  `;

  tooltipEl.classList.remove('hidden');
  moveMapTooltip(event);
}

function moveMapTooltip(event) {
  const tooltipEl = document.getElementById('mapTooltip');
  if (!tooltipEl || tooltipEl.classList.contains('hidden')) return;
  const pad = 14;
  const rect = tooltipEl.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  if (x + rect.width > window.innerWidth - 8) x = event.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 8) y = event.clientY - rect.height - pad;
  tooltipEl.style.left = `${Math.max(8, x)}px`;
  tooltipEl.style.top = `${Math.max(8, y)}px`;
}

function hideMapTooltip() {
  const tooltipEl = document.getElementById('mapTooltip');
  if (tooltipEl) tooltipEl.classList.add('hidden');
}


/*************************************************************************
 * 8B. DEMO İLÇE HARİTASI MOTORU (TOKAT · 12 İLÇE SVG)
 *************************************************************************/
const districtMapRuntime = {
  provId: null,
  svg: null,
  districtsG: null,
  labelsG: null,
};

function renderDistrictMap(distSim) {
  if (!distSim) return;
  const svgEl = document.getElementById('tokatDistrictSvg');
  if (!svgEl) return;

  const svg = d3.select('#tokatDistrictSvg');
  if (districtMapRuntime.provId !== distSim.provId) {
    svg.attr('viewBox', distSim.viewBox || '-10 46 320 207.5').attr('preserveAspectRatio', 'xMidYMid meet');
    svg.selectAll('*').remove();

    const defs = svg.append('defs');
    defs
      .append('filter')
      .attr('id', 'districtSelectedGlow')
      .append('feDropShadow')
      .attr('dx', 0)
      .attr('dy', 1)
      .attr('stdDeviation', 1.8)
      .attr('flood-color', '#0f172a')
      .attr('flood-opacity', 0.4);

    const rootG = svg.append('g').attr('class', 'district-map-root');
    districtMapRuntime.svg = svg;
    districtMapRuntime.districtsG = rootG
      .append('g')
      .attr('class', 'districts-layer')
      .attr('stroke-linecap', 'round')
      .attr('stroke-linejoin', 'round');
    districtMapRuntime.labelsG = rootG.append('g').attr('class', 'district-labels-layer pointer-events-none');
    districtMapRuntime.provId = distSim.provId;

    districtMapRuntime.districtsG
      .selectAll('path.district-path')
      .data(distSim.districts, (d) => d.id)
      .join('path')
      .attr('class', 'district-path')
      .attr('data-dist-id', (d) => d.id)
      .attr('d', (d) => d.d)
      .on('mouseenter', (event, d) => showDistrictTooltip(event, distSim.provId, d.id))
      .on('mousemove', (event) => moveMapTooltip(event))
      .on('mouseleave', () => hideMapTooltip())
      .on('click', (_, d) => selectDistrict(d.id));
  }

  // İlçe dolgularını güncelle
  districtMapRuntime.districtsG
    .selectAll('path.district-path')
    .attr('fill', function () {
      const did = this.getAttribute('data-dist-id');
      const res = distSim.districtResults[did];
      if (!res) return '#e2e8f0';
      if (state.districtMapMode === 'flipped' && !res.flipped) {
        return '#e2e8f0';
      }
      const winP = PARTY_MAP[res.winnerId];
      return winP ? winP.color : '#94a3b8';
    })
    .attr('fill-opacity', function () {
      const did = this.getAttribute('data-dist-id');
      const res = distSim.districtResults[did];
      if (!res) return 0.5;
      if (state.districtMapMode === 'flipped') {
        return res.flipped ? 0.94 : 0.45;
      }
      const topPct = res.ranked[0]?.val || 30;
      return Math.min(0.95, Math.max(0.58, 0.45 + topPct / 100));
    })
    .attr('stroke', function () {
      const did = this.getAttribute('data-dist-id');
      return did === state.selectedDistrictId ? '#0f172a' : '#ffffff';
    })
    .attr('stroke-width', function () {
      const did = this.getAttribute('data-dist-id');
      return did === state.selectedDistrictId ? 2.1 : 1.0;
    })
    .attr('filter', function () {
      const did = this.getAttribute('data-dist-id');
      return did === state.selectedDistrictId ? 'url(#districtSelectedGlow)' : null;
    });

  // Seçili ilçeyi en üste al
  districtMapRuntime.districtsG
    .selectAll('path.district-path')
    .filter(function () {
      return this.getAttribute('data-dist-id') === state.selectedDistrictId;
    })
    .raise();

  // İlçe Adları
  districtMapRuntime.labelsG.selectAll('*').remove();
  if (state.showDistrictLabels) {
    districtMapRuntime.labelsG
      .selectAll('text')
      .data(distSim.districts, (d) => d.id)
      .join('text')
      .attr('x', (d) => d.center[0])
      .attr('y', (d) => d.center[1] + 2)
      .attr('text-anchor', 'middle')
      .attr('font-size', '7.2px')
      .attr('font-weight', '800')
      .attr('fill', '#0f172a')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 2.2)
      .attr('paint-order', 'stroke')
      .text((d) => d.name);
  }
}

function showDistrictTooltip(event, provId, distId) {
  const tooltipEl = document.getElementById('mapTooltip');
  if (!tooltipEl || !state.sim || !state.sim.districtDemos) return;
  const distSim = state.sim.districtDemos[provId];
  if (!distSim) return;
  const res = distSim.districtResults[distId];
  if (!res) return;

  const dist = res.district;
  const winP = PARTY_MAP[res.winnerId];
  const baseWinP = PARTY_MAP[res.baseWinnerId];
  const changeLine = res.flipped
    ? `<div class="mt-1.5 text-[10.5px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-200">
         El Değiştirdi: ${baseWinP.short} → ${winP.short}
       </div>`
    : '';

  const top4Html = res.ranked
    .slice(0, 4)
    .map((item) => {
      const p = PARTY_MAP[item.id];
      const sign = item.diff > 0.005 ? '+' : '';
      const diffColor =
        item.diff > 0.005 ? 'text-emerald-400' : item.diff < -0.005 ? 'text-rose-400' : 'text-slate-400';
      return `
        <div class="flex items-center justify-between gap-2 py-0.5 tabular-nums">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${p.color}"></span>
            <span class="truncate text-slate-200">${p.short}</span>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <span class="font-bold text-white">%${item.val.toFixed(2)}</span>
            <span class="w-12 text-right text-[11px] ${diffColor}">${sign}${item.diff.toFixed(2)}</span>
          </div>
        </div>
      `;
    })
    .join('');

  tooltipEl.innerHTML = `
    <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-700/80">
      <div class="font-extrabold text-sm text-white">${dist.name} <span class="text-[10px] font-bold text-amber-300">(Tokat · Demo)</span></div>
      <span class="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">${dist.votes.toLocaleString('tr-TR')} oy</span>
    </div>
    ${changeLine}
    <div class="mt-2 space-y-0.5">${top4Html}</div>
    <div class="mt-1.5 pt-1.5 border-t border-slate-800 text-[10px] text-slate-400">
      Tıklayarak ilçe detay tablosunu açın
    </div>
  `;

  tooltipEl.classList.remove('hidden');
  moveMapTooltip(event);
}
