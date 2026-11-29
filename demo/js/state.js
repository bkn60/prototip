'use strict';

/*************************************************************************
 * 3. UYGULAMA DURUMU (STATE)
 *************************************************************************/
const state = {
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
  uncertaintyDistrict: 0, // İlçe bazlı belirsizlik katsayısı (0: değişim yok .. 100: mutlak rastgelelik · Demo)
  selectedDistrictId: '60-tokat', // Demo: Tokat ilçe haritasında seçili ilçe
  districtMapMode: 'winner',      // 'winner' | 'flipped'
  showDistrictLabels: true,       // İlçe adlarını Tokat haritasında göster
  ipfEnabled: true,       // IPF (RAS) ulusal dengeleme
  simSeed: 20230514,      // Deterministik PRNG tohumu
  drawCount: 0,
  mapMode: 'winner',      // 'winner' | 'flipped'
  seatDotSize: 'md',      // 'off' | 'sm' | 'md' | 'lg'
  showLabels: false,
  mbTab: 'assigned',      // 'assigned' | 'deducted'
  mbPartyFilter: 'all',
  tableSearch: '',
  tableFilter: 'all',
  baseSeats: null,
  sim: null,
};
