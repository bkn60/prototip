'use strict';

/*************************************************************************
 * 5. İTTİFAK BİRİM OLUŞTURUCU, SPFA MIN-COST MAX-FLOW & MİLLİ BAKİYE MOTORU
 *************************************************************************/
function buildElectionEntities(nationalPctObj, thresholdEnabled, alliances, allianceMode) {
  const memberToAlliance = {};
  const validAlliances = [];

  for (const all of alliances || []) {
    const cleanMembers = [];
    for (const pid of all.members || []) {
      if (pid !== 'diger' && PARTY_MAP[pid] && !memberToAlliance[pid]) {
        cleanMembers.push(pid);
        memberToAlliance[pid] = all.id;
      }
    }
    if (cleanMembers.length > 0) {
      const totalPct = cleanMembers.reduce((acc, pid) => acc + (Number(nationalPctObj[pid]) || 0), 0);
      validAlliances.push({
        id: all.id,
        name: all.name,
        color: all.color,
        members: cleanMembers,
        totalPct,
        passedThreshold: !thresholdEnabled || totalPct >= 7.0,
      });
    }
  }

  const allianceById = Object.fromEntries(validAlliances.map((a) => [a.id, a]));

  // Barajı geçen partiler: tek başına >= %7 VEYA üyesi olduğu ittifak >= %7
  let eligibleIds = PARTIES.filter((p) => {
    if (p.id === 'diger') return false;
    if (!thresholdEnabled) return true;
    const ownPct = Number(nationalPctObj[p.id]) || 0;
    if (ownPct >= 7.0) return true;
    const allId = memberToAlliance[p.id];
    if (allId && allianceById[allId]?.passedThreshold) return true;
    return false;
  }).map((p) => p.id);

  // Ekstrem senaryoda hiçbir parti barajı geçemezse tüm partileri (Diğer hariç) açık tut
  if (eligibleIds.length === 0) {
    eligibleIds = PARTIES.filter((p) => p.id !== 'diger').map((p) => p.id);
  }

  const eligibleSet = new Set(eligibleIds);
  const entities = [];
  const seenAlliances = new Set();
  let hasMultiMemberAlliance = false;

  if (allianceMode === 'allianceSeats') {
    for (const pid of eligibleIds) {
      const allId = memberToAlliance[pid];
      if (allId && allianceById[allId]) {
        if (seenAlliances.has(allId)) continue;
        seenAlliances.add(allId);
        const all = allianceById[allId];
        const eligMembers = all.members.filter((m) => eligibleSet.has(m));
        if (eligMembers.length > 1) {
          hasMultiMemberAlliance = true;
          entities.push({
            id: all.id,
            type: 'alliance',
            name: all.name,
            short: all.name,
            color: all.color,
            members: eligMembers,
          });
        } else if (eligMembers.length === 1) {
          const singlePid = eligMembers[0];
          entities.push({
            id: singlePid,
            type: 'party',
            name: PARTY_MAP[singlePid].name,
            short: PARTY_MAP[singlePid].short,
            color: PARTY_MAP[singlePid].color,
            members: [singlePid],
          });
        }
      } else {
        entities.push({
          id: pid,
          type: 'party',
          name: PARTY_MAP[pid].name,
          short: PARTY_MAP[pid].short,
          color: PARTY_MAP[pid].color,
          members: [pid],
        });
      }
    }
  } else {
    // Sadece baraj ittifakı (2023 yasası): Vekil dağıtımı tekil partiler arasında yapılır
    for (const pid of eligibleIds) {
      entities.push({
        id: pid,
        type: 'party',
        name: PARTY_MAP[pid].name,
        short: PARTY_MAP[pid].short,
        color: PARTY_MAP[pid].color,
        members: [pid],
      });
    }
  }

  return {
    validAlliances,
    allianceById,
    memberToAlliance,
    eligibleIds,
    entities,
    hasMultiMemberAlliance,
  };
}

/**
 * İttifak içi sıralı D'Hondt dağıtıcı:
 * Belirli bir ilde ittifaka düşen toplam koltukları (direkt + bakiye) ortaklara
 * kendi il oylarıyla D'Hondt sırasına göre paylaştırır; her koltuğun hangi partiye gittiğini döndürür.
 */
function distributeAllianceSeatsOrdered(votesObj, seatCount, memberIds) {
  const seats = Object.fromEntries(memberIds.map((m) => [m, 0]));
  const order = [];
  for (let s = 0; s < seatCount; s++) {
    let bestPid = null;
    let bestQ = -1;
    for (const pid of memberIds) {
      const v = votesObj[pid] || 0;
      const q = v / (seats[pid] + 1);
      if (q > bestQ + 1e-9 || (Math.abs(q - bestQ) <= 1e-9 && bestPid && v > (votesObj[bestPid] || 0))) {
        bestQ = q;
        bestPid = pid;
      }
    }
    if (bestPid) {
      seats[bestPid]++;
      order.push(bestPid);
    }
  }
  return { seats, order };
}

/**
 * SPFA (Shortest Path Faster Algorithm) tabanlı Minimum Maliyetli Maksimum Akış Çözücü:
 * 4. Aşamada bakiye vekillerini toplam Kota Yakınlığını maksimize edecek şekilde illere atar.
 */
function solveMinCostMaxFlow(nodeCount, source, sink, edges) {
  const adj = Array.from({ length: nodeCount }, () => []);

  for (const e of edges) {
    const fwd = {
      to: e.to,
      rev: adj[e.to].length,
      cap: e.cap,
      flow: 0,
      cost: e.cost,
      meta: e.meta || null,
    };
    const bwd = {
      to: e.from,
      rev: adj[e.from].length,
      cap: 0,
      flow: 0,
      cost: -e.cost,
      meta: null,
    };
    adj[e.from].push(fwd);
    adj[e.to].push(bwd);
  }

  let totalFlow = 0;
  let totalCost = 0;

  const dist = new Float64Array(nodeCount);
  const parentNode = new Int32Array(nodeCount);
  const parentEdge = new Int32Array(nodeCount);
  const inQueue = new Uint8Array(nodeCount);

  while (true) {
    dist.fill(Infinity);
    parentNode.fill(-1);
    parentEdge.fill(-1);
    inQueue.fill(0);

    dist[source] = 0;
    const queue = [source];
    inQueue[source] = 1;
    let head = 0;

    while (head < queue.length) {
      const u = queue[head++];
      inQueue[u] = 0;
      const du = dist[u];
      const list = adj[u];
      for (let i = 0; i < list.length; i++) {
        const edge = list[i];
        if (edge.cap - edge.flow > 0) {
          const nd = du + edge.cost;
          if (nd < dist[edge.to]) {
            dist[edge.to] = nd;
            parentNode[edge.to] = u;
            parentEdge[edge.to] = i;
            if (!inQueue[edge.to]) {
              queue.push(edge.to);
              inQueue[edge.to] = 1;
            }
          }
        }
      }
    }

    if (parentNode[sink] === -1) break;

    let push = Infinity;
    for (let v = sink; v !== source; v = parentNode[v]) {
      const u = parentNode[v];
      const edge = adj[u][parentEdge[v]];
      push = Math.min(push, edge.cap - edge.flow);
    }

    for (let v = sink; v !== source; v = parentNode[v]) {
      const u = parentNode[v];
      const edge = adj[u][parentEdge[v]];
      edge.flow += push;
      adj[v][edge.rev].flow -= push;
    }

    totalFlow += push;
    totalCost += push * dist[sink];
  }

  return { maxFlow: totalFlow, minCost: totalCost, adj };
}

/**
 * Ülke geneli D'Hondt hesaplayıcı (sandalye kazanım sırasını da kaydeder).
 */
function computeNationalDHondtWithLog(absVotesObj, seatCount, entityIds) {
  const seats = Object.fromEntries(entityIds.map((id) => [id, 0]));
  const awardLog = [];
  for (let s = 0; s < seatCount; s++) {
    let bestId = null;
    let bestQuotient = -1;
    for (const eid of entityIds) {
      const v = absVotesObj[eid] || 0;
      const q = v / (seats[eid] + 1);
      if (q > bestQuotient + 1e-9 || (Math.abs(q - bestQuotient) <= 1e-9 && bestId && v > (absVotesObj[bestId] || 0))) {
        bestQuotient = q;
        bestId = eid;
      }
    }
    if (bestId) {
      seats[bestId]++;
      awardLog.push({ order: s + 1, eid: bestId, seatNo: seats[bestId], quotient: bestQuotient });
    }
  }
  return { seats, awardLog };
}

/**
 * Ülke Geneli D'Hondt Bazlı 4 Aşamalı Milli Bakiye Motoru (Tekil Parti & İki Katmanlı İttifak Bazlı Uyumlu)
 *
 * İttifak Bazlı Mod Akışı:
 * 1-3. Aşama (Makro): İttifaklar tek parti gibi varsayılır -> Ülke hedefleri (F_e), illerde direkt MV (D'_i,e)
 *      ve makro eksiltmeler belirlenir.
 * 4a. Aşama (Makro Boş Kontenjanlar): İttifakların bakiye hakları (B_e) SPFA ile illere atanarak her ilde
 *      hangi ittifakın kaç boş bakiye kontenjanı olduğu (B_i,e) saptanır.
 * 4b. Aşama (İttifak İçi Hesap):
 *      - Her ittifakın ülke kontenjanı F_e, ulusal parti oylarıyla ortaklara iç D'Hondt ile paylaştırılır (f_p).
 *      - Her ildeki ittifak direkt MV'si D'_i,e, il parti oylarıyla ortaklara iç D'Hondt ile paylaştırılır (d_i,p).
 *      - Bir ortağın toplam direkt MV'si kendi ulusal kontenjanını aşarsa (d_p > f_p), korumalı 1. parti
 *        garantisi saklı kalmak üzere en zayıf marjlı ilden eksiltilir ve o ilde ittifak boş kontenjanı +1 açılır.
 * 4c. Aşama (İttifak Kota Yakınlığına Göre Sıralı Yerel Dağıtım):
 *      - İttifakların boş bakiye kontenjanı bulunan illeri 2 MV -> 3 MV -> Diğerleri sırasıyla ve
 *        ittifakın kota yakınlığı en yüksekten küçüğe doğru tek tek gezilir.
 *      - Sırası gelen ilde diğer illere bakılmaksızın, o ittifakta hâlâ bakiye hakkı kalan partilerden
 *        o ildeki kotaya en yakın olana vekil verilir.
 */
/**
 * Milli Bakiye Bölge Öncelik Katmanları:
 * - Sonradan dağıtılan (4. Aşama) sandalyeler: 2 MV (0) -> 3 MV (1) -> Diğerleri (2)
 * - Eksiltme (3. Aşama) gereken sandalyeler:    3 MV (0) -> 2 MV (1) -> Diğerleri (2)
 */
function getMilliBakiyeDistributionTier(mv) {
  if (mv === 2) return 0;
  if (mv === 3) return 1;
  return 2;
}

function getMilliBakiyeDeductionTier(mv) {
  if (mv === 3) return 0;
  if (mv === 2) return 1;
  return 2;
}

