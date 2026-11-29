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

/*************************************************************************
 * 7C. İTTİFAK BAZLI HARİTA (BLOK KAZANANI & TEK İTTİFAK CHOROPLETH)
 *************************************************************************/
function getActiveAllianceBlocks() {
  const blocks = [];
  const covered = new Set();
  const activeAlliances = [];

  for (const all of state.alliances || []) {
    const members = (all.members || []).filter((pid) => pid !== 'diger' && PARTY_MAP[pid] && !covered.has(pid));
    if (members.length === 0) continue;
    for (const pid of members) covered.add(pid);
    const blk = {
      id: all.id,
      name: all.name,
      short: all.name,
      color: all.color,
      members,
      isAlliance: true,
    };
    blocks.push(blk);
    activeAlliances.push(blk);
  }

  for (const p of PARTIES) {
    if (covered.has(p.id)) continue;
    blocks.push({
      id: `solo_${p.id}`,
      partyId: p.id,
      name: p.name,
      short: p.short,
      color: p.color,
      members: [p.id],
      isAlliance: false,
    });
  }

  return {
    blocks,
    blockById: Object.fromEntries(blocks.map((b) => [b.id, b])),
    activeAlliances,
    hasActiveAlliances: activeAlliances.length > 0,
  };
}

function evaluateRegionAllianceBlocks(simVotes, baseVotes, seatsObj, blocks) {
  const ranked = blocks
    .map((b) => {
      let val = 0;
      let base = 0;
      let seats = 0;
      for (const m of b.members) {
        val += simVotes?.[m] || 0;
        base += baseVotes?.[m] || 0;
        if (seatsObj) seats += seatsObj[m] || 0;
      }
      return {
        block: b,
        id: b.id,
        val,
        base,
        diff: val - base,
        seats,
      };
    })
    .sort((a, b) => b.val - a.val);

  const baseRanked = ranked.slice().sort((a, b) => b.base - a.base);
  const winner = ranked[0] || null;
  const baseWinner = baseRanked[0] || null;

  return {
    ranked,
    winner,
    baseWinner,
    flipped: Boolean(winner && baseWinner && winner.id !== baseWinner.id),
  };
}

