'use strict';

/*************************************************************************
 * 4. MATEMATİKSEL ARAÇLAR: TOHUMLU PRNG, GAMMA, DİRİCHLET VE IPF (RAS)
 *************************************************************************/
function createMulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleStandardNormal(rng) {
  let u1 = rng();
  let u2 = rng();
  while (u1 <= 1e-12) u1 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

// Marsaglia & Tsang Gamma(shape, 1) örneklemesi
function sampleGamma(shape, rng) {
  if (shape <= 0) return 0;
  if (shape < 1) {
    const u = Math.max(1e-12, rng());
    return sampleGamma(shape + 1, rng) * Math.pow(u, 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (let iter = 0; iter < 50; iter++) {
    let x, v;
    do {
      x = sampleStandardNormal(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(1e-12, u)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
  return shape;
}

// Dirichlet dağılımı: ortalama = pctObj (%), odaklanmış yoğunluk = kappa
function sampleDirichletFromPct(pctObj, sigmaPoints, rng) {
  if (!sigmaPoints || sigmaPoints <= 0) return { ...pctObj };
  const s = sigmaPoints / 100;
  // Referans büyük parti (p=0.25) standart sapmasını s değerine hizala
  const kappa = Math.max(4, (0.25 * 0.75) / (s * s) - 1);
  const draws = {};
  let sum = 0;
  for (const p of PARTIES) {
    const prob = Math.max(1e-5, (pctObj[p.id] || 0) / 100);
    const alpha = Math.max(0.05, prob * kappa);
    const g = sampleGamma(alpha, rng);
    draws[p.id] = g;
    sum += g;
  }
  const out = {};
  for (const p of PARTIES) {
    out[p.id] = sum > 0 ? (draws[p.id] / sum) * 100 : (pctObj[p.id] || 0);
  }
  return out;
}

/**
 * IPF (Iterative Proportional Fitting / RAS):
 * 81 il × 10 parti matrisinde hem her ilin toplamını %100'de tutar,
 * hem de seçmen ağırlıklı ulusal ortalamayı `targetNationalPct` hedefine yakınsatır.
 */
function applyIPF(provinceMatrix, targetNationalPct, maxIter = 45, tol = 1e-3) {
  const partyIds = PARTIES.map((p) => p.id);
  const totalVoters = PROVINCES.reduce((acc, pr) => acc + pr.votes, 0);
  const targetAbs = {};
  for (const pid of partyIds) {
    targetAbs[pid] = ((targetNationalPct[pid] || 0) / 100) * totalVoters;
  }

  // Mutlak oy matrisi (il x parti)
  const mat = PROVINCES.map((pr) => {
    const row = {};
    const pcts = provinceMatrix[pr.id];
    for (const pid of partyIds) {
      row[pid] = Math.max(1e-6, ((pcts[pid] || 0) / 100) * pr.votes);
    }
    return row;
  });

  let iterations = 0;
  let maxErrPct = 0;

  for (let it = 1; it <= maxIter; it++) {
    iterations = it;

    // 1) Sütun (Ulusal Parti Toplamı) Ölçekleme
    const colSums = Object.fromEntries(partyIds.map((pid) => [pid, 0]));
    for (let i = 0; i < PROVINCES.length; i++) {
      for (const pid of partyIds) colSums[pid] += mat[i][pid];
    }
    for (const pid of partyIds) {
      const factor = colSums[pid] > 1e-9 ? targetAbs[pid] / colSums[pid] : 0;
      for (let i = 0; i < PROVINCES.length; i++) {
        mat[i][pid] *= factor;
      }
    }

    // 2) Satır (İl Seçmen Toplamı) Ölçekleme
    for (let i = 0; i < PROVINCES.length; i++) {
      const pr = PROVINCES[i];
      let rowSum = 0;
      for (const pid of partyIds) rowSum += mat[i][pid];
      const factor = rowSum > 1e-9 ? pr.votes / rowSum : 0;
      for (const pid of partyIds) mat[i][pid] *= factor;
    }

    // Yakınsama hatasını ölç (yüzde puan)
    maxErrPct = 0;
    for (const pid of partyIds) {
      let cSum = 0;
      for (let i = 0; i < PROVINCES.length; i++) cSum += mat[i][pid];
      const currPct = (cSum / totalVoters) * 100;
      const err = Math.abs(currPct - (targetNationalPct[pid] || 0));
      if (err > maxErrPct) maxErrPct = err;
    }
    if (maxErrPct <= tol) break;
  }

  // Yüzdeye geri dönüştür
  const result = {};
  for (let i = 0; i < PROVINCES.length; i++) {
    const pr = PROVINCES[i];
    result[pr.id] = {};
    for (const pid of partyIds) {
      result[pr.id][pid] = (mat[i][pid] / pr.votes) * 100;
    }
  }
  return { result, iterations, maxErrPct };
}
