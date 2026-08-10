"""
run_prepump.py
==============
Script interaktif untuk pengguna VS Code & Terminal.
Tinggal klik 'Run Python File' (atau tekan F5 di VS Code).

Fitur:
- Input interaktif Mint Token & Tanggal Pump
- Ekspor otomatis hasil ke CSV (bisa langsung dibuka/dilihat di VS Code)
- Menampilkan visual progress & laporan analisa lengkap
"""

import os
import sys
from datetime import datetime, timezone
from gmgn_bypass import fetch_prepump_48h, print_prepump_48h_report, get_gmgn_session

def main():
    print("\n" + "╔" + "═" * 70 + "╗")
    print("║   🔍 SOLANA PRE-PUMP 48H DATA EXTRACTOR & ANALYZER (VS CODE)         ║")
    print("╚" + "═" * 70 + "╝\n")

    # 1. Input Mint Address
    default_mint = "DLWqN3x3wpEQiPPmnxB8rx3g6jQguEcmzjqbpBD7w8yT"
    mint_input = input(f"1. Masukkan Token Mint Address\n   [Default: {default_mint}]: ").strip()
    mint = mint_input if mint_input else default_mint

    # 2. Input Waktu Pump
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    pump_input = input(f"\n2. Masukkan Waktu / Tanggal Pump (Format: YYYY-MM-DD HH:MM:SS)\n   [Default: {now_str}]: ").strip()
    pump_time = pump_input if pump_input else now_str

    # 3. Input Lookback Jam
    lookback_input = input("\n3. Berapa jam mundur sebelum pump ingin diambil?\n   [Default: 48]: ").strip()
    lookback_hours = float(lookback_input) if lookback_input else 48.0

    # 4. Nama prefix file ekspor
    short_mint = mint[:8]
    default_export = f"prepump_{short_mint}_{int(lookback_hours)}h"
    export_input = input(f"\n4. Nama file ekspor CSV & JSON\n   [Default: {default_export}]: ").strip()
    export_prefix = export_input if export_input else default_export

    print("\n" + "─" * 72)
    print(f"  Target Token : {mint}")
    print(f"  Waktu Pump   : {pump_time} (WIB)")
    print(f"  Lookback     : {lookback_hours} Jam")
    print(f"  Ekspor Ke    : {export_prefix}.json, {export_prefix}_trades.csv, {export_prefix}_accumulators.csv")
    print("─" * 72 + "\n")

    sess = get_gmgn_session()
    try:
        trades, analysis = fetch_prepump_48h(
            mint=mint,
            pump_time=pump_time,
            lookback_hours=lookback_hours,
            tz_name="Asia/Jakarta",
            save_json_path=f"{export_prefix}.json",
            save_csv_prefix=export_prefix,
        )

        # Cetak laporan di terminal VS Code
        print_prepump_48h_report(analysis, mint=mint)

        print("📁 File hasil analisa telah dibuat di workspace Anda:")
        print(f"   1. {export_prefix}_accumulators.csv  -> Tabel Top Pembeli & Status Holding")
        print(f"   2. {export_prefix}_trades.csv        -> Riwayat Lengkap Setiap Transaksi")
        print(f"   3. {export_prefix}.json              -> Data JSON Terstruktur\n")

    except KeyboardInterrupt:
        print("\n[Dibatalkan] Proses dihentikan oleh pengguna.")
    except Exception as e:
        print(f"\n❌ [Terjadi Error]: {e}")
    finally:
        sess.close()

if __name__ == "__main__":
    main()