function computeMainMapAllianceStats(sim, isDistrictLevel, focusId = 'all') {
  const ctx = getActiveAllianceBlocks();
  const focusBlock = focusId && focusId !== 'all' ? ctx.blockById[focusId] || null : null;
  const effFocusId = focusBlock ? focusBlock.id : 'all';

  const winnersCount = Object.fromEntries(ctx.blocks.map((b) => [b.id, 0]));
  let minVal = Infinity;
  let maxVal = -Infinity;
  let minLabel = '—';
  let maxLabel = '—';
  let firstCount = 0;
  let flippedCount = 0;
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
        const ev = evaluateRegionAllianceBlocks(res.simVotes, dist.base, null, ctx.blocks);
        if (ev.winner) winnersCount[ev.winner.id] = (winnersCount[ev.winner.id] || 0) + 1;
        if (ev.flipped) flippedCount += 1;
        if (focusBlock) {
          const val = focusBlock.members.reduce((acc, m) => acc + (res.simVotes[m] || 0), 0);
          if (ev.winner && ev.winner.id === focusBlock.id) firstCount += 1;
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
    }
  } else {
    for (const prov of PROVINCES) {
      const res = sim.provinceResults[prov.id];
      if (!res) continue;
      totalCount += 1;
      const ev = evaluateRegionAllianceBlocks(res.simVotes, prov.base, res.seats, ctx.blocks);
      if (ev.winner) winnersCount[ev.winner.id] = (winnersCount[ev.winner.id] || 0) + 1;
      if (ev.flipped) flippedCount += 1;
      if (focusBlock) {
        const val = focusBlock.members.reduce((acc, m) => acc + (res.simVotes[m] || 0), 0);
        if (ev.winner && ev.winner.id === focusBlock.id) firstCount += 1;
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
  }

  if (!Number.isFinite(minVal)) minVal = 0;
  if (!Number.isFinite(maxVal)) maxVal = 0;

  const nationalPct = focusBlock
    ? focusBlock.members.reduce((acc, m) => acc + (sim.weightedNational?.[m] || 0), 0)
    : 0;
  const totalSeats = focusBlock
    ? focusBlock.members.reduce((acc, m) => acc + (sim.seatsTotal?.[m] || 0), 0)
    : 0;

  return {
    ctx,
    focusId: effFocusId,
    focusBlock,
    winnersCount,
    flippedCount,
    totalCount,
    minVal,
    maxVal,
    minLabel,
    maxLabel,
    firstCount,
    nationalPct,
    totalSeats,
  };
}

function computeDistrictMapAllianceStats(distSim, focusId = 'all') {
  const ctx = getActiveAllianceBlocks();
  const focusBlock = focusId && focusId !== 'all' ? ctx.blockById[focusId] || null : null;
  const effFocusId = focusBlock ? focusBlock.id : 'all';

  const winnersCount = Object.fromEntries(ctx.blocks.map((b) => [b.id, 0]));
  let minVal = Infinity;
  let maxVal = -Infinity;
  let minLabel = '—';
  let maxLabel = '—';
  let firstCount = 0;
  let flippedCount = 0;
  const totalCount = distSim.districts ? distSim.districts.length : 0;

  for (const dist of distSim.districts || []) {
    const res = distSim.districtResults[dist.id];
    if (!res) continue;
    const ev = evaluateRegionAllianceBlocks(res.simVotes, dist.base, null, ctx.blocks);
    if (ev.winner) winnersCount[ev.winner.id] = (winnersCount[ev.winner.id] || 0) + 1;
    if (ev.flipped) flippedCount += 1;
    if (focusBlock) {
      const val = focusBlock.members.reduce((acc, m) => acc + (res.simVotes[m] || 0), 0);
      if (ev.winner && ev.winner.id === focusBlock.id) firstCount += 1;
      if (val < minVal) {
        minVal = val;
        minLabel = dist.name;
      }
      if (val > maxVal) {
        maxVal = val;
        maxLabel = dist.name;
      }
    }
  }

  if (!Number.isFinite(minVal)) minVal = 0;
  if (!Number.isFinite(maxVal)) maxVal = 0;

  const provPct = focusBlock
    ? focusBlock.members.reduce(
        (acc, m) => acc + (distSim.weightedProvinceCheck?.[m] ?? distSim.provTargetVotes?.[m] ?? 0),
        0
      )
    : 0;

  return {
    ctx,
    focusId: effFocusId,
    focusBlock,
    winnersCount,
    flippedCount,
    totalCount,
    minVal,
    maxVal,
    minLabel,
    maxLabel,
    firstCount,
    provPct,
  };
}

/*************************************************************************
 * 7D. CUMHURBAŞKANLIĞI HARİTA İSTATİSTİKLERİ (81 İL & 973 İLÇE)
 *************************************************************************/
function computeMainMapPresStats(presSim, candId, isDistrictLevel) {
  let minVal = Infinity;
  let maxVal = -Infinity;
  let minLabel = '—';
  let maxLabel = '—';
  let firstCount = 0;
  let totalCount = 0;

  if (isDistrictLevel) {
    const demos = presSim.districtDemos || {};
    for (const pk of Object.keys(demos)) {
      const dSim = demos[pk];
      const provShort = dSim.provName || '';
      for (const dist of dSim.districts || []) {
        const res = dSim.districtResults[dist.id];
        if (!res) continue;
        totalCount += 1;
        const val = res.simVotes[candId] || 0;
        if (res.winnerId === candId) firstCount += 1;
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
      const res = presSim.provinceResults[prov.id];
      if (!res) continue;
      totalCount += 1;
      const val = res.simVotes[candId] || 0;
      if (res.winnerId === candId) firstCount += 1;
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
    candId,
    cand: presSim.candById[candId] || presSim.candidates[0],
    minVal,
    maxVal,
    minLabel,
    maxLabel,
    firstCount,
    totalCount,
    nationalPct: presSim.weightedNational?.[candId] || 0,
  };
}

function computeDistrictMapPresStats(presDistSim, candId) {
  let minVal = Infinity;
  let maxVal = -Infinity;
  let minLabel = '—';
  let maxLabel = '—';
  let firstCount = 0;
  const totalCount = presDistSim.districts ? presDistSim.districts.length : 0;

  for (const dist of presDistSim.districts || []) {
    const res = presDistSim.districtResults[dist.id];
    if (!res) continue;
    const val = res.simVotes[candId] || 0;
    if (res.winnerId === candId) firstCount += 1;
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
    candId,
    cand: getActivePresData()?.candById?.[candId] || state.presSim?.candById?.[candId] || state.presCandidates?.[0],
    minVal,
    maxVal,
    minLabel,
    maxLabel,
    firstCount,
    totalCount,
    provPct: presDistSim.weightedProvinceCheck?.[candId] ?? presDistSim.provTargetVotes?.[candId] ?? 0,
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

  if (state.electionView === 'presidential' && getActivePresData()) {
    const presSim = getActivePresData();
    const roundTag = presSim.isRunoff ? '2. Tur' : '1. Tur';
    const isSingleCand = state.presMapMode === 'candidate';
    const activeCandId = presSim.candById[state.presMapCandId] ? state.presMapCandId : presSim.candIds[0];
    if (state.presMapCandId !== activeCandId) state.presMapCandId = activeCandId;
    const presStats = isSingleCand ? computeMainMapPresStats(presSim, activeCandId, isDistrictLevel) : null;
    const presScale = isSingleCand
      ? buildPartyColorScale(presStats.cand.color, presStats.minVal, presStats.maxVal)
      : null;

    if (isDistrictLevel) {
      buildNationalDistrictsLayerIfNeeded();
      mapRuntime.provincesG.style('display', 'none');
      mapRuntime.dotsG.style('display', 'none');
      mapRuntime.nationalDistrictsG.style('display', null);
      mapRuntime.nationalBordersG.style('display', null);

      mapRuntime.nationalDistrictsG
        .selectAll('path.national-district-path')
        .attr('fill', function () {
          const pid = Number(this.getAttribute('data-prov-id'));
          const did = this.getAttribute('data-dist-id');
          const res = presSim.districtDemos?.[pid]?.districtResults?.[did];
          if (!res) return '#e2e8f0';
          if (isSingleCand) return presScale.colorFor(res.simVotes[activeCandId] || 0);
          const winC = presSim.candById[res.winnerId];
          return winC ? winC.color : '#94a3b8';
        })
        .attr('fill-opacity', function () {
          const pid = Number(this.getAttribute('data-prov-id'));
          const did = this.getAttribute('data-dist-id');
          const res = presSim.districtDemos?.[pid]?.districtResults?.[did];
          if (!res) return 0.5;
          if (isSingleCand) return 0.96;
          const topPct = res.ranked[0]?.val || 40;
          return Math.min(0.95, Math.max(0.56, 0.42 + topPct / 110));
        })
        .attr('stroke', function () {
          const did = this.getAttribute('data-dist-id');
          return did === state.selectedDistrictId ? '#0f172a' : 'rgba(255,255,255,0.85)';
        })
        .attr('stroke-width', function () {
          const did = this.getAttribute('data-dist-id');
          return did === state.selectedDistrictId ? 1.6 : 0.45;
        });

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
        badge.textContent = isSingleCand
          ? `973 İlçe · CB (${roundTag}) · ${presStats.cand.name} (%${presStats.minVal.toFixed(1)} – %${presStats.maxVal.toFixed(1)}) · Yakınlaştırma: Fare Tekerleği`
          : `973 İlçe · Cumhurbaşkanlığı ${roundTag} Kazanan Haritası · Yakınlaştırma: Fare Tekerleği`;
      }
    } else {
      mapRuntime.nationalDistrictsG.style('display', 'none');
      mapRuntime.nationalBordersG.style('display', 'none');
      mapRuntime.provincesG.style('display', null);
      mapRuntime.dotsG.selectAll('*').remove();
      mapRuntime.dotsG.style('display', 'none');

      mapRuntime.provincesG
        .selectAll('path.province-path')
        .attr('fill', function () {
          const pid = Number(this.getAttribute('data-prov-id'));
          const res = presSim.provinceResults[pid];
          if (!res) return '#e2e8f0';
          if (isSingleCand) return presScale.colorFor(res.simVotes[activeCandId] || 0);
          const winC = presSim.candById[res.winnerId];
          return winC ? winC.color : '#94a3b8';
        })
        .attr('fill-opacity', function () {
          const pid = Number(this.getAttribute('data-prov-id'));
          const res = presSim.provinceResults[pid];
          if (!res) return 0.5;
          if (isSingleCand) return 0.96;
          const topPct = res.ranked[0]?.val || 40;
          return Math.min(0.95, Math.max(0.55, 0.42 + topPct / 110));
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

      mapRuntime.provincesG
        .selectAll('path.province-path')
        .filter(function () {
          return Number(this.getAttribute('data-prov-id')) === state.selectedProvinceId;
        })
        .raise();

      if (badge) {
        badge.textContent = isSingleCand
          ? `81 İl · CB (${roundTag}) · ${presStats.cand.name} (%${presStats.minVal.toFixed(1)} – %${presStats.maxVal.toFixed(1)})`
          : `81 İl · Cumhurbaşkanlığı ${roundTag} Kazanan Haritası`;
      }
    }

    mapRuntime.labelsG.selectAll('*').remove();
    if (state.showLabels) {
      const labelData = PROVINCES.filter((p) => mapRuntime.centroids[p.id]).map((p) => ({
        id: p.id,
        text: `${p.plate} ${p.name}`,
        x: mapRuntime.centroids[p.id][0],
        y: mapRuntime.centroids[p.id][1] + 4,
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
    return;
  }
  const isPartyMode = state.mapMode === 'party';
  const isAllianceMode = state.mapMode === 'alliance';
  const activePartyId = PARTY_MAP[state.mapPartyId] ? state.mapPartyId : PARTIES[0].id;
  const partyStats = isPartyMode ? computeMainMapPartyStats(sim, activePartyId, isDistrictLevel) : null;
  const partyScale = isPartyMode
    ? buildPartyColorScale(partyStats.party.color, partyStats.minVal, partyStats.maxVal)
    : null;

  const allianceStats = isAllianceMode
    ? computeMainMapAllianceStats(sim, isDistrictLevel, state.mapAllianceFocusId)
    : null;
  if (isAllianceMode && allianceStats && state.mapAllianceFocusId !== allianceStats.focusId) {
    state.mapAllianceFocusId = allianceStats.focusId;
  }
  const allianceScale =
    isAllianceMode && allianceStats?.focusBlock
      ? buildPartyColorScale(allianceStats.focusBlock.color, allianceStats.minVal, allianceStats.maxVal)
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
        if (isAllianceMode && allianceStats) {
          if (allianceStats.focusBlock) {
            const val = allianceStats.focusBlock.members.reduce((acc, m) => acc + (res.simVotes[m] || 0), 0);
            return allianceScale.colorFor(val);
          }
          const ev = evaluateRegionAllianceBlocks(res.simVotes, res.district.base, null, allianceStats.ctx.blocks);
          return ev.winner ? ev.winner.block.color : '#94a3b8';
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
        if (isAllianceMode && allianceStats) {
          if (allianceStats.focusBlock) return 0.96;
          const ev = evaluateRegionAllianceBlocks(res.simVotes, res.district.base, null, allianceStats.ctx.blocks);
          const topPct = ev.winner?.val || 30;
          return Math.min(0.95, Math.max(0.56, 0.44 + topPct / 100));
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
      } else if (isAllianceMode && allianceStats) {
        badge.textContent = allianceStats.focusBlock
          ? `973 İlçe · ${allianceStats.focusBlock.name} Oy Dağılımı (%${allianceStats.minVal.toFixed(1)} – %${allianceStats.maxVal.toFixed(1)}) · Yakınlaştırma: Fare Tekerleği`
          : `973 İlçe · İttifak Bazlı Kazanan Haritası · Yakınlaştırma: Fare Tekerleği`;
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
        if (isAllianceMode && allianceStats) {
          if (allianceStats.focusBlock) {
            const val = allianceStats.focusBlock.members.reduce((acc, m) => acc + (res.simVotes[m] || 0), 0);
            return allianceScale.colorFor(val);
          }
          const ev = evaluateRegionAllianceBlocks(res.simVotes, res.province.base, res.seats, allianceStats.ctx.blocks);
          return ev.winner ? ev.winner.block.color : '#94a3b8';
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
        if (isAllianceMode && allianceStats) {
          if (allianceStats.focusBlock) return 0.96;
          const ev = evaluateRegionAllianceBlocks(res.simVotes, res.province.base, res.seats, allianceStats.ctx.blocks);
          const topPct = ev.winner?.val || 30;
          return Math.min(0.95, Math.max(0.55, 0.45 + topPct / 100));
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
        if (isAllianceMode && allianceStats) {
          const blocksToShow = allianceStats.focusBlock
            ? [allianceStats.focusBlock]
            : allianceStats.ctx.blocks
                .slice()
                .sort((a, b) => {
                  const sa = a.members.reduce((acc, m) => acc + (res.seats[m] || 0), 0);
                  const sb = b.members.reduce((acc, m) => acc + (res.seats[m] || 0), 0);
                  return sb - sa;
                });
          for (const blk of blocksToShow) {
            let s1 = 0;
            let s3 = 0;
            for (const m of blk.members) {
              s1 += res.stage1Seats ? (res.stage1Seats[m] || 0) : (res.seats[m] || 0);
              s3 += res.stage3Seats ? (res.stage3Seats[m] || 0) : 0;
            }
            for (let k = 0; k < s1; k++) seatsList.push({ color: blk.color, isMB: false });
            for (let k = 0; k < s3; k++) seatsList.push({ color: blk.color, isMB: true });
          }
        } else {
          const sortedParties = isPartyMode
            ? PARTIES.filter((p) => p.id === activePartyId)
            : PARTIES.slice().sort((a, b) => (res.seats[b.id] || 0) - (res.seats[a.id] || 0));
          for (const p of sortedParties) {
            const s1 = res.stage1Seats ? (res.stage1Seats[p.id] || 0) : (res.seats[p.id] || 0);
            const s3 = res.stage3Seats ? (res.stage3Seats[p.id] || 0) : 0;
            for (let k = 0; k < s1; k++) seatsList.push({ color: p.color, isMB: false });
            for (let k = 0; k < s3; k++) seatsList.push({ color: p.color, isMB: true });
          }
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
        .attr('stroke-width', (d) => (d.isMB ? 1.65 : isPartyMode || (isAllianceMode && allianceStats?.focusBlock) ? 1.3 : 0.95));
    }

    if (badge) {
      if (isPartyMode) {
        badge.textContent = `81 İl · ${partyStats.party.short} Oy Dağılımı (%${partyStats.minVal.toFixed(1)} – %${partyStats.maxVal.toFixed(1)})`;
      } else if (isAllianceMode && allianceStats) {
        badge.textContent = allianceStats.focusBlock
          ? `81 İl · ${allianceStats.focusBlock.name} Oy Dağılımı (%${allianceStats.minVal.toFixed(1)} – %${allianceStats.maxVal.toFixed(1)})`
          : '81 İl · İttifak Bazlı Kazanan Haritası';
      } else {
        badge.textContent = '81 İl Haritası · Yerel SVG (TR-adm1)';
      }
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

  if (state.electionView === 'presidential' && getActivePresData()) {
    const presSim = getActivePresData();
    const roundTag = presSim.isRunoff ? 'CB 2. Tur' : 'CB 1. Tur';
    const pRes = presSim.provinceResults[provId];
    if (!pRes) return;
    const prov = pRes.province;
    const focusCand =
      state.presMapMode === 'candidate' && presSim.candById[state.presMapCandId]
        ? presSim.candById[state.presMapCandId]
        : null;

    let focusHtml = '';
    if (focusCand) {
      const rIdx = pRes.ranked.findIndex((r) => r.id === focusCand.id);
      const rItem = rIdx >= 0 ? pRes.ranked[rIdx] : { val: 0, natVal: 0, diffNat: 0 };
      const sign = rItem.diffNat > 0.005 ? '+' : '';
      const clr = rItem.diffNat > 0.005 ? 'text-emerald-300' : rItem.diffNat < -0.005 ? 'text-rose-300' : 'text-slate-300';
      focusHtml = `
        <div class="mt-2 p-2 rounded-lg bg-slate-800/90 border border-violet-400/50 space-y-1 tabular-nums">
          <div class="flex items-center justify-between gap-2">
            <span class="inline-flex items-center gap-1.5 font-extrabold text-white min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${focusCand.color}"></span>
              <span class="truncate">${escapeHtml(focusCand.name)}</span>
            </span>
            <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-700 text-slate-200 shrink-0">${rIdx + 1}. Aday</span>
          </div>
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-base font-black text-white">%${rItem.val.toFixed(2)}</span>
            <span class="text-[11px] font-semibold ${clr}">Ülke: %${rItem.natVal.toFixed(2)} (${sign}${rItem.diffNat.toFixed(2)})</span>
          </div>
        </div>
      `;
    }

    const listHtml = pRes.ranked
      .slice(0, 5)
      .map((item) => {
        const c = presSim.candById[item.id];
        const sign = item.diffNat > 0.005 ? '+' : '';
        const clr = item.diffNat > 0.005 ? 'text-emerald-400' : item.diffNat < -0.005 ? 'text-rose-400' : 'text-slate-400';
        return `
          <div class="flex items-center justify-between gap-2 py-0.5 tabular-nums">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${c.color}"></span>
              <span class="truncate text-slate-200">${escapeHtml(c.name)}</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="font-bold text-white">%${item.val.toFixed(2)}</span>
              <span class="w-12 text-right text-[10.5px] ${clr}" title="Ülke geneline göre fark">${sign}${item.diffNat.toFixed(1)}</span>
            </div>
          </div>
        `;
      })
      .join('');

    const distCount = presSim.districtDemos?.[provId]?.districts?.length || 0;
    tooltipEl.innerHTML = `
      <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-700/80">
        <div class="font-extrabold text-sm text-white">${prov.plate} ${prov.name}</div>
        <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-500/25 text-violet-200 border border-violet-400/30">${roundTag}</span>
      </div>
      ${focusHtml}
      <div class="mt-2 space-y-0.5">${listHtml}</div>
      <div class="mt-1.5 pt-1.5 border-t border-slate-800 text-[10px] text-slate-400">
        Tıklayarak ${distCount ? `<span class="text-amber-300 font-bold">${distCount} ilçeli CB haritasını</span> ve ` : ''}parti bazlı hesaplama kanıtını açın
      </div>
    `;
    tooltipEl.classList.remove('hidden');
    moveMapTooltip(event);
    return;
  }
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
  } else if (state.mapMode === 'alliance') {
    const aCtx = getActiveAllianceBlocks();
    const ev = evaluateRegionAllianceBlocks(res.simVotes, prov.base, res.seats, aCtx.blocks);
    const focusBlk =
      state.mapAllianceFocusId && state.mapAllianceFocusId !== 'all'
        ? aCtx.blockById[state.mapAllianceFocusId] || null
        : null;

    if (focusBlk) {
      const rankIdx = ev.ranked.findIndex((r) => r.id === focusBlk.id);
      const rItem = rankIdx >= 0 ? ev.ranked[rankIdx] : { val: 0, base: 0, diff: 0, seats: 0 };
      const fSign = rItem.diff > 0.005 ? '+' : '';
      const fDiffClr =
        rItem.diff > 0.005 ? 'text-emerald-300' : rItem.diff < -0.005 ? 'text-rose-300' : 'text-slate-300';
      partyFocusHtml = `
        <div class="mt-2 p-2 rounded-lg bg-slate-800/90 border border-amber-400/50 space-y-1 tabular-nums">
          <div class="flex items-center justify-between gap-2">
            <span class="inline-flex items-center gap-1.5 font-extrabold text-white min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${focusBlk.color}"></span>
              <span class="truncate">${escapeHtml(focusBlk.name)}</span>
            </span>
            <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-700 text-slate-200 shrink-0">${rankIdx + 1}. Blok · ${rItem.seats} MV</span>
          </div>
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-base font-black text-white">%${rItem.val.toFixed(2)}</span>
            <span class="text-[11px] font-semibold ${fDiffClr}">2023: %${rItem.base.toFixed(2)} (${fSign}${rItem.diff.toFixed(2)})</span>
          </div>
        </div>
      `;
    } else {
      const topBlocksHtml = ev.ranked
        .slice(0, 4)
        .map((item) => {
          const sign = item.diff > 0.005 ? '+' : '';
          const diffClr =
            item.diff > 0.005 ? 'text-emerald-400' : item.diff < -0.005 ? 'text-rose-400' : 'text-slate-400';
          return `
            <div class="flex items-center justify-between gap-2 py-0.5 tabular-nums">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${item.block.color}"></span>
                <span class="truncate text-white font-bold">${escapeHtml(item.block.short)}</span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <span class="font-bold text-white">%${item.val.toFixed(1)}</span>
                <span class="text-[10px] ${diffClr}">(${sign}${item.diff.toFixed(1)})</span>
                <span class="text-[10px] font-bold px-1 rounded bg-slate-700 text-amber-200">${item.seats} MV</span>
              </div>
            </div>
          `;
        })
        .join('');
      partyFocusHtml = `
        <div class="mt-2 p-2 rounded-lg bg-slate-800/90 border border-amber-400/40 space-y-0.5">
          <div class="text-[9.5px] font-extrabold uppercase tracking-wide text-amber-300 mb-0.5">İttifak / Blok Sıralaması</div>
          ${topBlocksHtml}
        </div>
      `;
    }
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

  const activePresData = state.electionView === 'presidential' ? getActivePresData() : null;
  const isPresDistView = Boolean(activePresData?.districtDemos?.[distSim.provId]);
  const presDistSim = isPresDistView ? activePresData.districtDemos[distSim.provId] : null;
  const isPresSingleCand = isPresDistView && state.presDistMapMode === 'candidate';
  const activeDistCandId =
    isPresDistView && activePresData.candById[state.presDistMapCandId]
      ? state.presDistMapCandId
      : activePresData?.candIds?.[0];
  const presDistStats = isPresSingleCand ? computeDistrictMapPresStats(presDistSim, activeDistCandId) : null;
  const presDistScale = isPresSingleCand
    ? buildPartyColorScale(presDistStats.cand.color, presDistStats.minVal, presDistStats.maxVal)
    : null;

  const isDistPartyMode = !isPresDistView && state.districtMapMode === 'party';
  const isDistAllianceMode = !isPresDistView && state.districtMapMode === 'alliance';
  const distPartyId = PARTY_MAP[state.districtMapPartyId] ? state.districtMapPartyId : PARTIES[0].id;
  const distPartyStats = isDistPartyMode ? computeDistrictMapPartyStats(distSim, distPartyId) : null;
  const distPartyScale = isDistPartyMode
    ? buildPartyColorScale(distPartyStats.party.color, distPartyStats.minVal, distPartyStats.maxVal)
    : null;

  const distAllianceStats = isDistAllianceMode
    ? computeDistrictMapAllianceStats(distSim, state.districtMapAllianceFocusId)
    : null;
  if (isDistAllianceMode && distAllianceStats && state.districtMapAllianceFocusId !== distAllianceStats.focusId) {
    state.districtMapAllianceFocusId = distAllianceStats.focusId;
  }
  const distAllianceScale =
    isDistAllianceMode && distAllianceStats?.focusBlock
      ? buildPartyColorScale(distAllianceStats.focusBlock.color, distAllianceStats.minVal, distAllianceStats.maxVal)
      : null;

  // İlçe dolgularını güncelle
  districtMapRuntime.districtsG
    .selectAll('path.district-path')
    .attr('fill', function () {
      const did = this.getAttribute('data-dist-id');
      if (isPresDistView && presDistSim) {
        const pRes = presDistSim.districtResults[did];
        if (!pRes) return '#e2e8f0';
        if (isPresSingleCand) return presDistScale.colorFor(pRes.simVotes[activeDistCandId] || 0);
        const winC = activePresData.candById[pRes.winnerId];
        return winC ? winC.color : '#94a3b8';
      }
      const res = distSim.districtResults[did];
      if (!res) return '#e2e8f0';
      if (isDistPartyMode) {
        return distPartyScale.colorFor(res.simVotes[distPartyId] || 0);
      }
      if (isDistAllianceMode && distAllianceStats) {
        if (distAllianceStats.focusBlock) {
          const val = distAllianceStats.focusBlock.members.reduce((acc, m) => acc + (res.simVotes[m] || 0), 0);
          return distAllianceScale.colorFor(val);
        }
        const ev = evaluateRegionAllianceBlocks(res.simVotes, res.district.base, null, distAllianceStats.ctx.blocks);
        return ev.winner ? ev.winner.block.color : '#94a3b8';
      }
      if (state.districtMapMode === 'flipped' && !res.flipped) {
        return '#e2e8f0';
      }
      const winP = PARTY_MAP[res.winnerId];
      return winP ? winP.color : '#94a3b8';
    })
    .attr('fill-opacity', function () {
      const did = this.getAttribute('data-dist-id');
      if (isPresDistView && presDistSim) {
        const pRes = presDistSim.districtResults[did];
        if (!pRes) return 0.5;
        if (isPresSingleCand) return 0.96;
        const topPct = pRes.ranked[0]?.val || 40;
        return Math.min(0.95, Math.max(0.56, 0.42 + topPct / 110));
      }
      const res = distSim.districtResults[did];
      if (!res) return 0.5;
      if (isDistPartyMode) {
        return 0.96;
      }
      if (isDistAllianceMode && distAllianceStats) {
        if (distAllianceStats.focusBlock) return 0.96;
        const ev = evaluateRegionAllianceBlocks(res.simVotes, res.district.base, null, distAllianceStats.ctx.blocks);
        const topPct = ev.winner?.val || 30;
        return Math.min(0.95, Math.max(0.58, 0.45 + topPct / 100));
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

  if (state.electionView === 'presidential' && getActivePresData()?.districtDemos?.[provId]) {
    const presSim = getActivePresData();
    const roundTag = presSim.isRunoff ? 'CB 2. Tur' : 'CB 1. Tur';
    const pDistSim = presSim.districtDemos[provId];
    const pRes = pDistSim.districtResults[distId];
    if (!pRes) return;
    const dist = pRes.district;
    const provObj = PROVINCE_MAP[provId];
    const activeMode = isNational ? state.presMapMode : state.presDistMapMode;
    const activeCid = isNational ? state.presMapCandId : state.presDistMapCandId;
    const focusCand = activeMode === 'candidate' && presSim.candById[activeCid] ? presSim.candById[activeCid] : null;

    let focusHtml = '';
    if (focusCand) {
      const rIdx = pRes.ranked.findIndex((r) => r.id === focusCand.id);
      const rItem = rIdx >= 0 ? pRes.ranked[rIdx] : { val: 0, provVal: 0, diffProv: 0 };
      const sign = rItem.diffProv > 0.005 ? '+' : '';
      const clr = rItem.diffProv > 0.005 ? 'text-emerald-300' : rItem.diffProv < -0.005 ? 'text-rose-300' : 'text-slate-300';
      focusHtml = `
        <div class="mt-2 p-2 rounded-lg bg-slate-800/90 border border-violet-400/50 space-y-1 tabular-nums">
          <div class="flex items-center justify-between gap-2">
            <span class="inline-flex items-center gap-1.5 font-extrabold text-white min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${focusCand.color}"></span>
              <span class="truncate">${escapeHtml(focusCand.name)}</span>
            </span>
            <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-700 text-slate-200 shrink-0">${rIdx + 1}. Aday</span>
          </div>
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-base font-black text-white">%${rItem.val.toFixed(2)}</span>
            <span class="text-[11px] font-semibold ${clr}">İl: %${rItem.provVal.toFixed(2)} (${sign}${rItem.diffProv.toFixed(2)})</span>
          </div>
        </div>
      `;
    }

    const listHtml = pRes.ranked
      .slice(0, 5)
      .map((item) => {
        const c = presSim.candById[item.id];
        const sign = item.diffProv > 0.005 ? '+' : '';
        const clr = item.diffProv > 0.005 ? 'text-emerald-400' : item.diffProv < -0.005 ? 'text-rose-400' : 'text-slate-400';
        return `
          <div class="flex items-center justify-between gap-2 py-0.5 tabular-nums">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${c.color}"></span>
              <span class="truncate text-slate-200">${escapeHtml(c.name)}</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="font-bold text-white">%${item.val.toFixed(2)}</span>
              <span class="w-12 text-right text-[10.5px] ${clr}" title="İl CB ortalamasına göre fark">${sign}${item.diffProv.toFixed(1)}</span>
            </div>
          </div>
        `;
      })
      .join('');

    tooltipEl.innerHTML = `
      <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-700/80">
        <div class="min-w-0">
          <div class="font-extrabold text-sm text-white truncate">${escapeHtml(dist.name)}</div>
          <div class="text-[10px] text-slate-400">${provObj ? `${provObj.plate} ${provObj.name}` : ''} · ~${dist.votes.toLocaleString('tr-TR')} oy</div>
        </div>
        <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-500/25 text-violet-200 border border-violet-400/30">${roundTag}</span>
      </div>
      ${focusHtml}
      <div class="mt-2 space-y-0.5">${listHtml}</div>
      <div class="mt-1.5 pt-1.5 border-t border-slate-800 text-[10px] text-slate-400">
        ${isNational ? 'Tıklayarak bu ilin CB ilçe haritasını ve detaylarını açın' : 'Tıklayarak ilçe CB detay tablosunu seçin'}
      </div>
    `;
    tooltipEl.classList.remove('hidden');
    moveMapTooltip(event);
    return;
  }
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
  } else if (activeMode === 'alliance') {
    const aCtx = getActiveAllianceBlocks();
    const ev = evaluateRegionAllianceBlocks(res.simVotes, dist.base, null, aCtx.blocks);
    const activeFocusId = isNational ? state.mapAllianceFocusId : state.districtMapAllianceFocusId;
    const focusBlk = activeFocusId && activeFocusId !== 'all' ? aCtx.blockById[activeFocusId] || null : null;

    if (focusBlk) {
      const rankIdx = ev.ranked.findIndex((r) => r.id === focusBlk.id);
      const rItem = rankIdx >= 0 ? ev.ranked[rankIdx] : { val: 0, base: 0, diff: 0 };
      const fSign = rItem.diff > 0.005 ? '+' : '';
      const fDiffClr =
        rItem.diff > 0.005 ? 'text-emerald-300' : rItem.diff < -0.005 ? 'text-rose-300' : 'text-slate-300';
      partyFocusHtml = `
        <div class="mt-2 p-2 rounded-lg bg-slate-800/90 border border-amber-400/50 space-y-1 tabular-nums">
          <div class="flex items-center justify-between gap-2">
            <span class="inline-flex items-center gap-1.5 font-extrabold text-white min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${focusBlk.color}"></span>
              <span class="truncate">${escapeHtml(focusBlk.name)}</span>
            </span>
            <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-700 text-slate-200 shrink-0">${rankIdx + 1}. Blok</span>
          </div>
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-base font-black text-white">%${rItem.val.toFixed(2)}</span>
            <span class="text-[11px] font-semibold ${fDiffClr}">Baz: %${rItem.base.toFixed(2)} (${fSign}${rItem.diff.toFixed(2)})</span>
          </div>
        </div>
      `;
    } else {
      const topBlocksHtml = ev.ranked
        .slice(0, 4)
        .map((item) => {
          const sign = item.diff > 0.005 ? '+' : '';
          const diffClr =
            item.diff > 0.005 ? 'text-emerald-400' : item.diff < -0.005 ? 'text-rose-400' : 'text-slate-400';
          return `
            <div class="flex items-center justify-between gap-2 py-0.5 tabular-nums">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${item.block.color}"></span>
                <span class="truncate text-white font-bold">${escapeHtml(item.block.short)}</span>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <span class="font-bold text-white">%${item.val.toFixed(2)}</span>
                <span class="w-11 text-right text-[10.5px] ${diffClr}">${sign}${item.diff.toFixed(2)}</span>
              </div>
            </div>
          `;
        })
        .join('');
      partyFocusHtml = `
        <div class="mt-2 p-2 rounded-lg bg-slate-800/90 border border-amber-400/40 space-y-0.5">
          <div class="text-[9.5px] font-extrabold uppercase tracking-wide text-amber-300 mb-0.5">İttifak / Blok Sıralaması</div>
          ${topBlocksHtml}
        </div>
      `;
    }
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