function computeMilliBakiye(provincesList, votesPctGetter, eligibleIds, entities) {
  const entityList = entities && entities.length > 0
    ? entities
    : eligibleIds.map((pid) => ({
        id: pid,
        type: 'party',
        name: PARTY_MAP[pid].name,
        short: PARTY_MAP[pid].short,
        color: PARTY_MAP[pid].color,
        members: [pid],
      }));
  const entityIds = entityList.map((e) => e.id);
  const entityMap = Object.fromEntries(entityList.map((e) => [e.id, e]));
  const isAlliancePoolActive = entityList.some((e) => e.type === 'alliance' && e.members.length > 1);

  const entityStage1Raw = Object.fromEntries(entityIds.map((id) => [id, 0]));
  const entityStage1 = Object.fromEntries(entityIds.map((id) => [id, 0]));
  const entityDeducted = Object.fromEntries(entityIds.map((id) => [id, 0]));
  const entityMB = Object.fromEntries(entityIds.map((id) => [id, 0]));
  const entityOverhang = Object.fromEntries(entityIds.map((id) => [id, 0]));
  const entityOverhangCut = Object.fromEntries(entityIds.map((id) => [id, 0]));
  const totalNationalEntityVotes = Object.fromEntries(entityIds.map((id) => [id, 0]));
  const totalNationalPartyVotes = Object.fromEntries(eligibleIds.map((pid) => [pid, 0]));
  const byProvinceEntity = {};

  let totalSeatsAllProvinces = 0;

  // =====================================================================
  // 1-2. AŞAMA (MAKRO): İttifakları tek parti gibi varsayarak il kotası ve direkt MV
  // =====================================================================
  for (const prov of provincesList) {
    totalSeatsAllProvinces += prov.mv;
    const pctObj = votesPctGetter(prov);
    const partyAbsVotes = {};
    const entityAbsVotes = {};
    let eligibleVotesSum = 0;

    for (const pid of eligibleIds) {
      const v = ((pctObj[pid] || 0) / 100) * prov.votes;
      partyAbsVotes[pid] = v;
      totalNationalPartyVotes[pid] += v;
      eligibleVotesSum += v;
    }

    for (const ent of entityList) {
      const vSum = ent.members.reduce((acc, m) => acc + (partyAbsVotes[m] || 0), 0);
      entityAbsVotes[ent.id] = vSum;
      totalNationalEntityVotes[ent.id] += vSum;
    }

    let topEntityId = entityIds[0] || null;
    let topEntityVotes = -1;
    for (const eid of entityIds) {
      if (entityAbsVotes[eid] > topEntityVotes) {
        topEntityVotes = entityAbsVotes[eid];
        topEntityId = eid;
      }
    }

    const quota = prov.mv > 0 ? eligibleVotesSum / prov.mv : 0;
    const s1Raw = Object.fromEntries(entityIds.map((id) => [id, 0]));
    const s1 = Object.fromEntries(entityIds.map((id) => [id, 0]));
    const ded = Object.fromEntries(entityIds.map((id) => [id, 0]));
    const macroS3 = Object.fromEntries(entityIds.map((id) => [id, 0]));
    let assigned = 0;

    if (quota > 1e-9) {
      for (const eid of entityIds) {
        const fullSeats = Math.floor(entityAbsVotes[eid] / quota + 1e-9);
        const usedSeats = Math.min(fullSeats, prov.mv - assigned);
        s1Raw[eid] = usedSeats;
        s1[eid] = usedSeats;
        assigned += usedSeats;
      }
    }

    let gotFirstPlaceGuarantee = false;
    if (topEntityId && prov.mv > 0) {
      if (s1[topEntityId] === 0 && assigned < prov.mv) {
        s1Raw[topEntityId] = 1;
        s1[topEntityId] = 1;
        assigned += 1;
        gotFirstPlaceGuarantee = true;
      }
    }

    for (const eid of entityIds) {
      entityStage1Raw[eid] += s1Raw[eid];
      entityStage1[eid] += s1[eid];
    }

    byProvinceEntity[prov.id] = {
      pctObj,
      partyAbsVotes,
      entityAbsVotes,
      s1Raw,
      s1,
      ded,
      macroS3,
      lockedEntityId: topEntityId,
      gotFirstPlaceGuarantee,
      assignedCount: assigned,
      openSeats: Math.max(0, prov.mv - assigned),
      quota,
      remainderVotes: {},
      quotaProximity: {},
      deductionRecords: [],
      mbEntityRecords: [],
    };
  }

  // 1. AŞAMA SONUÇ (MAKRO): 600 MV ülke geneli D'Hondt ile birim hedefleri (T_e)
  const { seats: entityNationalTarget, awardLog } = computeNationalDHondtWithLog(
    totalNationalEntityVotes,
    totalSeatsAllProvinces,
    entityIds
  );

  // =====================================================================
  // 3. AŞAMA (MAKRO): Ülke hedefini aşan birimlerden korumalı birincilik hariç eksiltme
  // =====================================================================
  const rawDeductions = [];
  let deductedTotalSeats = 0;

  for (const eid of entityIds) {
    let excess = entityStage1[eid] - (entityNationalTarget[eid] || 0);
    while (excess > 0) {
      let bestProv = null;
      let bestTier = Infinity;
      let bestMargin = Infinity;
      let bestAbsVote = Infinity;

      for (const prov of provincesList) {
        const pInfo = byProvinceEntity[prov.id];
        const lockedFloor = pInfo.lockedEntityId === eid ? 1 : 0;
        const currentDirect = pInfo.s1[eid] || 0;
        if (currentDirect <= lockedFloor) continue;

        const tier = getMilliBakiyeDeductionTier(prov.mv);
        const quotaUnits = pInfo.quota > 1e-9 ? (pInfo.entityAbsVotes[eid] || 0) / pInfo.quota : 0;
        const lastSeatMargin = quotaUnits - currentDirect;
        const absV = pInfo.entityAbsVotes[eid] || 0;

        if (
          tier < bestTier ||
          (tier === bestTier &&
            (lastSeatMargin < bestMargin - 1e-9 ||
              (Math.abs(lastSeatMargin - bestMargin) <= 1e-9 && absV < bestAbsVote)))
        ) {
          bestTier = tier;
          bestMargin = lastSeatMargin;
          bestAbsVote = absV;
          bestProv = prov;
        }
      }

      if (!bestProv) break;

      const pInfo = byProvinceEntity[bestProv.id];
      const prevDirect = pInfo.s1[eid];
      const quotaUnits = pInfo.quota > 1e-9 ? (pInfo.entityAbsVotes[eid] || 0) / pInfo.quota : 0;

      pInfo.s1[eid] -= 1;
      pInfo.ded[eid] += 1;
      pInfo.assignedCount -= 1;
      pInfo.openSeats += 1;
      entityStage1[eid] -= 1;
      entityDeducted[eid] += 1;
      deductedTotalSeats += 1;
      excess -= 1;

      const ent = entityMap[eid];
      const rec = {
        entityId: eid,
        partyId: ent.type === 'party' ? eid : ent.members[0],
        allianceId: ent.type === 'alliance' ? ent.id : null,
        allianceName: ent.type === 'alliance' ? ent.name : null,
        displayName: ent.short,
        displayColor: ent.color,
        provId: bestProv.id,
        plate: bestProv.plate,
        provName: bestProv.name,
        provMv: bestProv.mv,
        priorityTier: bestTier,
        prevDirect,
        newDirect: pInfo.s1[eid],
        quotaUnits,
        lastSeatMargin: bestMargin,
        absVote: pInfo.entityAbsVotes[eid] || 0,
        quota: pInfo.quota || 0,
        scope: 'macro',
      };
      pInfo.deductionRecords.push(rec);
      rawDeductions.push(rec);
    }
  }

  // Makro Korumalı Birincilik İstisnası (Overhang) dengelemesi
  const entityFinalTarget = Object.fromEntries(entityIds.map((id) => [id, 0]));
  let totalOverhang = 0;

  for (const eid of entityIds) {
    const directAfter = entityStage1[eid];
    const natTarget = entityNationalTarget[eid] || 0;
    if (directAfter > natTarget) {
      entityOverhang[eid] = directAfter - natTarget;
      totalOverhang += entityOverhang[eid];
      entityFinalTarget[eid] = directAfter;
    } else {
      entityFinalTarget[eid] = natTarget;
    }
  }

  let remainingOverhangToBalance = totalOverhang;
  if (remainingOverhangToBalance > 0) {
    for (let idx = awardLog.length - 1; idx >= 0 && remainingOverhangToBalance > 0; idx--) {
      const eid = awardLog[idx].eid;
      if (entityFinalTarget[eid] > entityStage1[eid]) {
        entityFinalTarget[eid] -= 1;
        entityOverhangCut[eid] += 1;
        remainingOverhangToBalance -= 1;
      }
    }
  }

  let macroRemainderPool = 0;
  for (const eid of entityIds) {
    const directAfter = entityStage1[eid];
    const bakiyeNeed = Math.max(0, entityFinalTarget[eid] - directAfter);
    entityMB[eid] = bakiyeNeed;
    macroRemainderPool += bakiyeNeed;
  }

  for (const prov of provincesList) {
    const pInfo = byProvinceEntity[prov.id];
    for (const eid of entityIds) {
      if (pInfo.quota > 1e-9) {
        const remVote = Math.max(0, (pInfo.entityAbsVotes[eid] || 0) - pInfo.s1[eid] * pInfo.quota);
        pInfo.remainderVotes[eid] = remVote;
        pInfo.quotaProximity[eid] = Math.min(0.999999, remVote / pInfo.quota);
      } else {
        pInfo.remainderVotes[eid] = 0;
        pInfo.quotaProximity[eid] = 0;
      }
    }
  }

  // =====================================================================
  // 4A. AŞAMA (MAKRO SPFA - KADEMELİ ÖNCELİK: 2 MV -> 3 MV -> DİĞERLERİ):
  //     Önce 2 sandalyeli, sonra 3 sandalyeli, en son diğer illerin boş
  //     bakiye kontenjanları Kota Yakınlığını maksimize ederek dağıtılır.
  // =====================================================================
  const macroOpenProvinces = provincesList.filter((prov) => byProvinceEntity[prov.id].openSeats > 0);
  const remainingMacroMB = Object.fromEntries(entityIds.map((eid) => [eid, entityMB[eid] || 0]));

  if (macroOpenProvinces.length > 0 && macroRemainderPool > 0) {
    for (let tier = 0; tier <= 2; tier++) {
      const tierProvs = macroOpenProvinces.filter(
        (prov) => getMilliBakiyeDistributionTier(prov.mv) === tier
      );
      if (tierProvs.length === 0) continue;

      const activeMacroEntities = entityIds.filter((eid) => (remainingMacroMB[eid] || 0) > 0);
      if (activeMacroEntities.length === 0) break;

      const P = activeMacroEntities.length;
      const M = tierProvs.length;
      const source = 0;
      const entOffset = 1;
      const provOffset = 1 + P;
      const sink = 1 + P + M;
      const nodeCount = sink + 1;

      const edges = [];
      for (let pIdx = 0; pIdx < P; pIdx++) {
        const eid = activeMacroEntities[pIdx];
        edges.push({ from: source, to: entOffset + pIdx, cap: remainingMacroMB[eid], cost: 0 });
      }

      for (let pIdx = 0; pIdx < P; pIdx++) {
        const eid = activeMacroEntities[pIdx];
        for (let mIdx = 0; mIdx < M; mIdx++) {
          const prov = tierProvs[mIdx];
          const pInfo = byProvinceEntity[prov.id];
          const prox = pInfo.quotaProximity[eid] || 0;
          const tieBreak =
            pInfo.quota > 1e-9
              ? Math.min(0.99, (pInfo.entityAbsVotes[eid] || 0) / ((pInfo.s1[eid] + 1) * pInfo.quota))
              : 0;
          const primaryCost = -Math.round(prox * 1000000 + tieBreak * 100);

          edges.push({
            from: entOffset + pIdx,
            to: provOffset + mIdx,
            cap: 1,
            cost: primaryCost,
            meta: { type: 'assign', eid, provId: prov.id, isOverflow: false, priorityTier: tier },
          });

          if (pInfo.openSeats > 1) {
            edges.push({
              from: entOffset + pIdx,
              to: provOffset + mIdx,
              cap: pInfo.openSeats - 1,
              cost: 100000000 + primaryCost,
              meta: { type: 'assign', eid, provId: prov.id, isOverflow: true, priorityTier: tier },
            });
          }
        }
      }

      for (let mIdx = 0; mIdx < M; mIdx++) {
        const prov = tierProvs[mIdx];
        edges.push({ from: provOffset + mIdx, to: sink, cap: byProvinceEntity[prov.id].openSeats, cost: 0 });
      }

      const { adj } = solveMinCostMaxFlow(nodeCount, source, sink, edges);

      for (let pIdx = 0; pIdx < P; pIdx++) {
        const u = entOffset + pIdx;
        for (const edge of adj[u]) {
          if (edge.flow > 0 && edge.meta && edge.meta.type === 'assign') {
            const { eid, provId, isOverflow, priorityTier } = edge.meta;
            const pInfo = byProvinceEntity[provId];
            pInfo.macroS3[eid] += edge.flow;
            remainingMacroMB[eid] -= edge.flow;
            for (let k = 0; k < edge.flow; k++) {
              pInfo.mbEntityRecords.push({
                eid,
                remVote: pInfo.remainderVotes[eid] || 0,
                quota: pInfo.quota || 0,
                proximity: pInfo.quotaProximity[eid] || 0,
                isOverflow,
                priorityTier,
              });
            }
          }
        }
      }
    }
  }

  // =====================================================================
  // 4B. AŞAMA (İTTİFAK İÇİ HESAP): Her partinin ülke kontenjanı (f_p) ve
  //     illerdeki direkt MV'leri (d_i,p) + ittifak içi fazla direkt eksiltme
  // =====================================================================
  const partyToEntity = {};
  for (const ent of entityList) {
    for (const m of ent.members) partyToEntity[m] = ent;
  }

  const nationalTargetSeats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const partyFinalTarget = Object.fromEntries(eligibleIds.map((pid) => [pid, 0]));
  const partyDirectRawTotal = Object.fromEntries(eligibleIds.map((pid) => [pid, 0]));
  const partyDirectTotal = Object.fromEntries(eligibleIds.map((pid) => [pid, 0]));
  const partyInnerDedTotal = Object.fromEntries(eligibleIds.map((pid) => [pid, 0]));
  const overhangByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const overhangCutByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const innerAwardLogs = {};

  // 1) Parti bazlı ülke geneli kontenjanlar (ittifak içi ulusal D'Hondt)
  for (const ent of entityList) {
    if (ent.type === 'party') {
      const pid = ent.id;
      nationalTargetSeats[pid] = entityFinalTarget[pid] || 0;
      partyFinalTarget[pid] = entityFinalTarget[pid] || 0;
      overhangByParty[pid] = entityOverhang[pid] || 0;
      overhangCutByParty[pid] = entityOverhangCut[pid] || 0;
    } else {
      const natMemberVotes = {};
      for (const m of ent.members) natMemberVotes[m] = totalNationalPartyVotes[m] || 0;
      const { seats: innerTargets, awardLog: innerLog } = computeNationalDHondtWithLog(
        natMemberVotes,
        entityFinalTarget[ent.id] || 0,
        ent.members
      );
      innerAwardLogs[ent.id] = innerLog;
      for (const m of ent.members) {
        nationalTargetSeats[m] = innerTargets[m] || 0;
        partyFinalTarget[m] = innerTargets[m] || 0;
      }
    }
  }

  // 2) Her ilde parti bazlı direkt MV'ler (ittifak içi il D'Hondt) ve boş ittifak kontenjanları
  const byProvinceParty = {};
  for (const prov of provincesList) {
    const pInfo = byProvinceEntity[prov.id];
    const dRaw = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
    const dCur = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
    const dDed = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
    const s3Final = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
    // Her ilde her birim için boş bakiye kontenjanı (başlangıçta makro 4a SPFA ataması kadar)
    const entityOpenSlots = Object.fromEntries(entityIds.map((eid) => [eid, pInfo.macroS3[eid] || 0]));
    let lockedPartyId = null;

    for (const ent of entityList) {
      const eid = ent.id;
      const eS1Raw = pInfo.s1Raw[eid] || 0;
      const eS1 = pInfo.s1[eid] || 0;

      if (ent.type === 'party') {
        const pid = ent.id;
        dRaw[pid] = eS1Raw;
        dCur[pid] = eS1;
        dDed[pid] = pInfo.ded[eid] || 0;
        if (pInfo.lockedEntityId === eid) lockedPartyId = pid;
      } else {
        const distRaw = distributeAllianceSeatsOrdered(pInfo.partyAbsVotes, eS1Raw, ent.members);
        const distCur = distributeAllianceSeatsOrdered(pInfo.partyAbsVotes, eS1, ent.members);
        for (const m of ent.members) {
          dRaw[m] = distRaw.seats[m] || 0;
          dCur[m] = distCur.seats[m] || 0;
          // Makro 3. aşama eksiltmesinin bu ortağa yansıması
          dDed[m] = Math.max(0, dRaw[m] - dCur[m]);
        }
        if (pInfo.lockedEntityId === eid) {
          // İttifak bu ilin birincisiyse, ittifak içinde o ilde en yüksek oy alan ortak korumalı 1. partidir
          lockedPartyId = distCur.order[0] || ent.members.slice().sort((a, b) => (pInfo.partyAbsVotes[b] || 0) - (pInfo.partyAbsVotes[a] || 0))[0];
        }
      }
    }

    for (const pid of eligibleIds) {
      partyDirectRawTotal[pid] += dRaw[pid];
      partyDirectTotal[pid] += dCur[pid];
    }

    byProvinceParty[prov.id] = {
      dRaw,
      dCur,
      dDed,
      s3Final,
      entityOpenSlots,
      finalOpenSeats: pInfo.openSeats,
      lockedPartyId,
      remainderVotes: {},
      quotaProximity: {},
      mbAssignments: [],
      innerDeductionRecords: [],
    };
  }

  // 3) İttifak İçi 3. Aşama: İllerdeki direkt MV toplamı ulusal iç kontenjanını aşan ortaklardan eksiltme
  //    Eksiltilen her direkt vekil, o ilde kendi ittifakının boş kontenjan havuzuna (+1) eklenir!
  if (isAlliancePoolActive) {
    for (const ent of entityList) {
      if (ent.type !== 'alliance' || ent.members.length <= 1) continue;

      for (const pid of ent.members) {
        let excess = partyDirectTotal[pid] - (partyFinalTarget[pid] || 0);
        while (excess > 0) {
          let bestProv = null;
          let bestTier = Infinity;
          let bestMargin = Infinity;
          let bestAbsVote = Infinity;

          for (const prov of provincesList) {
            const pInfo = byProvinceEntity[prov.id];
            const pp = byProvinceParty[prov.id];
            const lockedFloor = pp.lockedPartyId === pid ? 1 : 0;
            const currentDirect = pp.dCur[pid] || 0;
            if (currentDirect <= lockedFloor) continue;

            const tier = getMilliBakiyeDeductionTier(prov.mv);
            // Son kazanılan direkt vekilin D'Hondt gücünün il kotasına oranı (ne kadar küçükse o kadar zayıf)
            const absV = pInfo.partyAbsVotes[pid] || 0;
            const lastQuotientRatio = pInfo.quota > 1e-9 ? (absV / currentDirect) / pInfo.quota : 0;

            if (
              tier < bestTier ||
              (tier === bestTier &&
                (lastQuotientRatio < bestMargin - 1e-9 ||
                  (Math.abs(lastQuotientRatio - bestMargin) <= 1e-9 && absV < bestAbsVote)))
            ) {
              bestTier = tier;
              bestMargin = lastQuotientRatio;
              bestAbsVote = absV;
              bestProv = prov;
            }
          }

          if (!bestProv) break;

          const pInfo = byProvinceEntity[bestProv.id];
          const pp = byProvinceParty[bestProv.id];
          const prevDirect = pp.dCur[pid];

          pp.dCur[pid] -= 1;
          pp.dDed[pid] += 1;
          // Boşalan koltuk o ilde kendi ittifakının boş kontenjan havuzuna eklenir
          pp.entityOpenSlots[ent.id] = (pp.entityOpenSlots[ent.id] || 0) + 1;
          pp.finalOpenSeats += 1;
          partyDirectTotal[pid] -= 1;
          partyInnerDedTotal[pid] += 1;
          deductedTotalSeats += 1;
          excess -= 1;

          const partyObj = PARTY_MAP[pid];
          const rec = {
            entityId: ent.id,
            partyId: pid,
            allianceId: ent.id,
            allianceName: ent.name,
            displayName: `${partyObj.short} (${ent.name} iç)`,
            displayColor: partyObj.color,
            provId: bestProv.id,
            plate: bestProv.plate,
            provName: bestProv.name,
            provMv: bestProv.mv,
            priorityTier: bestTier,
            prevDirect,
            newDirect: pp.dCur[pid],
            quotaUnits: pInfo.quota > 1e-9 ? (pInfo.partyAbsVotes[pid] || 0) / pInfo.quota : 0,
            lastSeatMargin: bestMargin,
            absVote: pInfo.partyAbsVotes[pid] || 0,
            quota: pInfo.quota || 0,
            scope: 'innerAlliance',
          };
          pp.innerDeductionRecords.push(rec);
          pInfo.deductionRecords.push(rec);
          rawDeductions.push(rec);
        }
      }

      // İttifak içi korumalı birincilik istisnası (overhang) oluştuysa ittifak içinde dengele
      let innerOverhang = 0;
      for (const pid of ent.members) {
        if (partyDirectTotal[pid] > partyFinalTarget[pid]) {
          const oh = partyDirectTotal[pid] - partyFinalTarget[pid];
          overhangByParty[pid] += oh;
          innerOverhang += oh;
          totalOverhang += oh;
          partyFinalTarget[pid] = partyDirectTotal[pid];
        }
      }
      if (innerOverhang > 0) {
        const innerLog = innerAwardLogs[ent.id] || [];
        for (let idx = innerLog.length - 1; idx >= 0 && innerOverhang > 0; idx--) {
          const cutPid = innerLog[idx].eid;
          if (partyFinalTarget[cutPid] > partyDirectTotal[cutPid]) {
            partyFinalTarget[cutPid] -= 1;
            overhangCutByParty[cutPid] += 1;
            innerOverhang -= 1;
          }
        }
      }
      // Güncel nihai parti hedeflerini raporlamaya yansıt
      for (const pid of ent.members) {
        nationalTargetSeats[pid] = partyFinalTarget[pid];
      }
    }
  }

  // Her partinin nihai bakiye ihtiyacı (b_p = f'_p - d'_p) ve her ildeki bireysel Kota Yakınlığı
  const partyMBNeed = Object.fromEntries(eligibleIds.map((pid) => [pid, 0]));
  let stage1TotalSeats = 0;
  let nationalRemainderPool = 0;

  for (const pid of eligibleIds) {
    stage1TotalSeats += partyDirectTotal[pid];
    const need = Math.max(0, partyFinalTarget[pid] - partyDirectTotal[pid]);
    partyMBNeed[pid] = need;
    nationalRemainderPool += need;
  }

  for (const prov of provincesList) {
    const pInfo = byProvinceEntity[prov.id];
    const pp = byProvinceParty[prov.id];
    for (const pid of eligibleIds) {
      if (pInfo.quota > 1e-9) {
        const absV = pInfo.partyAbsVotes[pid] || 0;
        const remVote = Math.max(0, absV - pp.dCur[pid] * pInfo.quota);
        pp.remainderVotes[pid] = remVote;
        pp.quotaProximity[pid] = Math.min(0.999999, remVote / pInfo.quota);
      } else {
        pp.remainderVotes[pid] = 0;
        pp.quotaProximity[pid] = 0;
      }
    }

    // 4B ittifak içi eksiltme sonrası ittifakların fiili artık oy ve kota yakınlıklarını güncelle
    pp.allianceRemainderVotes = {};
    pp.allianceQuotaProximity = {};
    pp.allianceQuotaProximityRaw = {};
    for (const ent of entityList) {
      if (ent.type !== 'alliance' || ent.members.length <= 1) continue;
      const actualAllDirect = ent.members.reduce((acc, m) => acc + (pp.dCur[m] || 0), 0);
      if (pInfo.quota > 1e-9) {
        const effRem = Math.max(0, (pInfo.entityAbsVotes[ent.id] || 0) - actualAllDirect * pInfo.quota);
        const rawProx = effRem / pInfo.quota;
        pp.allianceRemainderVotes[ent.id] = effRem;
        pp.allianceQuotaProximityRaw[ent.id] = rawProx;
        pp.allianceQuotaProximity[ent.id] = Math.min(1, rawProx);
      } else {
        pp.allianceRemainderVotes[ent.id] = 0;
        pp.allianceQuotaProximityRaw[ent.id] = 0;
        pp.allianceQuotaProximity[ent.id] = 0;
      }
    }
  }

  // =====================================================================
  // 4C. AŞAMA (İTTİFAK KOTA YAKINLIĞINA GÖRE SIRALI YEREL DAĞITIM):
  //     - Çok partili ittifak yoksa makro SPFA sonuçlarını doğrudan kullan.
  //     - Çok partili ittifak aktifse ittifakların boş kontenjanı olan iller
  //       2 MV -> 3 MV -> Diğerleri katmanları içinde ittifak kota yakınlığına
  //       göre yüksekten küçüğe tek tek gezilir; sırası gelen ilde diğer illere
  //       bakılmadan o ittifak içinde o ildeki kotaya en yakın partiye vekil verilir.
  // =====================================================================
  const allAssignments = [];

  if (!isAlliancePoolActive) {
    // İttifak havuzu kapalı: makro SPFA zaten tekil partiler üzerinde 2 MV -> 3 MV -> Diğerleri önceliğiyle optimal sonucu buldu
    for (const prov of provincesList) {
      const pInfo = byProvinceEntity[prov.id];
      const pp = byProvinceParty[prov.id];
      const tier = getMilliBakiyeDistributionTier(prov.mv);
      for (const rec of pInfo.mbEntityRecords) {
        const pid = rec.eid;
        pp.s3Final[pid] += 1;
        const outRec = {
          partyId: pid,
          allianceId: null,
          allianceName: null,
          usedAllianceSlot: false,
          provId: prov.id,
          plate: prov.plate,
          provName: prov.name,
          provMv: prov.mv,
          priorityTier: rec.priorityTier !== undefined ? rec.priorityTier : tier,
          remVote: rec.remVote,
          quota: rec.quota,
          proximity: rec.proximity,
          allianceRemVote: null,
          allianceProximity: null,
          allianceProximityRaw: null,
          isOverflow: rec.isOverflow,
          assignOrder: allAssignments.length + 1,
        };
        pp.mbAssignments.push(outRec);
        allAssignments.push(outRec);
      }
    }
  } else {
    const remainingPartyMB = Object.fromEntries(eligibleIds.map((pid) => [pid, partyMBNeed[pid] || 0]));
    const provRemainingOpen = Object.fromEntries(
      provincesList.map((prov) => [prov.id, byProvinceParty[prov.id].finalOpenSeats || 0])
    );

    // Sırası gelen ilde diğer illere bakmadan aday partiler arasından o ildeki kotaya en yakın olanı seç
    const pickLocalBestParty = (prov, candidateIds) => {
      const pInfo = byProvinceEntity[prov.id];
      const pp = byProvinceParty[prov.id];
      let bestPid = null;
      let bestProx = -1;
      let bestTie = -1;
      let bestAbs = -1;
      let bestRemVote = 0;

      for (const pid of candidateIds) {
        const curSeats = (pp.dCur[pid] || 0) + (pp.s3Final[pid] || 0);
        const absV = pInfo.partyAbsVotes[pid] || 0;
        const remVote = pInfo.quota > 1e-9 ? Math.max(0, absV - curSeats * pInfo.quota) : 0;
        const prox = pInfo.quota > 1e-9 ? Math.min(0.999999, remVote / pInfo.quota) : 0;
        const dhondtTie = pInfo.quota > 1e-9 ? absV / ((curSeats + 1) * pInfo.quota) : 0;

        if (
          bestPid === null ||
          prox > bestProx + 1e-9 ||
          (Math.abs(prox - bestProx) <= 1e-9 &&
            (dhondtTie > bestTie + 1e-9 ||
              (Math.abs(dhondtTie - bestTie) <= 1e-9 && absV > bestAbs)))
        ) {
          bestPid = pid;
          bestProx = prox;
          bestTie = dhondtTie;
          bestAbs = absV;
          bestRemVote = remVote;
        }
      }

      return bestPid ? { pid: bestPid, remVote: bestRemVote, proximity: bestProx } : null;
    };

    const recordAssignment = (prov, tier, pick, usedAllianceSlot) => {
      const pInfo = byProvinceEntity[prov.id];
      const pp = byProvinceParty[prov.id];
      const pid = pick.pid;
      const ent = partyToEntity[pid];
      const isMultiAll = Boolean(ent && ent.type === 'alliance' && ent.members.length > 1);
      const isOverflow = (pp.s3Final[pid] || 0) > 0;

      pp.s3Final[pid] += 1;
      remainingPartyMB[pid] -= 1;
      provRemainingOpen[prov.id] -= 1;

      const outRec = {
        partyId: pid,
        allianceId: isMultiAll ? ent.id : null,
        allianceName: isMultiAll ? ent.name : null,
        usedAllianceSlot: Boolean(usedAllianceSlot && isMultiAll),
        provId: prov.id,
        plate: prov.plate,
        provName: prov.name,
        provMv: prov.mv,
        priorityTier: tier,
        remVote: pick.remVote,
        quota: pInfo.quota || 0,
        proximity: pick.proximity,
        allianceRemVote: isMultiAll
          ? (pp.allianceRemainderVotes[ent.id] ?? (pInfo.remainderVotes[ent.id] || 0))
          : null,
        allianceProximity: isMultiAll
          ? (pp.allianceQuotaProximity[ent.id] ?? (pInfo.quotaProximity[ent.id] || 0))
          : null,
        allianceProximityRaw: isMultiAll
          ? (pp.allianceQuotaProximityRaw[ent.id] ?? (pInfo.quotaProximity[ent.id] || 0))
          : null,
        isOverflow,
        assignOrder: allAssignments.length + 1,
      };
      pp.mbAssignments.push(outRec);
      allAssignments.push(outRec);
    };

    // 1. GEÇİŞ: Her birimin (ittifak veya tekil parti) kendi boş bakiye kontenjanlarını
    //           2 MV -> 3 MV -> Diğerleri ve ittifak kota yakınlığı (yüksekten küçüğe) sırasıyla gez
    const slotTasks = [];
    for (const prov of provincesList) {
      const pInfo = byProvinceEntity[prov.id];
      const pp = byProvinceParty[prov.id];
      const tier = getMilliBakiyeDistributionTier(prov.mv);
      for (const ent of entityList) {
        const cap = pp.entityOpenSlots[ent.id] || 0;
        if (cap <= 0) continue;
        const isMultiAll = ent.type === 'alliance' && ent.members.length > 1;
        const allProxRaw = isMultiAll
          ? (pp.allianceQuotaProximityRaw[ent.id] ?? (pInfo.quotaProximity[ent.id] || 0))
          : (pInfo.quotaProximity[ent.id] || 0);
        const allRem = isMultiAll
          ? (pp.allianceRemainderVotes[ent.id] ?? (pInfo.remainderVotes[ent.id] || 0))
          : (pInfo.remainderVotes[ent.id] || 0);

        slotTasks.push({
          tier,
          allProxRaw,
          allRem,
          prov,
          ent,
          cap,
        });
      }
    }

    slotTasks.sort(
      (a, b) =>
        (a.tier - b.tier) ||
        (Math.abs(b.allProxRaw - a.allProxRaw) > 1e-9 ? b.allProxRaw - a.allProxRaw : 0) ||
        (b.allRem - a.allRem) ||
        (a.prov.id - b.prov.id)
    );

    for (const task of slotTasks) {
      const { prov, ent, cap, tier } = task;
      for (let slotIdx = 0; slotIdx < cap; slotIdx++) {
        if ((provRemainingOpen[prov.id] || 0) <= 0) break;
        const candidates = ent.members.filter((m) => (remainingPartyMB[m] || 0) > 0);
        if (candidates.length === 0) break;
        const pick = pickLocalBestParty(prov, candidates);
        if (!pick) break;
        recordAssignment(prov, tier, pick, true);
      }
    }

    // 2. GEÇİŞ (Yedek): Ekstrem overhang durumlarında hâlâ açık koltuk ve kalan parti hakkı varsa
    for (let tier = 0; tier <= 2; tier++) {
      const openInTier = provincesList.filter(
        (prov) => (provRemainingOpen[prov.id] || 0) > 0 && getMilliBakiyeDistributionTier(prov.mv) === tier
      );
      if (openInTier.length === 0) continue;

      for (const prov of openInTier) {
        while ((provRemainingOpen[prov.id] || 0) > 0) {
          const candidates = eligibleIds.filter((pid) => (remainingPartyMB[pid] || 0) > 0);
          if (candidates.length === 0) break;
          const pick = pickLocalBestParty(prov, candidates);
          if (!pick) break;
          recordAssignment(prov, tier, pick, false);
        }
      }
    }
  }

  // =====================================================================
  // 5. AŞAMA: Nihai Parti ve İl Sonuçlarını Paketle
  // =====================================================================
  const seatsTotal = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const stage1RawSeatsByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const stage1SeatsByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const deductedSeatsByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const nationalRemainderSeats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const byProvince = {};

  for (const prov of provincesList) {
    const pInfo = byProvinceEntity[prov.id];
    const pp = byProvinceParty[prov.id];
    const seats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));

    for (const pid of eligibleIds) {
      seats[pid] = (pp.dCur[pid] || 0) + (pp.s3Final[pid] || 0);
      seatsTotal[pid] += seats[pid];
      stage1RawSeatsByParty[pid] += pp.dRaw[pid] || 0;
      stage1SeatsByParty[pid] += pp.dCur[pid] || 0;
      deductedSeatsByParty[pid] += pp.dDed[pid] || 0;
      nationalRemainderSeats[pid] += pp.s3Final[pid] || 0;
    }

    // İl bazında çok partili ittifak dökümü (direkt + bakiye kırılımıyla)
    const allianceBreakdown = [];
    for (const ent of entityList) {
      if (ent.type !== 'alliance' || ent.members.length <= 1) continue;
      const memberSeatsObj = {};
      const memberDirectObj = {};
      const memberMBObj = {};
      let totalAllSeats = 0;
      let totalAllDirect = 0;
      let totalAllMB = 0;

      for (const m of ent.members) {
        const md = pp.dCur[m] || 0;
        const mmb = pp.s3Final[m] || 0;
        memberDirectObj[m] = md;
        memberMBObj[m] = mmb;
        memberSeatsObj[m] = md + mmb;
        totalAllDirect += md;
        totalAllMB += mmb;
        totalAllSeats += md + mmb;
      }

      const allianceVotePct = ent.members.reduce((acc, m) => acc + (pInfo.pctObj[m] || 0), 0);
      allianceBreakdown.push({
        id: ent.id,
        name: ent.name,
        color: ent.color,
        votePct: allianceVotePct,
        totalSeats: totalAllSeats,
        stage1Seats: totalAllDirect,
        stage3Seats: totalAllMB,
        macroDirectSeats: pInfo.s1[ent.id] || 0,
        macroOpenSlots: pp.entityOpenSlots[ent.id] || 0,
        deductedSeats: pInfo.ded[ent.id] || 0,
        remVote: pp.allianceRemainderVotes
          ? (pp.allianceRemainderVotes[ent.id] ?? (pInfo.remainderVotes[ent.id] || 0))
          : (pInfo.remainderVotes[ent.id] || 0),
        quotaProximity: pp.allianceQuotaProximity
          ? (pp.allianceQuotaProximity[ent.id] ?? (pInfo.quotaProximity[ent.id] || 0))
          : (pInfo.quotaProximity[ent.id] || 0),
        memberSeats: memberSeatsObj,
        memberDirectSeats: memberDirectObj,
        memberMBSeats: memberMBObj,
        members: ent.members,
      });
    }

    const totalDirectInProv = eligibleIds.reduce((acc, pid) => acc + (pp.dCur[pid] || 0), 0);

    byProvince[prov.id] = {
      seats,
      stage1RawSeats: pp.dRaw,
      stage1Seats: pp.dCur,
      deductedSeats: pp.dDed,
      stage3Seats: pp.s3Final,
      lockedPartyId: pp.lockedPartyId,
      gotFirstPlaceGuarantee: pInfo.gotFirstPlaceGuarantee,
      assignedCount: totalDirectInProv,
      openSeats: pp.finalOpenSeats,
      quota: pInfo.quota,
      absVotes: pInfo.partyAbsVotes,
      remainderVotes: pp.remainderVotes,
      quotaProximity: pp.quotaProximity,
      mbAssignments: pp.mbAssignments,
      mbDeductionRecords: pInfo.deductionRecords,
      allianceBreakdown,
    };
  }

  const getPrimaryProx = (rec) =>
    rec.allianceProximity !== null && rec.allianceProximity !== undefined
      ? rec.allianceProximity
      : rec.proximity;

  const getPrimaryProxRaw = (rec) =>
    rec.allianceProximityRaw !== null && rec.allianceProximityRaw !== undefined
      ? rec.allianceProximityRaw
      : getPrimaryProx(rec);

  allAssignments.sort(
    (a, b) =>
      ((a.priorityTier ?? 2) - (b.priorityTier ?? 2)) ||
      (Math.abs(getPrimaryProxRaw(b) - getPrimaryProxRaw(a)) > 1e-9
        ? getPrimaryProxRaw(b) - getPrimaryProxRaw(a)
        : 0) ||
      ((a.assignOrder ?? 0) - (b.assignOrder ?? 0)) ||
      (b.proximity - a.proximity) ||
      (b.remVote - a.remVote)
  );
  rawDeductions.sort(
    (a, b) =>
      ((a.priorityTier ?? 2) - (b.priorityTier ?? 2)) ||
      (a.lastSeatMargin - b.lastSeatMargin) ||
      (a.absVote - b.absVote)
  );

  const avgProximityPct =
    allAssignments.length > 0
      ? (allAssignments.reduce((acc, a) => acc + getPrimaryProx(a), 0) / allAssignments.length) * 100
      : 0;
  const avgPartyProximityPct =
    allAssignments.length > 0
      ? (allAssignments.reduce((acc, a) => acc + a.proximity, 0) / allAssignments.length) * 100
      : 0;

  const nationalCutoffQuotient = awardLog.length > 0 ? awardLog[awardLog.length - 1].quotient : 0;

  return {
    seatsTotal,
    nationalTargetSeats,
    stage1RawSeatsByParty,
    stage1SeatsByParty,
    deductedSeatsByParty,
    deductedTotalSeats,
    nationalRemainderSeats,
    overhangByParty,
    overhangCutByParty,
    totalOverhang,
    entityOverhang,
    isAlliancePoolActive,
    stage1TotalSeats,
    nationalRemainderPool,
    nationalQuota: nationalCutoffQuotient,
    byProvince,
    allAssignments,
    mbDeductions: rawDeductions,
    avgProximityPct,
    avgPartyProximityPct,
  };
}

