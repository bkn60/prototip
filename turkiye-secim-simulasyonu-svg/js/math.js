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

// Genelleştirilmiş Dirichlet örneklemesi (hem partiler hem oy grupları hem grup içi oranlar için)
function sampleDirichletFromKeys(pctObj, keys, sigmaPoints, rng) {
  if (!sigmaPoints || sigmaPoints <= 0) {
    const copy = {};
    for (const k of keys) copy[k] = pctObj[k] || 0;
    return copy;
  }
  const activeKeys = keys.filter((k) => (pctObj[k] || 0) > 1e-7);
  if (activeKeys.length <= 1) {
    const copy = {};
    for (const k of keys) copy[k] = pctObj[k] || 0;
    return copy;
  }
  const s = sigmaPoints / 100;
  // Referans büyük bileşen (p=0.25) standart sapmasını s değerine hizala
  const kappa = Math.max(4, (0.25 * 0.75) / (s * s) - 1);
  const totalIn = activeKeys.reduce((acc, k) => acc + (pctObj[k] || 0), 0);
  const draws = {};
  let sum = 0;
  for (const k of activeKeys) {
    const prob = Math.max(1e-5, (pctObj[k] || 0) / totalIn);
    const alpha = Math.max(0.05, prob * kappa);
    const g = sampleGamma(alpha, rng);
    draws[k] = g;
    sum += g;
  }
  const out = {};
  for (const k of keys) {
    if (draws[k] === undefined) {
      out[k] = 0;
    } else {
      out[k] = sum > 0 ? (draws[k] / sum) * totalIn : (pctObj[k] || 0);
    }
  }
  return out;
}

// Dirichlet dağılımı: ortalama = pctObj (%), odaklanmış yoğunluk = kappa (PARTIES için kısayol)
function sampleDirichletFromPct(pctObj, sigmaPoints, rng) {
  return sampleDirichletFromKeys(pctObj, PARTIES.map((p) => p.id), sigmaPoints, rng);
}

/**
 * Genelleştirilmiş IPF (Iterative Proportional Fitting / RAS):
 * - rowTotalsByProv === null ise: 81 il × keys matrisinde her ilin toplamını %100'de tutar,
 *   seçmen ağırlıklı ulusal ortalamayı `targetNationalPct` hedefine yakınsatır (1. Aşama / Gruplar Arası).
 * - rowTotalsByProv verildiyse: 81 il × keys matrisinde her ildeki toplamı o ilin sabit grup
 *   oranında (`rowTotalsByProv[prov.id]`) tutar, seçmen ağırlıklı ulusal toplamları ise grup içi
 *   parti hedeflerine yakınsatır (2. Aşama / Grup İçi).
 */
function applyIPFMatrix(provinceMatrix, keys, targetNationalPct, rowTotalsByProv = null, maxIter = 45, tol = 1e-3) {
  const totalVoters = PROVINCES.reduce((acc, pr) => acc + pr.votes, 0);

  // Satır hedefleri (mutlak seçmen oyu)
  const rowTargetAbs = PROVINCES.map((pr) => {
    const rowPct = rowTotalsByProv ? Math.max(0, Number(rowTotalsByProv[pr.id]) || 0) : 100;
    return (rowPct / 100) * pr.votes;
  });
  const totalRowAbs = rowTargetAbs.reduce((acc, v) => acc + v, 0);

  // Sütun hedefleri (mutlak seçmen oyu — satır toplamıyla tam uyumlu ölçeklenir)
  const rawTargetPctSum = keys.reduce((acc, k) => acc + Math.max(0, Number(targetNationalPct[k]) || 0), 0);
  if (totalRowAbs <= 1e-9 || rawTargetPctSum <= 1e-9) {
    const empty = {};
    for (const pr of PROVINCES) {
      empty[pr.id] = {};
      for (const k of keys) empty[pr.id][k] = 0;
    }
    return { result: empty, iterations: 0, maxErrPct: 0 };
  }

  const targetAbs = {};
  for (const k of keys) {
    const share = Math.max(0, Number(targetNationalPct[k]) || 0) / rawTargetPctSum;
    targetAbs[k] = totalRowAbs * share;
  }

  // Mutlak oy matrisi (il × anahtar)
  const mat = PROVINCES.map((pr, i) => {
    const row = {};
    const pcts = provinceMatrix[pr.id] || {};
    const rowGoal = rowTargetAbs[i];
    for (const k of keys) {
      if (targetAbs[k] <= 1e-9 || rowGoal <= 1e-9) {
        row[k] = 0;
      } else {
        row[k] = Math.max(1e-7, ((pcts[k] || 0) / 100) * pr.votes);
      }
    }
    return row;
  });

  let iterations = 0;
  let maxErrPct = 0;

  for (let it = 1; it <= maxIter; it++) {
    iterations = it;

    // 1) Sütun (Ulusal Toplam) Ölçekleme
    const colSums = Object.fromEntries(keys.map((k) => [k, 0]));
    for (let i = 0; i < PROVINCES.length; i++) {
      for (const k of keys) colSums[k] += mat[i][k];
    }
    for (const k of keys) {
      if (targetAbs[k] <= 1e-9) {
        for (let i = 0; i < PROVINCES.length; i++) mat[i][k] = 0;
      } else {
        const factor = colSums[k] > 1e-9 ? targetAbs[k] / colSums[k] : 0;
        for (let i = 0; i < PROVINCES.length; i++) mat[i][k] *= factor;
      }
    }

    // 2) Satır (İl veya İl-Grup Toplamı) Ölçekleme
    for (let i = 0; i < PROVINCES.length; i++) {
      const goal = rowTargetAbs[i];
      if (goal <= 1e-9) {
        for (const k of keys) mat[i][k] = 0;
        continue;
      }
      let rowSum = 0;
      for (const k of keys) rowSum += mat[i][k];
      const factor = rowSum > 1e-9 ? goal / rowSum : 0;
      for (const k of keys) mat[i][k] *= factor;
    }

    // Yakınsama hatasını ölç (ulusal yüzde puan)
    maxErrPct = 0;
    for (const k of keys) {
      let cSum = 0;
      for (let i = 0; i < PROVINCES.length; i++) cSum += mat[i][k];
      const err = Math.abs(((cSum - targetAbs[k]) / totalVoters) * 100);
      if (err > maxErrPct) maxErrPct = err;
    }
    if (maxErrPct <= tol) break;
  }

  // Yüzdeye geri dönüştür
  const result = {};
  for (let i = 0; i < PROVINCES.length; i++) {
    const pr = PROVINCES[i];
    result[pr.id] = {};
    for (const k of keys) {
      result[pr.id][k] = (mat[i][k] / pr.votes) * 100;
    }
  }
  return { result, iterations, maxErrPct };
}

/**
 * Standart IPF (PARTIES için geriye dönük uyumlu kısayol)
 */
function applyIPF(provinceMatrix, targetNationalPct, maxIter = 45, tol = 1e-3) {
  return applyIPFMatrix(provinceMatrix, PARTIES.map((p) => p.id), targetNationalPct, null, maxIter, tol);
}
