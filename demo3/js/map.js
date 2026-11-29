'use strict';

/*************************************************************************
 * 7. TÜRKİYE HARİTASI MOTORU (81 İL & 973 İLÇE ÇİFT KATMANLI SVG + ZOOM)
 *************************************************************************/
const mapRuntime = {
  viewBox: typeof TURKEY_SVG_VIEWBOX === 'string' ? TURKEY_SVG_VIEWBOX : '-15 -15 1470 660',
  svg: null,
  zoomBehavior: null,
  rootG: null,
  provincesG: null,
  nationalDistrictsG: null,
  nationalBordersG: null,
  dotsG: null,
  labelsG: null,
  centroids: {}, // provId -> [x, y]
  nationalDistrictsBuilt: false,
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

/*************************************************************************
 * 7B. TEK PARTİ OY DAĞILIMI (CHOROPLETH) RENK SKALASI VE İSTATİSTİKLERİ
 *************************************************************************/
function buildPartyColorScale(partyColor, minVal, maxVal) {
  const baseHex = partyColor || '#334155';
  const parsed = d3.color(baseHex);
  const darkHex = parsed ? parsed.darker(0.65).formatHex() : baseHex;
  const lightHex = d3.interpolateRgb('#f8fafc', baseHex)(0.18);
  const interp = d3.interpolateRgbBasis(['#f8fafc', lightHex, baseHex, darkHex]);
  const gradientCss = `linear-gradient(90deg, #f8fafc 0%, ${lightHex} 22%, ${baseHex} 68%, ${darkHex} 100%)`;

  const span = maxVal - minVal;
  const colorFor = (val) => {
    const v = Math.max(0, Number(val) || 0);
    if (maxVal <= 0.001) return '#f1f5f9';
    if (span < 0.05) {
      // Tüm bölgelerde oy eşitse (ör. yer tutucu ilçeler ve 0 belirsizlik) dengeli parti tonu ver
      const uniformT = Math.min(0.82, Math.max(0.24, v / 55));
      return interp(uniformT);
    }
    const t = Math.max(0, Math.min(1, (v - minVal) / span));
    return interp(0.06 + t * 0.94);
  };

  return { colorFor, gradientCss, minVal, maxVal, isUniform: span < 0.05 };
}

function computeMainMapPartyStats(sim, partyId, isDistrictLevel) {
  let minVal = Infinity;
  let maxVal = -Infinity;
  let minLabel = '—';
  let maxLabel = '—';
  let firstCount = 0;
  let totalCount = 0;

  if (isDistrictLevel) {
    const demos = sim.districtDemos || {};
    for (const pk of Object.keys(demos)) {
      const dSim = demos[pk];
      const provShort = dSim.provName || '';
      for (const dist of dSim.districts || []) {
        const res = dSim.districtResults[dist.id];
        if (!res) continue;
        totalCount += 1;
        const val = res.simVotes[partyId] || 0;
        if (res.winnerId === partyId) firstCount += 1;
        if (val < minVal) {
          minVal = val;
          minLabel = `${dist.name} (${provShort})`;
        }
        if (val > maxVal) {
          maxVal = val;
          maxLabel = `${dist.name} (${provShort})`;
        }
      }
    }
  } else {
    for (const prov of PROVINCES) {
      const res = sim.provinceResults[prov.id];
      if (!res) continue;
      totalCount += 1;
      const val = res.simVotes[partyId] || 0;
      if (res.winnerId === partyId) firstCount += 1;
      if (val < minVal) {
        minVal = val;
        minLabel = prov.name;
      }
      if (val > maxVal) {
        maxVal = val;
        maxLabel = prov.name;
      }
    }
  }

  if (!Number.isFinite(minVal)) minVal = 0;
  if (!Number.isFinite(maxVal)) maxVal = 0;

  return {
    partyId,
    party: PARTY_MAP[partyId] || PARTIES[0],
    minVal,
    maxVal,
    minLabel,
    maxLabel,
    firstCount,
    totalCount,
    nationalPct: sim.weightedNational?.[partyId] || 0,
    totalSeats: sim.seatsTotal?.[partyId] || 0,
  };
}

function computeDistrictMapPartyStats(distSim, partyId) {
  let minVal = Infinity;
  let maxVal = -Infinity;
  let minLabel = '—';
  let maxLabel = '—';
  let firstCount = 0;
  const totalCount = distSim.districts ? distSim.districts.length : 0;

  for (const dist of distSim.districts || []) {
    const res = distSim.districtResults[dist.id];
    if (!res) continue;
    const val = res.simVotes[partyId] || 0;
    if (res.winnerId === partyId) firstCount += 1;
    if (val < minVal) {
      minVal = val;
      minLabel = dist.name;
    }
    if (val > maxVal) {
      maxVal = val;
      maxLabel = dist.name;
    }
  }

  if (!Number.isFinite(minVal)) minVal = 0;
  if (!Number.isFinite(maxVal)) maxVal = 0;

  return {
    partyId,
    party: PARTY_MAP[partyId] || PARTIES[0],
    minVal,
    maxVal,
    minLabel,
    maxLabel,
    firstCount,
    totalCount,
    provPct: distSim.weightedProvinceCheck?.[partyId] ?? distSim.provTargetVotes?.[partyId] ?? 0,
  };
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
  mapRuntime.provincesG = rootG
    .append('g')
    .attr('class', 'provinces-layer')
    .attr('stroke-linecap', 'round')
    .attr('stroke-linejoin', 'round');
  mapRuntime.nationalDistrictsG = rootG
    .append('g')
    .attr('class', 'national-districts-layer')
    .attr('stroke-linecap', 'round')
    .attr('stroke-linejoin', 'round')
    .style('display', 'none');
  mapRuntime.nationalBordersG = rootG
    .append('g')
    .attr('class', 'national-borders-layer pointer-events-none')
    .attr('stroke-linecap', 'round')
    .attr('stroke-linejoin', 'round')
    .style('display', 'none');
  mapRuntime.dotsG = rootG.append('g').attr('class', 'dots-layer pointer-events-none');
  mapRuntime.labelsG = rootG.append('g').attr('class', 'labels-layer pointer-events-none');

  // Yakınlaştırma & Kaydırma (Özellikle 973 İlçe Türkiye görünümü için)
  const zoomBehavior = d3
    .zoom()
    .scaleExtent([1, 12])
    .translateExtent([
      [-60, -60],
      [1500, 700],
    ])
    .on('zoom', (event) => {
      mapRuntime.rootG.attr('transform', event.transform);
    });

  svg.call(zoomBehavior).on('dblclick.zoom', null);
  mapRuntime.zoomBehavior = zoomBehavior;
  mapRuntime.nationalDistrictsBuilt = false;
  mapRuntime.initialized = true;

  renderLocalSvgMap();
}

function zoomMainMap(factor) {
  if (!mapRuntime.svg || !mapRuntime.zoomBehavior) return;
  mapRuntime.svg.transition().duration(220).call(mapRuntime.zoomBehavior.scaleBy, factor);
}

function resetMainMapZoom() {
  if (!mapRuntime.svg || !mapRuntime.zoomBehavior) return;
  mapRuntime.svg.transition().duration(240).call(mapRuntime.zoomBehavior.transform, d3.zoomIdentity);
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

  if (state.sim) updateMapVisuals();
}

function buildNationalDistrictsLayerIfNeeded() {
  if (mapRuntime.nationalDistrictsBuilt || !mapRuntime.initialized) return;
  const allDistData =
    typeof PROVINCE_DISTRICTS_DATA !== 'undefined' ? PROVINCE_DISTRICTS_DATA : window.PROVINCE_DISTRICTS_DATA;
  if (!allDistData) return;

  const flatDistricts = [];
  for (const provKey of Object.keys(allDistData)) {
    const cfg = allDistData[provKey];
    for (const d of cfg.districts || []) {
      flatDistricts.push({
        id: d.id,
        provId: cfg.provId,
        name: d.name,
        d: d.d,
      });
    }
  }

  mapRuntime.nationalDistrictsG
    .selectAll('path.national-district-path')
    .data(flatDistricts, (d) => d.id)
    .join('path')
    .attr('class', 'national-district-path')
    .attr('data-prov-id', (d) => d.provId)
    .attr('data-dist-id', (d) => d.id)
    .attr('d', (d) => d.d)
    .attr('stroke', '#ffffff')
    .attr('stroke-width', 0.45)
    .on('mouseenter', (event, d) => showDistrictTooltip(event, d.provId, d.id, true))
    .on('mousemove', (event) => moveMapTooltip(event))
    .on('mouseleave', () => hideMapTooltip())
    .on('click', (_, d) => selectProvinceAndDistrict(d.provId, d.id));

  // Üstüne 81 ilin dış sınır çizgilerini ekle
  const svgData = typeof TURKEY_SVG_PROVINCES !== 'undefined' ? TURKEY_SVG_PROVINCES : {};
  const borderItems = PROVINCES.filter((p) => svgData[p.id] && svgData[p.id].d).map((p) => ({
    id: p.id,
    d: svgData[p.id].d,
  }));

  mapRuntime.nationalBordersG
    .selectAll('path.national-province-border')
    .data(borderItems, (d) => d.id)
    .join('path')
    .attr('class', 'national-province-border')
    .attr('data-border-prov-id', (d) => d.id)
    .attr('d', (d) => d.d)
    .attr('fill', 'none')
    .attr('stroke', '#ffffff')
    .attr('stroke-width', 1.35);

  mapRuntime.nationalDistrictsBuilt = true;
}

function updateMapVisuals() {
  if (!mapRuntime.initialized || !state.sim) return;
  const sim = state.sim;
  const isDistrictLevel = state.mapLevel === 'district';
  const badge = document.getElementById('mapStatusBadge');
  const isPartyMode = state.mapMode === 'party';
  const activePartyId = PARTY_MAP[state.mapPartyId] ? state.mapPartyId : PARTIES[0].id;
  const partyStats = isPartyMode ? computeMainMapPartyStats(sim, activePartyId, isDistrictLevel) : null;
  const partyScale = isPartyMode
    ? buildPartyColorScale(partyStats.party.color, partyStats.minVal, partyStats.maxVal)
    : null;

  if (isDistrictLevel) {
    buildNationalDistrictsLayerIfNeeded();
    mapRuntime.provincesG.style('display', 'none');
    mapRuntime.dotsG.style('display', 'none');
    mapRuntime.nationalDistrictsG.style('display', null);
    mapRuntime.nationalBordersG.style('display', null);

    // 973 ilçe renklerini güncelle
    mapRuntime.nationalDistrictsG
      .selectAll('path.national-district-path')
      .attr('fill', function () {
        const pid = Number(this.getAttribute('data-prov-id'));
        const did = this.getAttribute('data-dist-id');
        const distSim = sim.districtDemos?.[pid];
        const res = distSim?.districtResults?.[did];
        if (!res) return '#e2e8f0';
        if (isPartyMode) {
          return partyScale.colorFor(res.simVotes[activePartyId] || 0);
        }
        if (state.mapMode === 'flipped' && !res.flipped) {
          return '#e2e8f0';
        }
        const winP = PARTY_MAP[res.winnerId];
        return winP ? winP.color : '#94a3b8';
      })
      .attr('fill-opacity', function () {
        const pid = Number(this.getAttribute('data-prov-id'));
        const did = this.getAttribute('data-dist-id');
        const distSim = sim.districtDemos?.[pid];
        const res = distSim?.districtResults?.[did];
        if (!res) return 0.5;
        if (isPartyMode) {
          return 0.96;
        }
        if (state.mapMode === 'flipped') {
          return res.flipped ? 0.94 : 0.42;
        }
        const topPct = res.ranked[0]?.val || 30;
        return Math.min(0.95, Math.max(0.56, 0.44 + topPct / 100));
      })
      .attr('stroke', function () {
        const did = this.getAttribute('data-dist-id');
        return did === state.selectedDistrictId ? '#0f172a' : 'rgba(255,255,255,0.85)';
      })
      .attr('stroke-width', function () {
        const did = this.getAttribute('data-dist-id');
        return did === state.selectedDistrictId ? 1.6 : 0.45;
      });

    // Seçili ilin dış sınırını öne çıkar
    mapRuntime.nationalBordersG
      .selectAll('path.national-province-border')
      .attr('stroke', function () {
        const pid = Number(this.getAttribute('data-border-prov-id'));
        return pid === state.selectedProvinceId ? '#0f172a' : '#ffffff';
      })
      .attr('stroke-width', function () {
        const pid = Number(this.getAttribute('data-border-prov-id'));
        return pid === state.selectedProvinceId ? 2.4 : 1.3;
      });

    mapRuntime.nationalBordersG
      .selectAll('path.national-province-border')
      .filter(function () {
        return Number(this.getAttribute('data-border-prov-id')) === state.selectedProvinceId;
      })
      .raise();

    if (badge) {
      if (isPartyMode) {
        badge.textContent = `973 İlçe · ${partyStats.party.short} Oy Dağılımı (%${partyStats.minVal.toFixed(1)} – %${partyStats.maxVal.toFixed(1)}) · Yakınlaştırma: Fare Tekerleği`;
      } else {
        const ds = sim.districtSummary;
        badge.textContent = `973 İlçe Türkiye Haritası · ${ds ? ds.realDataProvinces : 1}/81 İl Gerçek 2023 · Yakınlaştırma: Fare Tekerleği`;
      }
    }
  } else {
    mapRuntime.nationalDistrictsG.style('display', 'none');
    mapRuntime.nationalBordersG.style('display', 'none');
    mapRuntime.provincesG.style('display', null);
    mapRuntime.dotsG.style('display', null);

    // 1) 81 İl dolgularını güncelle
    mapRuntime.provincesG
      .selectAll('path.province-path')
      .attr('fill', function () {
        const pid = Number(this.getAttribute('data-prov-id'));
        const res = sim.provinceResults[pid];
        if (!res) return '#e2e8f0';
        if (isPartyMode) {
          return partyScale.colorFor(res.simVotes[activePartyId] || 0);
        }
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
        if (isPartyMode) {
          return 0.96;
        }
        if (state.mapMode === 'flipped') {
          return res.flipped ? 0.92 : 0.45;
        }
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

        const seatsList = [];
        const sortedParties = isPartyMode
          ? PARTIES.filter((p) => p.id === activePartyId)
          : PARTIES.slice().sort((a, b) => (res.seats[b.id] || 0) - (res.seats[a.id] || 0));
        for (const p of sortedParties) {
          const s1 = res.stage1Seats ? (res.stage1Seats[p.id] || 0) : (res.seats[p.id] || 0);
          const s3 = res.stage3Seats ? (res.stage3Seats[p.id] || 0) : 0;
          for (let k = 0; k < s1; k++) seatsList.push({ color: p.color, isMB: false });
          for (let k = 0; k < s3; k++) seatsList.push({ color: p.color, isMB: true });
        }

        const n = seatsList.length;
        const localStep = n > 25 ? step * 0.72 : n > 12 ? step * 0.85 : step;
        const localR = n > 25 ? r * 0.78 : n > 12 ? r * 0.88 : r;

        for (let idx = 0; idx < n; idx++) {
          const angle = idx * 2.399963;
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
        .attr('stroke-width', (d) => (d.isMB ? 1.65 : isPartyMode ? 1.3 : 0.95));
    }

    if (badge) {
      badge.textContent = isPartyMode
        ? `81 İl · ${partyStats.party.short} Oy Dağılımı (%${partyStats.minVal.toFixed(1)} – %${partyStats.maxVal.toFixed(1)})`
        : '81 İl Haritası · Yerel SVG (TR-adm1)';
    }
  }

  // 3) İl Etiketleri (Her iki modda da opsiyonel)
  mapRuntime.labelsG.selectAll('*').remove();
  if (state.showLabels) {
    const labelData = PROVINCES.filter((p) => mapRuntime.centroids[p.id]).map((p) => ({
      id: p.id,
      text: `${p.plate} ${p.name}`,
      x: mapRuntime.centroids[p.id][0],
      y: mapRuntime.centroids[p.id][1] + (isDistrictLevel || state.seatDotSize === 'off' ? 4 : -14),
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
 * 8. HARİTA TOOLTIP GÖSTERİMİ (İL VE İLÇE)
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

  const distSim = state.sim.districtDemos?.[provId];
  const distHint = distSim
    ? `Tıklayarak <span class="text-amber-300 font-bold">${distSim.districts.length} ilçeli haritayı</span> ve hesaplama kanıtını açın`
    : 'Tıklayarak hesaplama kanıtını açın';

  let partyFocusHtml = '';
  if (state.mapMode === 'party' && PARTY_MAP[state.mapPartyId]) {
    const fp = PARTY_MAP[state.mapPartyId];
    const rankIdx = res.ranked.findIndex((r) => r.id === fp.id);
    const rItem = rankIdx >= 0 ? res.ranked[rankIdx] : { val: 0, base: 0, diff: 0 };
    const fSign = rItem.diff > 0.005 ? '+' : '';
    const fDiffClr =
      rItem.diff > 0.005 ? 'text-emerald-300' : rItem.diff < -0.005 ? 'text-rose-300' : 'text-slate-300';
    const fSeats = res.seats[fp.id] || 0;
    const fMb = res.stage3Seats ? (res.stage3Seats[fp.id] || 0) : 0;
    const seatTxt = fMb > 0 ? `${fSeats} MV (+${fMb}MB)` : `${fSeats} MV`;
    partyFocusHtml = `
      <div class="mt-2 p-2 rounded-lg bg-slate-800/90 border border-slate-600/80 space-y-1 tabular-nums">
        <div class="flex items-center justify-between gap-2">
          <span class="inline-flex items-center gap-1.5 font-extrabold text-white">
            <span class="w-2.5 h-2.5 rounded-full" style="background:${fp.color}"></span>
            <span>${fp.short}</span>
          </span>
          <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-700 text-slate-200">${rankIdx + 1}. Parti · ${seatTxt}</span>
        </div>
        <div class="flex items-baseline justify-between gap-2">
          <span class="text-base font-black text-white">%${rItem.val.toFixed(2)}</span>
          <span class="text-[11px] font-semibold ${fDiffClr}">2023: %${rItem.base.toFixed(2)} (${fSign}${rItem.diff.toFixed(2)})</span>
        </div>
      </div>
    `;
  }

  tooltipEl.innerHTML = `
    <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-700/80">
      <div class="font-extrabold text-sm text-white">${prov.plate} ${prov.name}</div>
      <span class="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">${prov.mv} MV</span>
    </div>
    ${changeLine}
    ${partyFocusHtml}
    <div class="mt-2 space-y-0.5">${top4Html}</div>
    ${allianceTipHtml}
    ${
      seatChipsHtml
        ? `<div class="mt-2 pt-1.5 border-t border-slate-800 flex flex-wrap gap-1">${seatChipsHtml}</div>`
        : ''
    }
    <div class="mt-1.5 pt-1.5 border-t border-slate-800 text-[10px] text-slate-400">
      ${distHint}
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
 * 8B. SEÇİLİ İL İLÇE HARİTASI MOTORU (81 İLİN TAMAMI · DİNAMİK ÖLÇEKLİ SVG)
 *************************************************************************/
const districtMapRuntime = {
  provId: null,
  svg: null,
  zoomBehavior: null,
  rootG: null,
  districtsG: null,
  labelsG: null,
  vbWidth: 180,
};

function resetProvinceDistrictZoom() {
  if (!districtMapRuntime.svg || !districtMapRuntime.zoomBehavior) return;
  districtMapRuntime.svg.transition().duration(200).call(districtMapRuntime.zoomBehavior.transform, d3.zoomIdentity);
}

function renderDistrictMap(distSim) {
  if (!distSim) return;
  const svgEl = document.getElementById('provinceDistrictSvg');
  if (!svgEl) return;

  const svg = d3.select('#provinceDistrictSvg');
  const vbStr = distSim.viewBox || '724 109.5 184.4 123.2';
  const vbParts = vbStr.split(/\s+/).map(Number);
  const vbW = vbParts[2] || 180;
  const vbH = vbParts[3] || 120;
  const vbScale = Math.max(vbW, vbH);
  districtMapRuntime.vbWidth = vbW;

  if (districtMapRuntime.provId !== distSim.provId || svg.select('g.district-map-root').empty()) {
    svg.attr('viewBox', vbStr).attr('preserveAspectRatio', 'xMidYMid meet');
    svg.selectAll('*').remove();

    const defs = svg.append('defs');
    defs
      .append('filter')
      .attr('id', 'districtSelectedGlow')
      .append('feDropShadow')
      .attr('dx', 0)
      .attr('dy', vbScale * 0.004)
      .attr('stdDeviation', vbScale * 0.008)
      .attr('flood-color', '#0f172a')
      .attr('flood-opacity', 0.38);

    const rootG = svg.append('g').attr('class', 'district-map-root');
    districtMapRuntime.svg = svg;
    districtMapRuntime.rootG = rootG;
    districtMapRuntime.districtsG = rootG
      .append('g')
      .attr('class', 'districts-layer')
      .attr('stroke-linecap', 'round')
      .attr('stroke-linejoin', 'round');
    districtMapRuntime.labelsG = rootG.append('g').attr('class', 'district-labels-layer pointer-events-none');
    districtMapRuntime.provId = distSim.provId;

    const zoomBehavior = d3
      .zoom()
      .scaleExtent([1, 8])
      .on('zoom', (event) => {
        rootG.attr('transform', event.transform);
      });
    svg.call(zoomBehavior).on('dblclick.zoom', null);
    svg.call(zoomBehavior.transform, d3.zoomIdentity);
    districtMapRuntime.zoomBehavior = zoomBehavior;

    districtMapRuntime.districtsG
      .selectAll('path.district-path')
      .data(distSim.districts, (d) => d.id)
      .join('path')
      .attr('class', 'district-path')
      .attr('data-dist-id', (d) => d.id)
      .attr('d', (d) => d.d)
      .on('mouseenter', (event, d) => showDistrictTooltip(event, distSim.provId, d.id, false))
      .on('mousemove', (event) => moveMapTooltip(event))
      .on('mouseleave', () => hideMapTooltip())
      .on('click', (_, d) => selectDistrict(d.id));
  }

  const baseStroke = Math.max(0.35, Math.min(1.4, vbScale * 0.0045));
  const selStroke = Math.max(0.85, Math.min(2.6, vbScale * 0.0095));

  const isDistPartyMode = state.districtMapMode === 'party';
  const distPartyId = PARTY_MAP[state.districtMapPartyId] ? state.districtMapPartyId : PARTIES[0].id;
  const distPartyStats = isDistPartyMode ? computeDistrictMapPartyStats(distSim, distPartyId) : null;
  const distPartyScale = isDistPartyMode
    ? buildPartyColorScale(distPartyStats.party.color, distPartyStats.minVal, distPartyStats.maxVal)
    : null;

  // İlçe dolgularını güncelle
  districtMapRuntime.districtsG
    .selectAll('path.district-path')
    .attr('fill', function () {
      const did = this.getAttribute('data-dist-id');
      const res = distSim.districtResults[did];
      if (!res) return '#e2e8f0';
      if (isDistPartyMode) {
        return distPartyScale.colorFor(res.simVotes[distPartyId] || 0);
      }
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
      if (isDistPartyMode) {
        return 0.96;
      }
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
      return did === state.selectedDistrictId ? selStroke : baseStroke;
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

  // İlçe Adları (ilçe yoğunluğuna ve viewBox genişliğine göre akıllı font ölçekleme)
  districtMapRuntime.labelsG.selectAll('*').remove();
  if (state.showDistrictLabels) {
    const count = distSim.districts.length || 1;
    const densityFactor = count >= 28 ? 0.017 : count >= 18 ? 0.022 : 0.028;
    const fontSize = Math.max(1.8, Math.min(6.2, vbScale * densityFactor));
    const haloWidth = Math.max(0.55, fontSize * 0.32);

    districtMapRuntime.labelsG
      .selectAll('text')
      .data(distSim.districts, (d) => d.id)
      .join('text')
      .attr('x', (d) => d.center[0])
      .attr('y', (d) => d.center[1] + fontSize * 0.32)
      .attr('text-anchor', 'middle')
      .attr('font-size', `${fontSize.toFixed(2)}px`)
      .attr('font-weight', '800')
      .attr('fill', '#0f172a')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', haloWidth.toFixed(2))
      .attr('paint-order', 'stroke')
      .text((d) => d.name);
  }
}

function showDistrictTooltip(event, provId, distId, isNational = false) {
  const tooltipEl = document.getElementById('mapTooltip');
  if (!tooltipEl || !state.sim || !state.sim.districtDemos) return;
  const distSim = state.sim.districtDemos[provId];
  if (!distSim) return;
  const res = distSim.districtResults[distId];
  if (!res) return;

  const dist = res.district;
  const winP = PARTY_MAP[res.winnerId];
  const baseWinP = PARTY_MAP[res.baseWinnerId];
  const provObj = PROVINCE_MAP[provId];
  const sourceBadge = distSim.isPlaceholder
    ? '<span class="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-slate-700 text-slate-300">Yer Tutucu</span>'
    : '<span class="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/25 text-emerald-200 border border-emerald-400/30">2023 Gerçek</span>';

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

  const activeMode = isNational ? state.mapMode : state.districtMapMode;
  const activePid = isNational ? state.mapPartyId : state.districtMapPartyId;
  let partyFocusHtml = '';
  if (activeMode === 'party' && PARTY_MAP[activePid]) {
    const fp = PARTY_MAP[activePid];
    const rankIdx = res.ranked.findIndex((r) => r.id === fp.id);
    const rItem = rankIdx >= 0 ? res.ranked[rankIdx] : { val: 0, base: 0, diff: 0 };
    const fSign = rItem.diff > 0.005 ? '+' : '';
    const fDiffClr =
      rItem.diff > 0.005 ? 'text-emerald-300' : rItem.diff < -0.005 ? 'text-rose-300' : 'text-slate-300';
    partyFocusHtml = `
      <div class="mt-2 p-2 rounded-lg bg-slate-800/90 border border-slate-600/80 space-y-1 tabular-nums">
        <div class="flex items-center justify-between gap-2">
          <span class="inline-flex items-center gap-1.5 font-extrabold text-white">
            <span class="w-2.5 h-2.5 rounded-full" style="background:${fp.color}"></span>
            <span>${fp.short}</span>
          </span>
          <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-700 text-slate-200">${rankIdx + 1}. Parti</span>
        </div>
        <div class="flex items-baseline justify-between gap-2">
          <span class="text-base font-black text-white">%${rItem.val.toFixed(2)}</span>
          <span class="text-[11px] font-semibold ${fDiffClr}">Baz: %${rItem.base.toFixed(2)} (${fSign}${rItem.diff.toFixed(2)})</span>
        </div>
      </div>
    `;
  }

  tooltipEl.innerHTML = `
    <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-700/80">
      <div class="min-w-0">
        <div class="font-extrabold text-sm text-white truncate">${escapeHtml(dist.name)}</div>
        <div class="text-[10px] text-slate-400">${provObj ? `${provObj.plate} ${provObj.name}` : ''} · ~${dist.votes.toLocaleString('tr-TR')} oy</div>
      </div>
      ${sourceBadge}
    </div>
    ${changeLine}
    ${partyFocusHtml}
    <div class="mt-2 space-y-0.5">${top4Html}</div>
    <div class="mt-1.5 pt-1.5 border-t border-slate-800 text-[10px] text-slate-400">
      ${isNational ? 'Tıklayarak bu ilin ilçe haritasını ve detaylarını açın' : 'Tıklayarak ilçe detay tablosunu seçin'}
    </div>
  `;

  tooltipEl.classList.remove('hidden');
  moveMapTooltip(event);
}