function computeDHondt(votesObj, seatCount, eligibleIds) {
  const seats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  for (let s = 0; s < seatCount; s++) {
    let bestParty = null;
    let bestQuotient = -1;
    for (const pid of eligibleIds) {
      const v = votesObj[pid] || 0;
      const q = v / (seats[pid] + 1);
      if (q > bestQuotient) {
        bestQuotient = q;
        bestParty = pid;
      }
    }
    if (bestParty) seats[bestParty]++;
  }
  return seats;
}

function computeDHondtWithAlliances(votesObj, seatCount, eligibleIds, entities) {
  const seats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const allianceBreakdown = [];

  const hasMulti = entities && entities.some((e) => e.type === 'alliance' && e.members.length > 1);
  if (!hasMulti) {
    return { seats: computeDHondt(votesObj, seatCount, eligibleIds), allianceBreakdown };
  }

  const entityVotes = {};
  const entitySeats = {};
  for (const ent of entities) {
    entityVotes[ent.id] = ent.members.reduce((acc, m) => acc + (votesObj[m] || 0), 0);
    entitySeats[ent.id] = 0;
  }

  // 1. Aşama: Birimler arasında D'Hondt
  for (let s = 0; s < seatCount; s++) {
    let bestId = null;
    let bestQ = -1;
    for (const ent of entities) {
      const v = entityVotes[ent.id] || 0;
      const q = v / (entitySeats[ent.id] + 1);
      if (q > bestQ + 1e-9 || (Math.abs(q - bestQ) <= 1e-9 && bestId && v > (entityVotes[bestId] || 0))) {
        bestQ = q;
        bestId = ent.id;
      }
    }
    if (bestId) entitySeats[bestId]++;
  }

  // 2. Aşama: İttifak içi D'Hondt
  for (const ent of entities) {
    const eTotal = entitySeats[ent.id] || 0;
    if (ent.type === 'party') {
      seats[ent.id] = eTotal;
    } else {
      const inner = distributeAllianceSeatsOrdered(votesObj, eTotal, ent.members);
      for (const m of ent.members) {
        seats[m] = inner.seats[m] || 0;
      }
      allianceBreakdown.push({
        id: ent.id,
        name: ent.name,
        color: ent.color,
        votePct: entityVotes[ent.id],
        totalSeats: eTotal,
        stage1Seats: eTotal,
        stage3Seats: 0,
        deductedSeats: 0,
        memberSeats: inner.seats,
        members: ent.members,
      });
    }
  }

  return { seats, allianceBreakdown };
}

