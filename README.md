# Mürşid

Windows için **Google Gemini Live** esaslı, yerel C motoruyla **imleç ele geçirmeden** çalışan yüksek hızlı Türkçe masaüstü yardımcısı.

## Neler Sunar?

- **Google Gemini Live Esas Motor:** 16 kHz ses girişi, 24 kHz ses çıkışı, 1024px değişim-duyarlı canlı ekran akışı ve toplu araç doğrulama ile doğrudan konuşarak bilgisayarı yönetir.
- **İsteğe Bağlı Çoklu API (BYOM):** Yazılı komut ve planlama için Google Gemini, OpenAI, Anthropic (Claude), DeepSeek, OpenRouter, yerel Ollama / LM Studio / llama.cpp veya herhangi bir OpenAI-uyumlu özel uç nokta bağlanabilir.
- **Yüksek Hızlı Yerel C Motoru (`native/mursid-native.c`, `zig cc -O3`):**
  - DXGI ekran kopyası (kare değişmediyse kopyalamaz; GDI yedeği var), hızlı küçültme ve WIC JPEG kodlama.
  - Eylem sırasında gecikerek dönen eski ekran kareleri atılır; eylem sonrası tam kareler görüntü parmak iziyle karşılaştırılır.
  - Mikro saniye düzeyinde aktif pencere sorgusu (`active_window`) ve dahili hız ölçümü (`bench`).
  - Önbellekli `IUIAutomation` ile imleçsiz tıklama, kaydırma ve tarayıcı sekme yönetimi.
  - Toplu Unicode `SendInput`, piksel merkezi hizalaması ve basılı tutma korumalı `Çift Esc` acil durdurma.
- **Sıfır Gecikmeli Hızlı Komut Yolu:** Ses düzeyi, medya, uygulama/ayar açma, tarayıcı sekmeleri, pencere ve dosya komutları yazılı girişte milisaniyeler içinde yerel çalışır.
- **Ekran öğeleri:** UI Automation ad araması sonuç vermezse görünür öğelerde yazım, aksan ve noktalama farkları yerel olarak karşılaştırılır. Birden fazla eşleşmede işlem yapılmaz; erişilebilir olmayan öğelerde canlı ekran üzerinden başka bir yol gerekebilir.
- **Güvenlik Katmanı:** Yıkıcı komutlar, pencere kapatma ve çöp kutusuna taşıma yerel onay kapısından geçer; parola alanları korunur; API anahtarları Windows DPAPI ile şifrelenir.
- **MCP Stdio Sunucusu:** `npm run mcp` ile harici kodlama araçlarına imleçsiz Windows otomasyon araçları sunar.

## Kurulum ve Çalıştırma

```powershell
npm install
npm run build:native
npm start
```

## Denetimler ve MCP

```powershell
npm run check
npm test
npm run mcp
```

## Çentik etkileşimleri
- Bildirim, onay ve seçim aynı çentik yüzeyini paylaşır; üst üste binmez.
- Onay: sesle "evet" / "hayır" ya da Ctrl+Alt+Y / Ctrl+Alt+N.
- Seçenekler: belirsiz isteklerde Mürşid 2-4 seçenek sunar; numarayı ya da seçeneği söylemen veya Ctrl+Alt+1-4 yeterli.
