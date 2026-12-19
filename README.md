# Pusula Dive

Windows için **Google Gemini Live** esaslı, yerel C motoruyla **imleç ele geçirmeden** çalışan yüksek hızlı Türkçe masaüstü yardımcısı.

## İndirme (Windows 10 / 11 64-bit)

Geliştirici ortamı kurmadan doğrudan kullanmak için deponun **Releases** bölümünden güncel `PusulaDive-*-setup.exe` kurulum dosyasını indirip çalıştırabilirsin.

- Kurulum paketi yerel C motorunu (`pusula-native.exe`) ve tarayıcı köprüsü eklentisini hazır olarak içerir.
- Her sürüm `SHA256SUMS.txt` doğrulama özetiyle yayımlanır ve uygulama içinden tek tıkla güncellenebilir.
- Tanıtım ve indirme sitesi kaynakları `docs/` klasöründedir ve GitHub Pages üzerinden otomatik yayınlanır.

## Neler Sunar?

- **Google Gemini Live Esas Motor:** 16 kHz ses girişi, 24 kHz ses çıkışı, 1024px değişim-duyarlı canlı ekran akışı ve toplu araç doğrulama ile doğrudan konuşarak bilgisayarı yönetir.
- **İsteğe Bağlı Çoklu API (BYOM):** Yazılı komut ve planlama için Google Gemini, OpenAI, Anthropic (Claude), DeepSeek, OpenRouter, Groq, Mistral, xAI, yerel Ollama / LM Studio / llama.cpp veya herhangi bir OpenAI-uyumlu özel uç nokta bağlanabilir.
- **Yüksek Hızlı Yerel C Motoru (`native/pusula-native.c`, `zig cc -O3`):**
  - DXGI ekran kopyası (kare değişmediyse kopyalamaz; GDI yedeği var), hızlı küçültme ve WIC JPEG kodlama.
  - Eylem sırasında gecikerek dönen eski ekran kareleri atılır; eylem sonrası tam kareler görüntü parmak iziyle karşılaştırılır.
  - Mikro saniye düzeyinde aktif pencere sorgusu (`active_window`) ve dahili hız ölçümü (`bench`).
  - Önbellekli `IUIAutomation` ile imleçsiz tıklama, kaydırma ve tarayıcı sekme yönetimi.
  - Toplu Unicode `SendInput`, piksel merkezi hizalaması ve basılı tutma korumalı `Çift Esc` acil durdurma.
- **Sıfır Gecikmeli Hızlı Komut Yolu:** Ses düzeyi, medya, uygulama/ayar açma, tarayıcı sekmeleri, pencere ve dosya komutları yazılı girişte milisaniyeler içinde yerel çalışır.
- **Tarayıcı Köprüsü ve Rutinler:** `extensions/pusula-browser` eklentisiyle sekme/medya kontrolü ve Markdown tabanlı kişisel rutinler desteklenir.
- **Güvenlik ve Gizlilik Kalkanı:** Yıkıcı komutlar, pencere kapatma ve çöp kutusuna taşıma yerel onay kapısından geçer; parola alanları ve korumalı uygulamalar maskelenir; API anahtarları Windows DPAPI ile şifrelenir.
- **MCP Sunucu ve İstemcisi:** `npm run mcp` ile harici kodlama araçlarına imleçsiz Windows otomasyon araçları sunar; aynı zamanda harici MCP sunucularına bağlanabilir.

## Kaynak Koddan Çalıştırma

```powershell
npm install
npm run build:native
npm start
```

## Denetimler, Tanılama ve Paketleme

```powershell
npm run check
npm run lint
npm test
npm run doctor
npm run dist
```

## Çentik Etkileşimleri

- Bildirim, onay ve seçim aynı çentik yüzeyini paylaşır; üst üste binmez.
- **Onay:** Sesle `"evet"` / `"hayır"` ya da `Ctrl+Alt+Y` / `Ctrl+Alt+N`.
- **Seçenekler:** Belirsiz isteklerde Pusula Dive 2-4 seçenek sunar; numarayı ya da seçeneği söylemen veya `Ctrl+Alt+1..4` yeterli.

## Yayın ve Güncelleme

Yeni sürüm paketleme, GitHub Releases akışı ve GitHub Pages tanıtım sitesi detayları için [RELEASE.md](RELEASE.md) dosyasına bakabilirsin.

## Lisans

Bu proje [MIT Lisansı](LICENSE) ile lisanslanmıştır.