function computeBaselineSeats(thresholdEnabled, seatSystem = 'dhondt', alliances = [], allianceMode = 'allianceSeats') {
  const baseNational = Object.fromEntries(PARTIES.map((p) => [p.id, p.base]));
  const entityCtx = buildElectionEntities(baseNational, thresholdEnabled, alliances, allianceMode);
  const eligible = entityCtx.eligibleIds;
  const entities = entityCtx.entities;

  if (seatSystem === 'milliBakiye') {
    return computeMilliBakiye(PROVINCES, (prov) => prov.base, eligible, entities).seatsTotal;
  }

  const totals = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  for (const prov of PROVINCES) {
    const { seats: s } = computeDHondtWithAlliances(prov.base, prov.mv, eligible, entities);
    for (const pid of Object.keys(s)) totals[pid] += s[pid];
  }
  return totals;
}

/*************************************************************************
 * 6. KAYIP-PAYLAŞIM SWING, OY DAĞITIM GRUPLARI VE ANA SİMÜLASYON MOTORU
 *    (2 AŞAMALI HİYERARŞİK KAYIP-PAYLAŞIM + DİRİCHLET + IPF + İTTİFAK)
 *************************************************************************/

/**
 * Kayıp-Paylaşım Swing Prosedürü (Loss-Redistribution Swing):
 * - Baz oyuna göre düşenler (target < base):
 *     oran r_k = target_k / base_k; ilde yeni oy = provBase_k * r_k
 *     ilde düşen oy = provBase_k - yeni_oy (toplamı: il düşüş havuzu L_i)
 * - Baz oyuna göre sabit kalanlar (target == base):
 *     ilde yeni oy = provBase_k
 * - Baz oyuna göre artanlar (target > base):
 *     ülke geneli toplam artış G = sum(target_k - base_k) (= toplam düşüş D)
 *     artan k'nın payı s_k = (target_k - base_k) / G
 *     ilde yeni oy = provBase_k + L_i * s_k
 */
