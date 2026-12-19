# Pusula Dive Yayın ve Güncelleme Rehberi

Pusula Dive, **GitHub Releases** üzerinden ek bağımlılık gerektirmeden güncellenir. Kullanıcılar **Ayarlar → Gizlilik → Güncelleme** bölümündeki (veya sistem tepsisindeki) düğmeyle yeni sürümü indirip SHA-256 doğrulamasının ardından kurar.

## 1. İlk GitHub Deposu Kurulumu

Varsayılan depo adresi `package.json` içinde `amilsalihgungorenbaibu/pusula-dive` olarak ayarlandı. Farklı bir kullanıcı adı veya depo adı seçersen iki alanı değiştir:

1. `package.json` → `repository.url`
2. `package.json` → `build.publish[0].owner` ve `repo`

Ardından depoyu GitHub'a gönder:

```powershell
git remote add origin https://github.com/<KULLANICI>/<DEPO>.git
git add .
git commit -m "Release v0.2.0"
git push -u origin main
```

## 2. Sürüm Yayınlama (Otomatik Kurulum Dosyası + SHA-256)

Her yeni sürümde tek komut yeter:

```powershell
npm version patch   # 0.2.0 -> 0.2.1 (veya minor / major)
git push --follow-tags
```

`v*.*.*` etiketi GitHub'a ulaştığında `.github/workflows/release.yml`:
1. `npm run check`, `npm run lint` ve `npm test` çalıştırır.
2. Zig ile `native/pusula-native.c` dosyasını derler.
3. `PusulaDive-<sürüm>-setup.exe` ve `SHA256SUMS.txt` dosyalarını üretir.
4. GitHub Releases sayfasında otomatik sürüm notlarıyla yayımlar.

## 3. Kullanıcı Tarafı Güncelleme Akışı

1. **Ayarlar → Gizlilik → Güncellemeleri denetle** (veya tepsi menüsü) tıklandığında `https://api.github.com/repos/<owner>/<repo>/releases/latest` sorgulanır.
2. Yeni sürüm varsa düğme **Güncelle** olur.
3. Kurulum `.exe` dosyası yalnızca izinli GitHub HTTPS alan adlarından indirilir, SHA-256 özeti doğrulanır, başlatılır ve uygulama düzgünce kapanır.

## 4. Tanıtım ve İndirme Sitesi (GitHub Pages)

Canlı adres: **https://amilsalihgungorenbaibu.github.io/pusula-dive/**

`docs/` klasöründeki tanıtım ve indirme sitesi `.github/workflows/pages.yml` ile otomatik yayınlanır:

1. GitHub deposunda **Settings → Pages → Build and deployment → Source** seçeneğini **GitHub Actions** yap.
2. `main` dalına gönderilen her `docs/` değişikliğinde site otomatik yayınlanır ve GitHub Releases API üzerinden en son sürümün `.exe` bağlantısını, dosya boyutunu ve SHA-256 özetini canlı gösterir.
3. İlk gönderimde Pages henüz etkin olmadığı için `configure-pages` adımı `Not Found` hatası verirse, ayarı açtıktan sonra başarısız çalıştırmada **Re-run all jobs** de ya da yeni bir `docs/` commit'i gönder.
