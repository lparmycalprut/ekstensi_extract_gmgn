"""
json_to_excel.py
================
Script untuk mengubah output response JSON GMGN (hasil curl/browser)
menjadi file Excel / CSV lengkap dengan rekapan transaksi & top wallets.

Cara pakai:
    python json_to_excel.py
    atau
    python json_to_excel.py nama_file.json
"""

import os
import sys
import csv
import json
from datetime import datetime, timezone

def convert_gmgn_json(json_data, output_prefix="gmgn_export"):
    history = []
    next_cursor = "-"

    if isinstance(json_data, dict):
        if "data" in json_data and isinstance(json_data["data"], dict):
            history = json_data["data"].get("history", [])
            next_cursor = json_data["data"].get("next", "-")
        elif "history" in json_data:
            history = json_data.get("history", [])
            next_cursor = json_data.get("next", "-")
    elif isinstance(json_data, list):
        history = json_data

    if not history:
        print("❌ Tidak ada array 'history' yang ditemukan di JSON.")
        return

    print(f"\n📊 Memproses {len(history)} transaksi...")

    # 1. Parsing & Normalisasi
    raw_trades = []
    wallet_map = {}
    total_buy_sol = 0.0
    total_sell_sol = 0.0
    total_usd = 0.0
    buy_count = 0
    sell_count = 0

    for item in history:
        maker = item.get("maker") or item.get("wallet") or "Unknown"
        event = str(item.get("event") or "buy").lower()
        sol = float(item.get("quote_amount") or 0.0)
        token = float(item.get("base_amount") or 0.0)
        usd = float(item.get("amount_usd") or 0.0)
        price = float(item.get("price_usd") or item.get("price") or 0.0)
        ts = int(item.get("timestamp") or 0)
        tx_hash = item.get("tx_hash") or ""
        balance = float(item.get("balance") or 0.0)
        realized_profit = float(item.get("realized_profit") or 0.0)

        tags = list(item.get("maker_tags") or []) + list(item.get("maker_token_tags") or []) + list(item.get("maker_event_tags") or [])
        unique_tags = sorted(list(set(tags)))

        total_usd += usd
        if event == "buy":
            buy_count += 1
            total_buy_sol += sol
        else:
            sell_count += 1
            total_sell_sol += sol

        if maker not in wallet_map:
            wallet_map[maker] = {
                "wallet": maker,
                "buy_count": 0,
                "sell_count": 0,
                "buy_sol": 0.0,
                "sell_sol": 0.0,
                "buy_token": 0.0,
                "sell_token": 0.0,
                "realized_profit": realized_profit,
                "balance": balance,
                "tags": set(),
            }

        w = wallet_map[maker]
        for t in unique_tags:
            w["tags"].add(t)

        if event == "buy":
            w["buy_count"] += 1
            w["buy_sol"] += sol
            w["buy_token"] += token
        else:
            w["sell_count"] += 1
            w["sell_sol"] += sol
            w["sell_token"] += token

        raw_trades.append({
            "ts": ts,
            "datetime_utc": datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d %H:%M:%S") if ts else "",
            "event": event.upper(),
            "sol": sol,
            "token": token,
            "usd": usd,
            "price": price,
            "maker": maker,
            "realized_profit": realized_profit,
            "tags": "; ".join(unique_tags),
            "tx_hash": tx_hash,
        })

    # 2. Ringkasan per Wallet
    wallets_summary = []
    for maker, w in wallet_map.items():
        net_sol = w["buy_sol"] - w["sell_sol"]
        net_token = w["buy_token"] - w["sell_token"]
        wallets_summary.append({
            "wallet": maker,
            "buy_count": w["buy_count"],
            "sell_count": w["sell_count"],
            "buy_sol": round(w["buy_sol"], 4),
            "sell_sol": round(w["sell_sol"], 4),
            "net_sol": round(net_sol, 4),
            "net_token": round(net_token, 2),
            "realized_profit": round(w["realized_profit"], 2),
            "balance": w["balance"],
            "tags": "; ".join(sorted(list(w["tags"]))),
        })

    wallets_summary.sort(key=lambda x: x["net_sol"], reverse=True)

    # 3. Cetak Rekapan di Terminal
    net_sol_total = total_buy_sol - total_sell_sol
    print("═" * 70)
    print("  📈 REKAPAN STATISTIK GMGN TRADES")
    print("═" * 70)
    print(f"  • Total Transaksi       : {len(history)} (Buys: {buy_count} | Sells: {sell_count})")
    print(f"  • Total Volume Buy SOL  : {total_buy_sol:.3f} SOL")
    print(f"  • Total Volume Sell SOL : {total_sell_sol:.3f} SOL")
    print(f"  • Net SOL Inflow        : {net_sol_total:+.3f} SOL")
    print(f"  • Total Volume USD      : ${total_usd:,.2f}")
    print(f"  • Unique Wallets        : {len(wallets_summary)} traders")
    print(f"  • Next Cursor           : {next_cursor}")
    print("═" * 70)

    # 4. Ekspor File CSV
    trades_csv = f"{output_prefix}_trades_detail.csv"
    with open(trades_csv, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=list(raw_trades[0].keys()))
        writer.writeheader()
        writer.writerows(raw_trades)

    wallets_csv = f"{output_prefix}_wallets_summary.csv"
    with open(wallets_csv, "w", newline="", encoding="utf-8-sig") as f:
        fieldnames = ["rank", "wallet", "buy_count", "sell_count", "buy_sol", "sell_sol", "net_sol", "net_token", "realized_profit", "balance", "tags"]
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for idx, w in enumerate(wallets_summary, 1):
            row = {"rank": idx, **w}
            writer.writerow(row)

    print(f"\n✓ File Excel CSV berhasil dibuat:")
    print(f"  1. {trades_csv} (Detail setiap transaksi)")
    print(f"  2. {wallets_csv} (Rekapan ranking wallet & net modal)\n")

if __name__ == "__main__":
    if len(sys.argv) > 1 and os.path.exists(sys.argv[1]):
        with open(sys.argv[1], "r", encoding="utf-8") as f:
            data = json.load(f)
        convert_gmgn_json(data)
    else:
        print("Masukkan nama file JSON atau paste JSON langsung.")
        print("Contoh: python json_to_excel.py response.json")