function applyLossRedistributionSwing(keys, nationalBase, nationalTarget, provBase) {
  let totalDropNat = 0;
  let totalGainNat = 0;
  const diffs = {};
  const ratios = {};

  for (const k of keys) {
    const b = Math.max(0, Number(nationalBase[k]) || 0);
    const t = Math.max(0, Number(nationalTarget[k]) || 0);
    const d = t - b;
    diffs[k] = d;
    if (d < -1e-9) {
      totalDropNat += -d;
      ratios[k] = b > 1e-9 ? t / b : 0;
    } else if (d > 1e-9) {
      totalGainNat += d;
      ratios[k] = 1;
    } else {
      ratios[k] = 1;
    }
  }

  const proj = {};
  let provDropPool = 0;

  // 1) Düşenleri kendi oranıyla (target/base) düşür ve ilin toplam düşüş havuzunu (L_i) topla
  for (const k of keys) {
    const pb = Math.max(0, Number(provBase[k]) || 0);
    if (diffs[k] < -1e-9) {
      const nv = pb * ratios[k];
      proj[k] = nv;
      provDropPool += pb - nv;
    } else {
      proj[k] = pb;
    }
  }

  // 2) Artanlara, ilde düşen toplam oyun (L_i) kendi ulusal artış payı (Δ_k / G) kadarını ekle
  const gainDenom = totalGainNat > 1e-9 ? totalGainNat : totalDropNat;
  if (gainDenom > 1e-9 && provDropPool > 1e-9) {
    for (const k of keys) {
      if (diffs[k] > 1e-9) {
        const share = diffs[k] / gainDenom;
        proj[k] += provDropPool * share;
      }
    }
  }

  // Kayan nokta sapmasına karşı satır toplamını provBase toplamına hizala
  const baseSum = keys.reduce((acc, k) => acc + Math.max(0, Number(provBase[k]) || 0), 0);
  const outSum = keys.reduce((acc, k) => acc + (proj[k] || 0), 0);
  if (baseSum > 1e-9 && outSum > 1e-9 && Math.abs(outSum - baseSum) > 1e-7) {
    const sc = baseSum / outSum;
    for (const k of keys) proj[k] *= sc;
  }

  return { proj, provDropPool, totalDropNat, totalGainNat };
}

