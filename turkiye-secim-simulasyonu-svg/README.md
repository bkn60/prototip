# Türkiye Seçim Simülasyonu (Yerel SVG Haritalı)

2023 genel seçim sonuçlarını baz alan, Dirichlet belirsizlik örneklemesi, IPF (RAS) ulusal tutarlılık dengelemesi, ittifak yönetimi, D'Hondt ve 4 aşamalı Milli Bakiye (SPFA Min-Cost Max-Flow) destekli, yerel 81 il SVG haritalı interaktif Türkiye seçim simülatörü.

## Dosya Yapısı

- `index.html` — Sayfa iskeleti ve arayüz düzeni
- `css/style.css` — Özel stiller (harita geçişleri, kaydırma çubuğu, tipografi)
- `assets/tr-adm1.svg` — 81 ilin ham SVG vektör haritası (`TR-01`..`TR-81`)
- `js/data.js` — Parti tanımları, 81 ilin 14 Mayıs 2023 verileri, hazır senaryolar ve ittifak şablonları
- `js/state.js` — Uygulamanın anlık durum (state) yönetimi
- `js/math.js` — Tohumlu PRNG, Gamma, Dirichlet dağılımı ve IPF (RAS) dengeleme fonksiyonları
- `js/engine.js` — İttifak birimleri, SPFA optimizasyonu, D'Hondt, 4 aşamalı Milli Bakiye ve ana simülasyon motoru
- `js/turkey-map-data.js` — `TR-adm1.svg` içindeki 81 il poligonları ve hesaplanmış iç merkez koordinatları
- `js/map.js` — D3.js yerel SVG 81 il haritası, vekil noktaları, il etiketleri ve hover tooltip
- `js/ui.js` — Kontrol panelleri, TBMM özet kartları, ittifak yönetimi, il kanıtı ve 81 il sonuç tablosu
- `js/main.js` — Yardımcı fonksiyonlar, olay dinleyicileri ve güvenli başlatma (`safeBoot`)

## Çalıştırma

Ek bir derleme aracına veya harici harita sunucusuna gerek yoktur:
- Yerelde çalıştırmak için `index.html` dosyasına çift tıklamanız yeterlidir.
- GitHub Pages üzerinde yayınlamak için tüm dosyaları deponun kök dizinine yükleyip **Settings → Pages** bölümünden `main` dalını seçin.
