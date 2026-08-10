# GMGN Auto-Fetch to Bottom & CVD Analyzer

Ekstensi browser minimalis untuk memuat seluruh transaksi yang muncul di halaman **[gmgn.ai](https://gmgn.ai)** sampai scroll mentok / habis, lalu mengekspornya ke **1 File CSV Lengkap Analisa CVD**.

---

## 🎯 Cara Kerja:

Anda bebas menentukan filter tanggal, filter wallet, atau filter transaksi apapun langsung di web GMGN. Ekstensi **tidak memerlukan input tanggal tambahan**, melainkan cukup klik satu tombol untuk memuat semua data di daftar tersebut sampai habis.

```text
1. Atur Filter di Web GMGN ──► 2. Klik '⚡ Fetch Sampai Habis' ──► 3. Selesai (Otomatis Stop) ──► 4. Download 1 File (.CSV)
(Misal: filter tanggal       (Ekstensi memuat seluruh          (Saat scroll mentok & semua     (File CSV Lengkap
 tertentu di page GMGN)        transaksi di daftar tsb)          data di page tsb sudah habis)   Rekapan CVD + Detail)
```

---

## 🚀 Cara Pasang di Browser:

### Opsi 1: Tampermonkey (File `gmgn_trades_sniffer.user.js`)
1. Buka Tampermonkey $\rightarrow$ **Create a new script (+)**.
2. Salin seluruh isi file **`gmgn_trades_sniffer.user.js`**.
3. Paste dan tekan **`Ctrl + S`** untuk simpan.

### Opsi 2: Chrome Extension (Folder `gmgn_chrome_extension`)
1. Buka `chrome://extensions` di browser.
2. Aktifkan **Developer mode** di pojok kanan atas.
3. Klik **Load unpacked** dan pilih folder **`gmgn_chrome_extension`**.