function buildVoteGroups(voteGroupsInput, sampledNational) {
  const memberToVoteGroup = {};
  const customGroups = [];
  const allGroups = [];

  for (const grp of voteGroupsInput || []) {
    const cleanMembers = [];
    for (const pid of grp.members || []) {
      if (PARTY_MAP[pid] && !memberToVoteGroup[pid]) {
        cleanMembers.push(pid);
        memberToVoteGroup[pid] = grp.id;
      }
    }
    if (cleanMembers.length > 0) {
      const base = cleanMembers.reduce((acc, pid) => acc + (PARTY_MAP[pid].base || 0), 0);
      const target = cleanMembers.reduce((acc, pid) => acc + (sampledNational[pid] || 0), 0);
      const gObj = {
        id: grp.id,
        name: grp.name,
        color: grp.color,
        members: cleanMembers,
        isCustom: true,
        isMulti: cleanMembers.length > 1,
        base,
        target,
        diff: target - base,
        ratio: base > 0.01 ? target / base : 1,
      };
      customGroups.push(gObj);
      allGroups.push(gObj);
    }
  }

  // Grupsuz partiler tek başına 1 üyeli grup olarak hareket eder
  for (const p of PARTIES) {
    if (!memberToVoteGroup[p.id]) {
      const base = p.base || 0;
      const target = sampledNational[p.id] || 0;
      allGroups.push({
        id: `sg_${p.id}`,
        name: p.short,
        color: p.color,
        members: [p.id],
        isCustom: false,
        isMulti: false,
        base,
        target,
        diff: target - base,
        ratio: base > 0.01 ? target / base : 1,
      });
    }
  }

  const hasMultiMemberVoteGroup = allGroups.some((g) => g.isMulti);
  return {
    allGroups,
    customGroups,
    memberToVoteGroup,
    hasMultiMemberVoteGroup,
  };
}


/*************************************************************************
 * 6B. İLÇE SİMÜLASYON MOTORU (DEMO · TOKAT)
 *     - İllerin tamamı hesaplandıktan sonra çalışır.
 *     - İl bazlı prosedürün birebir aynısını uygular:
 *       (1) Kayıp-Paylaşım Swing (veya 2 aşamalı Oy Dağıtım Grupları)
 *       (2) İlçe Bazlı Dirichlet Belirsizlik (0-100)
 *       (3) İlçe sonuçlarını il sonucuna uyumlamak için IPF (RAS) dengeleme
 *************************************************************************/
function getProvinceDistrictsDataMap() {
  if (typeof PROVINCE_DISTRICTS_DATA !== 'undefined' && PROVINCE_DISTRICTS_DATA) {
    return PROVINCE_DISTRICTS_DATA;
  }
  if (typeof window !== 'undefined' && window.PROVINCE_DISTRICTS_DATA) {
    return window.PROVINCE_DISTRICTS_DATA;
  }
  return null;
}

function computeDistrictSimulation(provId, provSimVotes, voteGroupCtx, districtUncertainty, simSeed) {
  const allDistData = getProvinceDistrictsDataMap();
  if (!allDistData || !allDistData[provId]) {
    return null;
  }

  const demoCfg = allDistData[provId];
  const districts = demoCfg.districts || [];
  if (districts.length === 0) return null;

  const provObj = PROVINCE_MAP[provId];
  const provBase = provObj.base;
  const allPartyIds = PARTIES.map((p) => p.id);

  let rawDistrictMatrix = {};
  let ipfIterations = 0;
  let ipfStage1Iterations = 0;
  let ipfStage2Iterations = 0;
  let ipfMaxErrPct = 0;
  const groupBaseByDist = {};
  const distDropPoolByDist = {};
  let groupSimByDist = null;

  // Hızlı kısa yol: Yer tutucu (tüm ilçeleri il bazına eşit) illerde ilçe belirsizliği 0 ise
  // her ilçe tam olarak il simülasyon sonucunu taşır (80 il için <1 ms performans).
  const isUniformPlaceholderFastPath = Boolean(demoCfg.isPlaceholder) && districtUncertainty === 0;

  if (isUniformPlaceholderFastPath) {
    for (const dist of districts) {
      rawDistrictMatrix[dist.id] = { ...provSimVotes };
      distDropPoolByDist[dist.id] = 0;
    }
  } else {
    // İlçeler için illerden bağımsız deterministik tohumlu PRNG
    const distSeed = ((simSeed >>> 0) ^ Math.imul(provId + 17, 2654435761)) >>> 0;
    const distRng = createMulberry32(distSeed);

    if (!voteGroupCtx || !voteGroupCtx.hasMultiMemberVoteGroup) {
      // 1) Tek aşamalı Kayıp-Paylaşım Swing (İl Bazı -> İl Simülasyon Hedefi) + İlçe Dirichlet
      for (const dist of districts) {
        const { proj, provDropPool } = applyLossRedistributionSwing(
          allPartyIds,
          provBase,
          provSimVotes,
          dist.base
        );
        distDropPoolByDist[dist.id] = provDropPool;
        rawDistrictMatrix[dist.id] =
          districtUncertainty > 0
            ? sampleDirichletFromPct(proj, districtUncertainty, distRng)
            : proj;
      }

      // 2) İlçe sonuçlarını il sonucuna tam uyumlamak için IPF (RAS) dengeleme
      const ipfOut = applyIPFMatrixForRegions(
        rawDistrictMatrix,
        districts,
        allPartyIds,
        provSimVotes,
        null,
        35,
        0.002
      );
      rawDistrictMatrix = ipfOut.result;
      ipfIterations = ipfOut.iterations;
      ipfStage1Iterations = ipfOut.iterations;
      ipfMaxErrPct = ipfOut.maxErrPct;
    } else {
      // 2 Aşamalı Hiyerarşik Kayıp-Paylaşım Oy Dağıtımı (Gruplar Arası -> Grup İçi) + IPF
      const allGroups = voteGroupCtx.allGroups;
      const allGroupIds = allGroups.map((g) => g.id);

      const groupProvBase = {};
      const groupProvTarget = {};
      for (const g of allGroups) {
        groupProvBase[g.id] = g.members.reduce((acc, pid) => acc + (provBase[pid] || 0), 0);
        groupProvTarget[g.id] = g.members.reduce((acc, pid) => acc + (provSimVotes[pid] || 0), 0);
      }

      // AŞAMA 1: Gruplar arası Kayıp-Paylaşım Swing + İlçe Dirichlet + IPF (il grup sonucuna uyum)
      let groupMatrix = {};
      for (const dist of districts) {
        const gBase = {};
        for (const g of allGroups) {
          gBase[g.id] = g.members.reduce((acc, pid) => acc + (dist.base[pid] || 0), 0);
        }

        const { proj: gProj, provDropPool } = applyLossRedistributionSwing(
          allGroupIds,
          groupProvBase,
          groupProvTarget,
          gBase
        );

        groupBaseByDist[dist.id] = gBase;
        distDropPoolByDist[dist.id] = provDropPool;
        groupMatrix[dist.id] =
          districtUncertainty > 0
            ? sampleDirichletFromKeys(gProj, allGroupIds, districtUncertainty, distRng)
            : gProj;
      }

      const gIpf = applyIPFMatrixForRegions(
        groupMatrix,
        districts,
        allGroupIds,
        groupProvTarget,
        null,
        35,
        0.002
      );
      groupMatrix = gIpf.result;
      ipfStage1Iterations = gIpf.iterations;
      ipfMaxErrPct = Math.max(ipfMaxErrPct, gIpf.maxErrPct);
      groupSimByDist = groupMatrix;

      // AŞAMA 2: Grup içi Kayıp-Paylaşım Swing + İlçe Dirichlet + IPF (ilçe grup toplamı sabit, il parti toplamı kilitli)
      for (const dist of districts) {
        rawDistrictMatrix[dist.id] = {};
      }

      for (const g of allGroups) {
        if (g.members.length === 1) {
          const pid = g.members[0];
          for (const dist of districts) {
            rawDistrictMatrix[dist.id][pid] = groupMatrix[dist.id][g.id] || 0;
          }
        } else {
          let subMatrix = {};
          const rowTotalsByDist = {};
          const gProvBaseVal = groupProvBase[g.id] || 0;
          const gProvTargetVal = groupProvTarget[g.id] || 0;

          const inBaseProv = {};
          const inTargetProv = {};
          for (const pid of g.members) {
            inBaseProv[pid] = gProvBaseVal > 1e-9 ? ((provBase[pid] || 0) / gProvBaseVal) * 100 : (100 / g.members.length);
            inTargetProv[pid] = gProvTargetVal > 1e-9 ? ((provSimVotes[pid] || 0) / gProvTargetVal) * 100 : 0;
          }

          for (const dist of districts) {
            const G_dg = groupMatrix[dist.id][g.id] || 0;
            const b_dg = groupBaseByDist[dist.id][g.id] || 0;
            rowTotalsByDist[dist.id] = G_dg;

            if (G_dg <= 1e-9 || gProvTargetVal <= 1e-9) {
              subMatrix[dist.id] = Object.fromEntries(g.members.map((pid) => [pid, 0]));
              continue;
            }

            const inDistBase = {};
            for (const pid of g.members) {
              inDistBase[pid] = b_dg > 1e-9 ? ((dist.base[pid] || 0) / b_dg) * 100 : inBaseProv[pid];
            }

            let inGroupPct =
              gProvBaseVal <= 1e-9
                ? { ...inTargetProv }
                : applyLossRedistributionSwing(g.members, inBaseProv, inTargetProv, inDistBase).proj;

            if (districtUncertainty > 0) {
              inGroupPct = sampleDirichletFromKeys(inGroupPct, g.members, districtUncertainty, distRng);
            }

            subMatrix[dist.id] = {};
            for (const pid of g.members) {
              subMatrix[dist.id][pid] = G_dg * ((inGroupPct[pid] || 0) / 100);
            }
          }

          if (gProvTargetVal > 1e-9) {
            const subIpf = applyIPFMatrixForRegions(
              subMatrix,
              districts,
              g.members,
              provSimVotes,
              rowTotalsByDist,
              35,
              0.002
            );
            subMatrix = subIpf.result;
            ipfStage2Iterations = Math.max(ipfStage2Iterations, subIpf.iterations);
            ipfMaxErrPct = Math.max(ipfMaxErrPct, subIpf.maxErrPct);
          }

          for (const dist of districts) {
            for (const pid of g.members) {
              rawDistrictMatrix[dist.id][pid] = subMatrix[dist.id][pid] || 0;
            }
          }
        }
      }

      ipfIterations = ipfStage1Iterations + ipfStage2Iterations;
    }
  }

  // İlçe bazlı kazananlar, değişimler ve ağırlıklı il doğrulaması
  const districtResults = {};
  const districtWinnersCount = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const weightedVoteSums = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const flippedDistricts = [];
  let totalVotes = 0;

  for (const dist of districts) {
    const simVotes = rawDistrictMatrix[dist.id];
    totalVotes += dist.votes;
    for (const p of PARTIES) {
      weightedVoteSums[p.id] += ((simVotes[p.id] || 0) / 100) * dist.votes;
    }

    const ranked = PARTIES.map((p) => ({
      id: p.id,
      val: simVotes[p.id] || 0,
      base: dist.base[p.id] || 0,
      diff: (simVotes[p.id] || 0) - (dist.base[p.id] || 0),
    })).sort((a, b) => b.val - a.val);

    const baseRanked = PARTIES.map((p) => ({
      id: p.id,
      val: dist.base[p.id] || 0,
    })).sort((a, b) => b.val - a.val);

    const winnerId = ranked[0].id;
    const baseWinnerId = baseRanked[0].id;
    const flipped = winnerId !== baseWinnerId;

    districtWinnersCount[winnerId] = (districtWinnersCount[winnerId] || 0) + 1;
    if (flipped) flippedDistricts.push(dist.id);

    const voteGroupBreakdown = [];
    if (voteGroupCtx && voteGroupCtx.hasMultiMemberVoteGroup && groupSimByDist) {
      for (const g of voteGroupCtx.customGroups) {
        if (!g.isMulti) continue;
        const basePct = groupBaseByDist[dist.id] ? (groupBaseByDist[dist.id][g.id] || 0) : 0;
        const simPct = groupSimByDist ? (groupSimByDist[dist.id][g.id] || 0) : 0;
        voteGroupBreakdown.push({
          id: g.id,
          name: g.name,
          color: g.color,
          basePct,
          simPct,
          diffPct: simPct - basePct,
        });
      }
    }

    districtResults[dist.id] = {
      district: dist,
      simVotes,
      ranked,
      winnerId,
      baseWinnerId,
      flipped,
      dropPool: distDropPoolByDist[dist.id] || 0,
      voteGroupBreakdown,
    };
  }

  const weightedProvinceCheck = {};
  for (const p of PARTIES) {
    weightedProvinceCheck[p.id] = totalVotes > 0 ? (weightedVoteSums[p.id] / totalVotes) * 100 : 0;
  }

  return {
    provId,
    provName: demoCfg.provName || provObj.name,
    isPlaceholder: Boolean(demoCfg.isPlaceholder),
    dataSource: demoCfg.dataSource || (demoCfg.isPlaceholder ? 'placeholder' : '2023'),
    viewBox: demoCfg.viewBox,
    defaultDistrictId: demoCfg.defaultDistrictId,
    districts,
    districtResults,
    districtWinnersCount,
    flippedDistricts,
    totalVotes,
    weightedProvinceCheck,
    provTargetVotes: provSimVotes,
    districtUncertainty,
    ipfIterations,
    ipfStage1Iterations,
    ipfStage2Iterations,
    ipfMaxErrPct,
    hasMultiMemberVoteGroup: Boolean(voteGroupCtx && voteGroupCtx.hasMultiMemberVoteGroup),
  };
}

