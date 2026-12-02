# Çizim — Sonsuz Tuval

Tarayıcıda çalışan, derleme adımı gerektirmeyen sonsuz tuval çizim uygulaması.
Saf HTML, CSS ve JavaScript (ES modülleri) kullanır. GitHub Pages üzerinde
doğrudan yayınlanabilir.

## Çalıştırma

Yerelde ES modülleri nedeniyle basit bir statik sunucu gerekir:

```bash
python3 -m http.server 8000
# Ardından http://localhost:8000 adresini açın
```

GitHub Pages için depoyu `main` dalına gönderip Settings → Pages bölümünden
kök dizini seçmeniz yeterlidir. Build/bundler adımı yoktur.

## Özellikler

- Dünya koordinatlarında sonsuz, yakınlaştırılabilir tuval
- İki katmanlı render: tamamlanmış çizimler + geçici önizlemeler
- Tükenmez, dolma, noktalı, fosforlu ve lazer kalem
- Nesne tabanlı silgi, kement seçimi ve taşıma
- Oval, dörtgen, poligon, çizgi ve ok şekilleri
- Sabit hücre boyutlu ızgara (kare/nokta), ızgaraya oturtma
- Komut tabanlı geri al / ileri al
- Açık/koyu tema (siyah–beyaz renk ters çevirme)
- Yerel kalıcılık (`localStorage`)
- Parmakla çizim modu (cihaz bazlı, kalıcı)
- GitHub Gist ile isteğe bağlı iki yönlü eşitleme

## Kontroller

### Masaüstü

- **Sol tuş:** aktif araç
- **Orta tuş + sürükleme:** kaydırma
- **Boşluk + sürükleme:** kaydırma
- **Tekerlek:** imleç merkezli yakınlaştırma
- **+ / -:** ekran merkezli yakınlaştırma, **0:** yakınlaştırmayı sıfırla
- **1–8:** araç seçimi
- **Ctrl/Cmd + Z:** geri al, **Ctrl/Cmd + Shift + Z** veya **Ctrl + Y:** ileri al
- **Delete/Backspace:** seçili nesneleri sil
- **Shift:** şekillerde eşit boyut/15° açı, kementte seçime ekleme
- **Ctrl/Cmd + A (kement):** tüm nesneleri seç
- **Poligon çizerken Enter:** bitir, **Backspace:** son köşeyi sil, **Esc:** iptal

### Dokunmatik

- **Parmakla Çizim kapalı:** tek parmak kaydırır, iki parmak yakınlaştırır.
- **Parmakla Çizim açık:** tek parmak aktif araçla çizer; iki parmak kaydırır ve yakınlaştırır.
- **Kalem (stylus):** her iki modda da çizer.

Araç çubuğunun sonundaki **Parmakla Çizim** düğmesi bu davranışı açar/kapatır.
Tercih cihaz bazında saklanır ve diğer cihazlarla eşitlenmez. İki parmaklı
hareket başladığında tek parmakla başlayan çizim kalıcı hâle getirilmeden
iptal edilir; böylece yakınlaştırma sırasında yanlışlıkla çizim oluşmaz.

### Araç ayarları

Bir aracı seçmek için araç çubuğundaki düğmeye bir kez dokunun. Ayarlarını
açmak için seçili araca tekrar dokunun. Her aracın ayarları bağımsızdır ve
`localStorage` içinde saklanır. Oluşturulan her nesne, oluşturulduğu andaki
ayarların bir kopyasını taşır.

## GitHub Gist eşitlemesi

1. Senkronizasyon panelini açın (araç çubuğunun sağındaki eşitleme düğmesi).
2. **Token Oluştur** düğmesiyle yalnızca `gist` izinli klasik bir GitHub
   token'ı oluşturun.
3. Token'ı paneldeki alana girin.
4. İlk çizim kaydedildiğinde özel bir Gist otomatik oluşturulur.
5. **Bağlantıyı Kopyala** ile `#gist=…` adresini başka bir cihaza taşıyabilirsiniz.

Token yalnızca tarayıcının `localStorage` alanında saklanır; kaynak koduna,
Gist içeriğine veya paylaşılabilir URL'ye dahil edilmez. Yalnızca çizim
nesneleri eşitlenir; tema, araç ayarları, ızgara ve görünüm cihaza özeldir.

## Dosya yapısı

```
index.html          Uygulama kabuğu, iki canvas katmanı, araç çubuğu
style.css           Tema değişkenleri, araç çubuğu, paneller, mobil düzen
script.js           Derlemesiz ES modül giriş noktası
js/main.js          Başlatma sırası ve yaşam döngüsü
js/config.js        Sabitler, varsayılan ayarlar, araç tanımları
js/store.js         Merkezî durum, komut geçmişi, kalıcılık, uzak belge farkı
js/drawing.js       Nesne modeli, geometri önbelleği, çizim ve isabet testleri
js/grid.js          Sabit dünya ızgarası çizimi ve oturtma
js/renderer.js      Alt/üst katman çizimi, kırpma, kaydırma bitmap'i, lazer
js/input.js         Pointer Events, dokunmatik/pinch, araç etkileşimleri
js/ui.js            Türkçe arayüz, ayar panelleri, tema, eşitleme paneli
js/sync.js          GitHub Gist API, ETag, debounce, geri çekilme, hata yönetimi
js/icons.js         Satır içi SVG simgeler
js/utils.js         Geometri, renk, sadeleştirme ve depolama yardımcıları
```

## Teknik notlar

- `perfect-freehand@1.2.2` jsDelivr üzerinden sabit sürümle ESM olarak yüklenir.
- Cihaz piksel oranı en fazla 2 ile sınırlandırılır.
- Uzak güncellemeler aktif çizim sırasında ertelenir; çizim bitince yalnızca
  değişen nesneler uygulanır.
- Kaydırma sırasında mevcut canvas bitmap'i ötelenir, hareket bitince tam
  yeniden çizim yapılır.
