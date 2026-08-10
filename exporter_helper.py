import csv
import json
from typing import List, Dict, Any, Optional

def export_trades_to_csv(trades: List[Dict[str, Any]], filepath: str):
    """Export raw trade list to CSV format."""
    if not trades:
        return
    fieldnames = ["ts", "datetime_utc", "wallet", "direction", "sol", "token", "usd", "price", "tx_hash", "tags"]
    with open(filepath, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for t in trades:
            from datetime import datetime, timezone
            dt_str = datetime.fromtimestamp(t["ts"], timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            writer.writerow({
                "ts": t["ts"],
                "datetime_utc": dt_str,
                "wallet": t["wallet"],
                "direction": t["direction"],
                "sol": t["sol"],
                "token": t["token"],
                "usd": t.get("usd", 0.0),
                "price": t.get("price", 0.0),
                "tx_hash": t["tx_hash"],
                "tags": ";".join(t.get("tags", [])),
            })

def export_accumulators_to_csv(accumulators: List[Dict[str, Any]], filepath: str):
    """Export top accumulator wallets to CSV format."""
    if not accumulators:
        return
    fieldnames = ["rank", "wallet", "net_sol", "buy_sol", "sell_sol", "buy_count", "sell_count", "retention_pct", "status", "tags"]
    with open(filepath, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for i, acc in enumerate(accumulators, 1):
            writer.writerow({
                "rank": i,
                "wallet": acc["wallet"],
                "net_sol": round(acc["net_sol"], 4),
                "buy_sol": round(acc["buy_sol"], 4),
                "sell_sol": round(acc["sell_sol"], 4),
                "buy_count": acc["buy_count"],
                "sell_count": acc["sell_count"],
                "retention_pct": f"{acc.get('retention_pct', 0):.1f}%",
                "status": acc["status"],
                "tags": ";".join(acc.get("tags", [])),
            })