function runSimulation() {
  const t0 = performance.now();

  // 1. Hedef oyları topla ve normalize et
  const totalTarget = PARTIES.reduce((acc, p) => acc + Math.max(0, Number(state.targetVotes[p.id]) || 0), 0);
  const normTarget = {};
  for (const p of PARTIES) {
    const raw = Math.max(0, Number(state.targetVotes[p.id]) || 0);
    normTarget[p.id] = totalTarget > 0 ? (raw / totalTarget) * 100 : p.base;
  }

  // 2. Stokastik Dirichlet Ulusal Örnekleme
  const isStochastic = state.uncertaintyNational > 0 || state.uncertaintyProvince > 0 || state.uncertaintyDistrict > 0;
  const rng = createMulberry32(state.simSeed);
  const sampledNational =
    state.uncertaintyNational > 0
      ? sampleDirichletFromPct(normTarget, state.uncertaintyNational, rng, true)
      : { ...normTarget };

  // Parti bazında ulusal artış/azalış meta bilgileri
  const partyMeta = {};
  const nationalBaseByParty = {};
  let totalNationalDrop = 0;
  let totalNationalGain = 0;
  for (const p of PARTIES) {
    nationalBaseByParty[p.id] = p.base;
    const diff = sampledNational[p.id] - p.base;
    const ratio = p.base > 1e-9 ? sampledNational[p.id] / p.base : 1;
    if (diff < -1e-9) totalNationalDrop += -diff;
    if (diff > 1e-9) totalNationalGain += diff;
    partyMeta[p.id] = { base: p.base, target: sampledNational[p.id], diff, ratio, gainShare: 0 };
  }
  const natGainDenom = totalNationalGain > 1e-9 ? totalNationalGain : totalNationalDrop;
  if (natGainDenom > 1e-9) {
    for (const p of PARTIES) {
      if (partyMeta[p.id].diff > 1e-9) {
        partyMeta[p.id].gainShare = partyMeta[p.id].diff / natGainDenom;
      }
    }
  }

  // 3. Oy Dağıtım Gruplarını Oluştur (Grupsuz partiler tekil grup gibi işlenir)
  const voteGroupCtx = buildVoteGroups(state.voteGroups, sampledNational);
  const allPartyIds = PARTIES.map((p) => p.id);

  let rawProvinceMatrix = {};
  let ipfApplied = false;
  let ipfIterations = 0;
  let ipfMaxErrPct = 0;
  let ipfStage1Iterations = 0;
  let ipfStage2Iterations = 0;
  const groupBaseByProv = {};
  const provDropPoolByProv = {};
  const groupInternalDropByProv = {};
  let groupSimByProv = null;

  if (!voteGroupCtx.hasMultiMemberVoteGroup) {
    // Tek aşamalı Kayıp-Paylaşım Swing + il bazlı Dirichlet + IPF
    for (const prov of PROVINCES) {
      const { proj, provDropPool } = applyLossRedistributionSwing(
        allPartyIds,
        nationalBaseByParty,
        sampledNational,
        prov.base
      );
      provDropPoolByProv[prov.id] = provDropPool;
      rawProvinceMatrix[prov.id] =
        state.uncertaintyProvince > 0
          ? sampleDirichletFromPct(proj, state.uncertaintyProvince, rng)
          : proj;
    }

    if (state.ipfEnabled) {
      const ipfOut = applyIPF(rawProvinceMatrix, sampledNational, 45, 0.002);
      rawProvinceMatrix = ipfOut.result;
      ipfApplied = true;
      ipfIterations = ipfOut.iterations;
      ipfStage1Iterations = ipfOut.iterations;
      ipfMaxErrPct = ipfOut.maxErrPct;
    }
  } else {
    // =====================================================================
    // 2 AŞAMALI HİYERARŞİK KAYIP-PAYLAŞIM OY DAĞITIMI (GRUPLAR ARASI -> GRUP İÇİ)
    // =====================================================================
    const allGroups = voteGroupCtx.allGroups;
    const allGroupIds = allGroups.map((g) => g.id);
    const groupBaseNational = Object.fromEntries(allGroups.map((g) => [g.id, g.base]));
    const groupTargetNational = Object.fromEntries(allGroups.map((g) => [g.id, g.target]));

    // AŞAMA 1: Önce gruplar kendi aralarında Kayıp-Paylaşım Swing ile hesaplanır
    let groupMatrix = {};
    for (const prov of PROVINCES) {
      const gBase = {};
      for (const g of allGroups) {
        gBase[g.id] = g.members.reduce((acc, pid) => acc + (prov.base[pid] || 0), 0);
      }

      const { proj: gProj, provDropPool } = applyLossRedistributionSwing(
        allGroupIds,
        groupBaseNational,
        groupTargetNational,
        gBase
      );

      groupBaseByProv[prov.id] = gBase;
      provDropPoolByProv[prov.id] = provDropPool;
      groupInternalDropByProv[prov.id] = {};
      groupMatrix[prov.id] =
        state.uncertaintyProvince > 0
          ? sampleDirichletFromKeys(gProj, allGroupIds, state.uncertaintyProvince, rng)
          : gProj;
    }

    if (state.ipfEnabled) {
      const gIpf = applyIPFMatrix(groupMatrix, allGroupIds, groupTargetNational, null, 45, 0.002);
      groupMatrix = gIpf.result;
      ipfApplied = true;
      ipfStage1Iterations = gIpf.iterations;
      ipfMaxErrPct = Math.max(ipfMaxErrPct, gIpf.maxErrPct);
    }

    groupSimByProv = groupMatrix;

    // AŞAMA 2: Her çok üyeli grubun kendi içinde de Kayıp-Paylaşım Swing uygulanır
    for (const prov of PROVINCES) {
      rawProvinceMatrix[prov.id] = {};
    }

    for (const g of allGroups) {
      if (g.members.length === 1) {
        const pid = g.members[0];
        for (const prov of PROVINCES) {
          rawProvinceMatrix[prov.id][pid] = groupMatrix[prov.id][g.id] || 0;
        }
      } else {
        let subMatrix = {};
        const rowTotalsByProv = {};

        // Grup içi ulusal baz ve hedef payları (%0..100 ölçeğinde)
        const inBaseNat = {};
        const inTargetNat = {};
        for (const pid of g.members) {
          inBaseNat[pid] = g.base > 1e-9 ? (PARTY_MAP[pid].base / g.base) * 100 : (100 / g.members.length);
          inTargetNat[pid] = g.target > 1e-9 ? ((sampledNational[pid] || 0) / g.target) * 100 : 0;
        }

        for (const prov of PROVINCES) {
          const G_ig = groupMatrix[prov.id][g.id] || 0;
          const b_ig = groupBaseByProv[prov.id][g.id] || 0;
          rowTotalsByProv[prov.id] = G_ig;

          if (G_ig <= 1e-9 || g.target <= 1e-9) {
            subMatrix[prov.id] = Object.fromEntries(g.members.map((pid) => [pid, 0]));
            groupInternalDropByProv[prov.id][g.id] = 0;
            continue;
          }

          // Grup içi il baz payları (%0..100 ölçeğinde)
          const inProvBase = {};
          for (const pid of g.members) {
            inProvBase[pid] = b_ig > 1e-9 ? ((prov.base[pid] || 0) / b_ig) * 100 : inBaseNat[pid];
          }

          let inGroupPct;
          let internalDropPct = 0;
          if (g.base <= 1e-9) {
            inGroupPct = { ...inTargetNat };
          } else {
            const swingIn = applyLossRedistributionSwing(g.members, inBaseNat, inTargetNat, inProvBase);
            inGroupPct = swingIn.proj;
            internalDropPct = swingIn.provDropPool;
          }

          // İldeki grup içi kayıp havuzu (puan cinsinden yaklaşık)
          groupInternalDropByProv[prov.id][g.id] = G_ig * (internalDropPct / 100);

          // İl bazlı belirsizlik aktifse grup içi paylaşıma da stokastik varyasyon ekle
          if (state.uncertaintyProvince > 0) {
            inGroupPct = sampleDirichletFromKeys(inGroupPct, g.members, state.uncertaintyProvince, rng);
          }

          // Grup toplamına (G_ig) tam ölçekle
          subMatrix[prov.id] = {};
          for (const pid of g.members) {
            subMatrix[prov.id][pid] = G_ig * ((inGroupPct[pid] || 0) / 100);
          }
        }

        // Grup içi IPF (RAS): Her ilde parti toplamı = G_ig (sabit), ulusal parti toplamı = sampledNational[pid]
        if (state.ipfEnabled && g.target > 1e-9) {
          const subIpf = applyIPFMatrix(subMatrix, g.members, sampledNational, rowTotalsByProv, 45, 0.002);
          subMatrix = subIpf.result;
          ipfStage2Iterations = Math.max(ipfStage2Iterations, subIpf.iterations);
          ipfMaxErrPct = Math.max(ipfMaxErrPct, subIpf.maxErrPct);
        }

        for (const prov of PROVINCES) {
          for (const pid of g.members) {
            rawProvinceMatrix[prov.id][pid] = subMatrix[prov.id][pid] || 0;
          }
        }
      }
    }

    ipfIterations = ipfStage1Iterations + ipfStage2Iterations;
  }

  // İl bazlı kazananlar, sıralama ve ağırlıklı ulusal toplamlar
  const provinceResults = {};
  const provinceWinnersCount = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const baseWinnersCount = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const weightedVoteSums = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  const flippedProvinces = [];

  for (const prov of PROVINCES) {
    const simVotes = rawProvinceMatrix[prov.id];
    for (const p of PARTIES) {
      weightedVoteSums[p.id] += (simVotes[p.id] / 100) * prov.votes;
    }

    const ranked = PARTIES.map((p) => ({
      id: p.id,
      val: simVotes[p.id] || 0,
      base: prov.base[p.id] || 0,
      diff: (simVotes[p.id] || 0) - (prov.base[p.id] || 0),
    })).sort((a, b) => b.val - a.val);

    const baseRanked = PARTIES.map((p) => ({
      id: p.id,
      val: prov.base[p.id] || 0,
    })).sort((a, b) => b.val - a.val);

    const winnerId = ranked[0].id;
    const baseWinnerId = baseRanked[0].id;
    const flipped = winnerId !== baseWinnerId;

    provinceWinnersCount[winnerId] = (provinceWinnersCount[winnerId] || 0) + 1;
    baseWinnersCount[baseWinnerId] = (baseWinnersCount[baseWinnerId] || 0) + 1;
    if (flipped) flippedProvinces.push(prov.id);

    // Çok partili oy gruplarının il bazlı dökümü (şeffaf kanıt için)
    const voteGroupBreakdown = [];
    if (voteGroupCtx.hasMultiMemberVoteGroup) {
      for (const g of voteGroupCtx.customGroups) {
        if (!g.isMulti) continue;
        const basePct = groupBaseByProv[prov.id] ? (groupBaseByProv[prov.id][g.id] || 0) : 0;
        const simPct = groupSimByProv ? (groupSimByProv[prov.id][g.id] || 0) : 0;
        const memberBase = {};
        const memberSim = {};
        for (const pid of g.members) {
          memberBase[pid] = prov.base[pid] || 0;
          memberSim[pid] = simVotes[pid] || 0;
        }
        voteGroupBreakdown.push({
          id: g.id,
          name: g.name,
          color: g.color,
          members: g.members,
          basePct,
          simPct,
          diffPct: simPct - basePct,
          internalDropPts: groupInternalDropByProv[prov.id] ? (groupInternalDropByProv[prov.id][g.id] || 0) : 0,
          memberBase,
          memberSim,
        });
      }
    }

    provinceResults[prov.id] = {
      province: prov,
      simVotes,
      ranked,
      winnerId,
      baseWinnerId,
      flipped,
      seats: null,
      stage1RawSeats: null,
      stage1Seats: null,
      deductedSeats: null,
      stage3Seats: null,
      lockedPartyId: null,
      gotFirstPlaceGuarantee: false,
      stage1SeatsCount: 0,
      openSeats: 0,
      provQuota: 0,
      mbAbsVotes: null,
      mbRemainderVotes: null,
      mbQuotaProximity: null,
      mbAssignments: [],
      mbDeductionRecords: [],
      provDropPool: provDropPoolByProv[prov.id] || 0,
      allianceBreakdown: [],
      voteGroupBreakdown,
    };
  }

  const weightedNational = {};
  const totalWeightedSum = Object.values(weightedVoteSums).reduce((a, b) => a + b, 0);
  for (const p of PARTIES) {
    weightedNational[p.id] = totalWeightedSum > 0 ? (weightedVoteSums[p.id] / totalWeightedSum) * 100 : 0;
  }

  // 5. İttifak Birimleri ve Baraj Hesabı (Gruplardan bağımsızdır — sadece seçim sistemini belirler)
  const entityCtx = buildElectionEntities(
    weightedNational,
    state.thresholdEnabled,
    state.alliances,
    state.allianceMode
  );
  const activePool = entityCtx.eligibleIds;
  const entities = entityCtx.entities;

  let seatsTotal = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let nationalTargetSeats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let stage1RawSeatsByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let stage1SeatsByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let deductedSeatsByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let deductedTotalSeats = 0;
  let nationalRemainderSeats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let overhangByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let overhangCutByParty = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let totalOverhang = 0;
  let stage1TotalSeats = 600;
  let nationalRemainderPool = 0;
  let nationalQuota = 0;
  let mbAllAssignments = [];
  let mbDeductions = [];
  let mbAvgProximityPct = 0;
  let mbAvgPartyProximityPct = 0;

  if (state.seatSystem === 'milliBakiye') {
    const mb = computeMilliBakiye(
      PROVINCES,
      (prov) => provinceResults[prov.id].simVotes,
      activePool,
      entities
    );
    seatsTotal = mb.seatsTotal;
    nationalTargetSeats = mb.nationalTargetSeats;
    stage1RawSeatsByParty = mb.stage1RawSeatsByParty;
    stage1SeatsByParty = mb.stage1SeatsByParty;
    deductedSeatsByParty = mb.deductedSeatsByParty;
    deductedTotalSeats = mb.deductedTotalSeats;
    nationalRemainderSeats = mb.nationalRemainderSeats;
    overhangByParty = mb.overhangByParty;
    overhangCutByParty = mb.overhangCutByParty;
    totalOverhang = mb.totalOverhang;
    stage1TotalSeats = mb.stage1TotalSeats;
    nationalRemainderPool = mb.nationalRemainderPool;
    nationalQuota = mb.nationalQuota;
    mbAllAssignments = mb.allAssignments;
    mbDeductions = mb.mbDeductions;
    mbAvgProximityPct = mb.avgProximityPct;
    mbAvgPartyProximityPct = mb.avgPartyProximityPct;

    for (const prov of PROVINCES) {
      const res = provinceResults[prov.id];
      const pInfo = mb.byProvince[prov.id];
      res.seats = pInfo.seats;
      res.stage1RawSeats = pInfo.stage1RawSeats;
      res.stage1Seats = pInfo.stage1Seats;
      res.deductedSeats = pInfo.deductedSeats;
      res.stage3Seats = pInfo.stage3Seats;
      res.lockedPartyId = pInfo.lockedPartyId;
      res.gotFirstPlaceGuarantee = pInfo.gotFirstPlaceGuarantee;
      res.stage1SeatsCount = pInfo.assignedCount;
      res.openSeats = pInfo.openSeats;
      res.provQuota = pInfo.quota;
      res.mbAbsVotes = pInfo.absVotes;
      res.mbRemainderVotes = pInfo.remainderVotes;
      res.mbQuotaProximity = pInfo.quotaProximity;
      res.mbAssignments = pInfo.mbAssignments;
      res.mbDeductionRecords = pInfo.mbDeductionRecords;
      res.allianceBreakdown = pInfo.allianceBreakdown || [];
    }
  } else {
    for (const prov of PROVINCES) {
      const res = provinceResults[prov.id];
      const { seats: provSeats, allianceBreakdown } = computeDHondtWithAlliances(
        res.simVotes,
        prov.mv,
        activePool,
        entities
      );
      res.seats = provSeats;
      res.stage1RawSeats = { ...provSeats };
      res.stage1Seats = { ...provSeats };
      res.deductedSeats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
      res.stage3Seats = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
      res.stage1SeatsCount = prov.mv;
      res.openSeats = 0;
      res.provQuota = 0;
      res.allianceBreakdown = allianceBreakdown;
      for (const pid of Object.keys(provSeats)) {
        seatsTotal[pid] += provSeats[pid];
        stage1RawSeatsByParty[pid] += provSeats[pid];
        stage1SeatsByParty[pid] += provSeats[pid];
      }
    }
  }

  // Aktif ittifakların toplam ulusal oy ve sandalye özetleri
  const allianceStats = entityCtx.validAlliances.map((all) => {
    const totalSeats = all.members.reduce((acc, m) => acc + (seatsTotal[m] || 0), 0);
    return {
      ...all,
      totalSeats,
    };
  });

  // Aktif oy dağıtım gruplarının ulusal özetleri
  const voteGroupStats = voteGroupCtx.customGroups.map((g) => ({
    ...g,
    simTotalPct: g.members.reduce((acc, m) => acc + (weightedNational[m] || 0), 0),
  }));

  // 6. Tüm Türkiye İlçe Simülasyonu (81 İl · 973 İlçe · İl sonucuna IPF ile uyumlu)
  const districtDemos = {};
  const nationalDistWinners = Object.fromEntries(PARTIES.map((p) => [p.id, 0]));
  let totalDistrictsCount = 0;
  let totalFlippedDistricts = 0;
  let realDataProvincesCount = 0;
  let placeholderProvincesCount = 0;

  const allDistData = getProvinceDistrictsDataMap();
  if (allDistData) {
    for (const provKey of Object.keys(allDistData)) {
      const pidNum = Number(provKey);
      const provRes = provinceResults[pidNum];
      if (provRes) {
        const dSim = computeDistrictSimulation(
          pidNum,
          provRes.simVotes,
          voteGroupCtx,
          state.uncertaintyDistrict,
          state.simSeed
        );
        if (dSim) {
          districtDemos[pidNum] = dSim;
          totalDistrictsCount += dSim.districts.length;
          totalFlippedDistricts += dSim.flippedDistricts.length;
          if (dSim.isPlaceholder) placeholderProvincesCount += 1;
          else realDataProvincesCount += 1;
          for (const p of PARTIES) {
            nationalDistWinners[p.id] += dSim.districtWinnersCount[p.id] || 0;
          }
        }
      }
    }
  }

  const districtSummary = {
    totalDistricts: totalDistrictsCount,
    flippedDistrictsTotal: totalFlippedDistricts,
    winnersCount: nationalDistWinners,
    realDataProvinces: realDataProvincesCount,
    placeholderProvinces: placeholderProvincesCount,
  };

  const elapsedMs = performance.now() - t0;

  return {
    districtDemos,
    districtSummary,
    totalTarget,
    normTarget,
    totalWeightedVotes: totalWeightedSum,
    totalNationalDrop,
    totalNationalGain,
    partyMeta,
    isStochastic,
    sampledNational,
    ipfApplied,
    ipfIterations,
    ipfStage1Iterations,
    ipfStage2Iterations,
    ipfMaxErrPct,
    elapsedMs,
    provinceResults,
    provinceWinnersCount,
    baseWinnersCount,
    flippedProvinces,
    weightedNational,
    seatSystem: state.seatSystem,
    allianceMode: state.allianceMode,
    allianceStats,
    hasMultiMemberAlliance: entityCtx.hasMultiMemberAlliance,
    memberToAlliance: entityCtx.memberToAlliance,
    voteGroupStats,
    hasMultiMemberVoteGroup: voteGroupCtx.hasMultiMemberVoteGroup,
    memberToVoteGroup: voteGroupCtx.memberToVoteGroup,
    seatsTotal,
    nationalTargetSeats,
    stage1RawSeatsByParty,
    stage1SeatsByParty,
    deductedSeatsByParty,
    deductedTotalSeats,
    nationalRemainderSeats,
    overhangByParty,
    overhangCutByParty,
    totalOverhang,
    stage1TotalSeats,
    nationalRemainderPool,
    nationalQuota,
    mbAllAssignments,
    mbDeductions,
    mbAvgProximityPct,
    mbAvgPartyProximityPct,
    eligibleParties: activePool,
  };
}
