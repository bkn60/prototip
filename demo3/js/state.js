'use strict';

/*************************************************************************
 * 3. UYGULAMA DURUMU (STATE)
 *************************************************************************/
// Varsayılan parti renklerini sıfırlama için sakla
const DEFAULT_PARTY_COLORS = Object.fromEntries(PARTIES.map((p) => [p.id, p.color]));

// Başlangıç Cumhurbaşkanlığı şablonu (js/presidential.js tarafından sağlanır)
const INITIAL_PRES_DATA =
  typeof clonePresidentialPreset === 'function'
    ? clonePresidentialPreset('preset2023')
    : { candidates: [], transfers: {}, nextCandSeq: 1 };

const state = {
  electionView: 'parliament', // 'parliament' | 'presidential'
  presCandidates: INITIAL_PRES_DATA.candidates,
  presTransfers: INITIAL_PRES_DATA.transfers,
  nextPresCandSeq: INITIAL_PRES_DATA.nextCandSeq,
  presStudioOpen: true,
  presRoundView: 1,           // 1 (1. Tur harita/tablo) | 2 (2. Tur harita/tablo)
  presRunoffShares: {},       // pairKey -> { [candId]: pctToCanonicalFirst }
  presRunoffOpen: true,
  presMapMode: 'winner',      // 'winner' | 'candidate'
  presMapCandId: INITIAL_PRES_DATA.candidates[0]?.id || 'cand_1',
  presDistMapMode: 'winner',  // 'winner' | 'candidate'
  presDistMapCandId: INITIAL_PRES_DATA.candidates[0]?.id || 'cand_1',
  presSim: null,
  targetVotes: { ...PRESETS.base2023 },
  selectedProvinceId: 34, // Varsayılan: İstanbul
  seatSystem: 'dhondt',   // 'dhondt' | 'milliBakiye'
  thresholdEnabled: true, // %7 seçim barajı
  alliances: [],          // [{ id, name, color, members: ['akp', 'mhp', ...] }]
  allianceMode: 'allianceSeats', // 'thresholdOnly' (2023) | 'allianceSeats' (2018 ortak havuz)
  nextAllianceSeq: 1,
  voteGroups: [],         // [{ id, name, color, members: ['mhp', 'iyi', 'zp'] }]
  nextVoteGroupSeq: 1,
  uncertaintyNational: 0, // Ulusal belirsizlik katsayısı (0: değişim yok .. 100: mutlak rastgelelik)
  uncertaintyProvince: 0, // İl bazlı belirsizlik katsayısı (0: değişim yok .. 100: mutlak rastgelelik)
  uncertaintyDistrict: 0, // İlçe bazlı belirsizlik katsayısı (0: değişim yok .. 100: mutlak rastgelelik · 81 İl / 973 İlçe)
  mapLevel: 'province',   // 'province' (81 İl) | 'district' (973 İlçe Türkiye Geneli)
  showProvinceDistrictPanel: true, // Seçili ilin ilçe haritası ve verileri panelini göster
  selectedDistrictId: null,        // Seçili ilin ilçe haritasında aktif ilçe ID'si
  districtMapMode: 'winner',       // 'winner' | 'flipped' | 'party' | 'alliance'
  districtMapPartyId: 'akp',       // Tek parti ilçe haritasında seçili parti
  districtMapAllianceFocusId: 'all', // 'all' (kazanan ittifak/blok) | ittifak id'si
  showDistrictLabels: true,        // İlçe adlarını seçili il haritasında göster
  districtDataVersion: 0,          // CSV/JSON ile dışarıdan 2023 verisi yüklendikçe artar
  ipfEnabled: true,       // IPF (RAS) ulusal dengeleme
  simSeed: 20230514,      // Deterministik PRNG tohumu
  drawCount: 0,
  mapMode: 'winner',      // 'winner' | 'flipped' | 'party' | 'alliance'
  mapPartyId: 'akp',      // Tek parti ana haritada seçili parti
  mapAllianceFocusId: 'all', // 'all' (kazanan ittifak/blok) | ittifak id'si
  seatDotSize: 'md',      // 'off' | 'sm' | 'md' | 'lg'
  showLabels: false,
  mbTab: 'assigned',      // 'assigned' | 'deducted'
  mbPartyFilter: 'all',
  tableSearch: '',
  tableFilter: 'all',
  baseSeats: null,
  sim: null,
};
