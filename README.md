# Pusula Dive

[![Tanıtım ve İndirme Sitesi](docs/assets/showcase/og-cover.png)](https://amilsalihgungorenbaibu.github.io/pusula-dive/)

<p align="center">
  <a href="https://amilsalihgungorenbaibu.github.io/pusula-dive/"><strong>🌐 Tanıtım ve İndirme Sitesi</strong></a> ·
  <a href="https://github.com/amilsalihgungorenbaibu/pusula-dive/releases/latest"><strong>⬇ Windows İçin İndir (v0.2.0)</strong></a> ·
  <a href="docs/assets/media/pusula-dive-lansman.mp4"><strong>▶ 60s Lansman Videosu</strong></a> ·
  <a href="LICENSE"><strong>MIT Lisansı</strong></a>
</p>

<p align="center">
  <a href="https://github.com/amilsalihgungorenbaibu/pusula-dive/actions/workflows/ci.yml"><img src="https://github.com/amilsalihgungorenbaibu/pusula-dive/actions/workflows/ci.yml/badge.svg" alt="CI Durumu"></a>
  <a href="https://github.com/amilsalihgungorenbaibu/pusula-dive/releases/latest"><img src="https://img.shields.io/github/v/release/amilsalihgungorenbaibu/pusula-dive?color=257698&label=s%C3%BCr%C3%BCm" alt="Son Sürüm"></a>
  <a href="https://amilsalihgungorenbaibu.github.io/pusula-dive/"><img src="https://img.shields.io/badge/site-github.io%2Fpusula--dive-0D2D3C" alt="GitHub Pages Sitesi"></a>
</p>

Windows için **Google Gemini Live** esaslı, yerel C motoruyla **imlece dokunmadan** çalışan Türkçe masaüstü yardımcısı.

## Ekran Görüntüleri ve Tanıtım

> Tüm görselleri ve 1080p 60 FPS lansman videosunu canlı sitede inceleyebilirsin: **[amilsalihgungorenbaibu.github.io/pusula-dive](https://amilsalihgungorenbaibu.github.io/pusula-dive/)**

| Çoklu Uygulama Masaüstü Akışı | Ofis Uygulamalarında Akış |
| :---: | :---: |
| ![Çoklu uygulama masaüstü akışı](docs/assets/showcase/desktop-flow.webp) | ![Excel, Word ve PowerPoint akışı](docs/assets/showcase/office-workflow.webp) |
| **Yaratıcı Stüdyo Kontrolü** | **Canlı Ekran Zekâsı (Kod, E-posta, Çeviri)** |
| ![Photoshop, Premiere Pro ve Blender kontrolü](docs/assets/showcase/creative-studio.webp) | ![Kod, e-posta özeti ve anlık çeviri](docs/assets/showcase/screen-intelligence.webp) |

<p align="center">
  <img src="docs/assets/showcase/privacy-byom.webp" alt="Gizlilik Kalkanı ve Özgür Model Ekosistemi (BYOM)" width="100%">
</p>

## İndirme (Windows 10 / 11 64-bit)

Geliştirici ortamı kurmadan kullanmak için **[tanıtım ve indirme sitesinden](https://amilsalihgungorenbaibu.github.io/pusula-dive/#kurulum)** veya doğrudan deponun **[Releases](https://github.com/amilsalihgungorenbaibu/pusula-dive/releases/latest)** sayfasından güncel `PusulaDive-*-setup.exe` paketini indir.

- Kurulum paketi yerel C motorunu (`pusula-native.exe`) ve tarayıcı köprüsü eklentisini hazır getirir.
- Her sürüm `SHA256SUMS.txt` özetiyle yayımlanır ve uygulama içinden tek tıkla güncellenir.
- Tanıtım sitesi kaynakları `docs/` klasöründe bulunur; GitHub Pages üzerinden otomatik yayınlanır.

## Neler Sunar?

- **Google Gemini Live Esas Motor:** 16 kHz ses girişi, 24 kHz ses çıkışı, değişim-duyarlı canlı ekran akışı ve toplu araç doğrulama ile doğrudan konuşarak bilgisayarı yönetir.
- **İsteğe Bağlı Çoklu API (BYOM):** Yazılı komut ve planlama için Google Gemini, OpenAI, Anthropic (Claude), DeepSeek, OpenRouter, Groq, Mistral, xAI, yerel Ollama / LM Studio / llama.cpp veya herhangi bir OpenAI-uyumlu uç nokta bağlanır.
- **Yüksek Hızlı Yerel C Motoru (`native/pusula-native.c`, `zig cc -O3`):**
  - DXGI ekran kopyası (kare değişmediyse kopyalamaz; GDI yedeği var), hızlı küçültme ve WIC JPEG kodlama.
  - Eylem sırasında geciken eski kareler atılır; eylem sonrası tam kareler görüntü parmak iziyle karşılaştırılır.
  - Mikro saniye düzeyinde aktif pencere sorgusu (`active_window`) ve dahili hız ölçümü (`bench`).
  - Önbellekli `IUIAutomation` ile imleçsiz tıklama, kaydırma ve tarayıcı sekme yönetimi.
  - Toplu Unicode `SendInput`, piksel merkezi hizalaması ve basılı tutma korumalı `Çift Esc` acil durdurma.
- **Hızlı Yerel Komut Yolu:** Ses düzeyi, medya, uygulama/ayar açma, tarayıcı sekmeleri, pencere ve dosya komutları yazılı girişte milisaniyeler içinde yerelde çalışır.
- **Tarayıcı Köprüsü ve Rutinler:** `extensions/pusula-browser` eklentisiyle sekme/medya kontrolü ve Markdown tabanlı kişisel rutinler desteklenir.
- **Gizlilik Kalkanı ve Onay Kapısı:** Yıkıcı komutlar, pencere kapatma ve çöp kutusuna taşıma yerel onay kapısından geçer; parola alanları ve korumalı pencereler maskelenir; API anahtarları Windows DPAPI ile şifrelenir.
- **MCP Sunucu ve İstemcisi:** `npm run mcp` komutuyla harici kodlama araçlarına imleçsiz Windows otomasyon araçları sunar; aynı zamanda dış MCP sunucularına bağlanır.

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
- **Seçenekler:** Belirsiz isteklerde 2–4 seçenek sunar; numarayı ya da seçeneği söylemek veya `Ctrl+Alt+1..4` basmak yeter.

## Yayın ve Güncelleme

Sürüm paketleme, GitHub Releases akışı ve GitHub Pages tanıtım sitesi ayrıntıları [RELEASE.md](RELEASE.md) dosyasında yer alır.

## Lisans

Bu proje [MIT Lisansı](LICENSE) altında yayımlanır.
