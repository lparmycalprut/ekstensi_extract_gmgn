"""
gmgn_bypass.py
==============
Bypass Cloudflare + GMGN API untuk menarik data trade & analisa 48 Jam Pre-Pump
pada tanggal/waktu yang ditentukan.

Fitur Utama:
1. Flexible Date Parser -> Terima format tanggal bebas ("2026-04-23 15:30:00", timestamp, ISO) + Timezone
2. 48-Hour Lookback Fetcher -> Tarik seluruh riwayat trade mundur 48 jam sebelum titik pump
3. Deep Pagination & Live Progress -> Visual progress bar % jam yang sudah dicakup (0-48 jam)
4. Anti-Bot TLS/JA3/JA4 Spoof -> Pakai curl_cffi Chrome impersonation + DrissionPage headless refresh
5. Cookie Cache & Persistence -> Simpan cookie aktif ke .gmgn_cookies.json
6. Pre-Pump 48h Analytics -> Breakdown timeline (0-6h, 6-12h, 12-24h, 24-36h, 36-48h),
   ranking top accumulators, tracking dev & insider holding status.
7. Export CSV & JSON -> Ekspor daftar transaksi mentah dan daftar akumulator ke format CSV/JSON.

Install:
    pip install curl_cffi DrissionPage
"""

import os
import re
import sys
import csv
import json
import time
import uuid
import threading
from datetime import datetime, timezone, timedelta
from collections import defaultdict
from typing import List, Dict, Any, Optional, Tuple, Union

# ── Timezone Support ──────────────────────────────────────────────────────────
try:
    import zoneinfo
except ImportError:
    from backports import zoneinfo  # type: ignore

# ── Primary HTTP client dengan TLS spoof ──────────────────────────────────────
try:
    from curl_cffi import requests as cf_requests
    from curl_cffi.requests import BrowserType
    CURL_CFFI_AVAILABLE = True
except ImportError:
    CURL_CFFI_AVAILABLE = False
    import requests as std_requests

# ── Headless browser buat auto-refresh cookie ─────────────────────────────────
try:
    from DrissionPage import ChromiumPage, ChromiumOptions
    DRISSION_AVAILABLE = True
except ImportError:
    DRISSION_AVAILABLE = False


# ── GMGN Constants & Config ──────────────────────────────────────────────────
GMGN_BASE_URL = "https://gmgn.ai"
GMGN_PAGE_LIMIT = 50
GMGN_MAX_PAGES_DEFAULT = 500  # Mendukung data transaksi padat 48 jam
COOKIE_MAX_AGE_SECONDS = 25 * 60  # 25 menit
COOKIE_CACHE_FILE = ".gmgn_cookies.json"


def generate_device_id() -> str:
    """Generate dynamic UUID untuk device_id jika belum ada."""
    return str(uuid.uuid4())


def parse_datetime_to_ts(time_val: Union[str, int, float, datetime], tz_name: str = "Asia/Jakarta") -> int:
    """
    Parser waktu fleksibel: mengubah string tanggal / datetime / timestamp menjadi Unix Timestamp (detik).
    """
    if isinstance(time_val, (int, float)):
        return int(time_val)

    if isinstance(time_val, datetime):
        if time_val.tzinfo is None:
            try:
                tz = zoneinfo.ZoneInfo(tz_name)
                time_val = time_val.replace(tzinfo=tz)
            except Exception:
                time_val = time_val.replace(tzinfo=timezone.utc)
        return int(time_val.timestamp())

    if isinstance(time_val, str):
        time_str = time_val.strip()
        if time_str.isdigit():
            return int(time_str)

        try:
            dt = datetime.fromisoformat(time_str.replace("Z", "+00:00"))
            return int(dt.timestamp())
        except ValueError:
            pass

        formats = [
            "%Y-%m-%d %H:%M:%S",
            "%Y-%m-%d %H:%M",
            "%Y-%m-%d",
            "%Y/%m/%d %H:%M:%S",
            "%Y/%m/%d %H:%M",
            "%Y/%m/%d",
            "%d-%m-%Y %H:%M:%S",
            "%d-%m-%Y %H:%M",
            "%d-%m-%Y",
            "%d/%m/%Y %H:%M:%S",
            "%d/%m/%Y",
        ]

        try:
            tz = zoneinfo.ZoneInfo(tz_name)
        except Exception:
            tz = timezone(timedelta(hours=7))  # Default WIB

        for fmt in formats:
            try:
                dt = datetime.strptime(time_str, fmt)
                dt = dt.replace(tzinfo=tz)
                return int(dt.timestamp())
            except ValueError:
                continue

    raise ValueError(
        f"Format waktu '{time_val}' tidak dikenali. "
        f"Gunakan format seperti 'YYYY-MM-DD HH:MM:SS' (contoh: '2026-04-23 15:30:00') atau Unix timestamp."
    )


# ══════════════════════════════════════════════════════════════════════════════
# 1. SESSION MANAGER — TLS SPOOF + COOKIE LIFECYCLE + PERSISTENCE
# ══════════════════════════════════════════════════════════════════════════════

class GMGNSession:
    """
    Session manager dengan kemampuan:
    - Impersonasi TLS/JA3/JA4 Chrome via curl_cffi (Chrome 120+)
    - Auto-load & save cookie dari cache file lokal
    - Auto-refresh cookie via DrissionPage (headless browser)
    - Fallback manual prompt jika browser tidak tersedia
    - Auto retry dengan exponential backoff saat rate limit (429) / CF Challenge (403)
    """

    def __init__(self, initial_cookie: str = "", cache_file: str = COOKIE_CACHE_FILE):
        self._lock = threading.Lock()
        self._cache_file = cache_file
        self._cookie_str = ""
        self._cookie_ts = 0.0
        self._device_id = generate_device_id()
        self._fp_did = uuid.uuid4().hex
        self._client_id = f"gmgn_web_{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:7]}"
        self._app_ver = f"{datetime.now(timezone.utc).strftime('%Y%m%d')}-01"
        self._session = None
        self._browser = None

        self._load_cookie_cache()

        if initial_cookie and not self._cookie_str:
            self._cookie_str = initial_cookie.strip()
            self._cookie_ts = time.time()
            self._save_cookie_cache()

        self._init_session()

    def _init_session(self):
        """Inisialisasi HTTP session dengan TLS impersonation."""
        if CURL_CFFI_AVAILABLE:
            self._session = cf_requests.Session(
                impersonate=BrowserType.chrome120,
                timeout=35,
            )
        else:
            print("  [!] curl_cffi tidak terpasang. Menggunakan requests standar (rentan blokir CF).")
            self._session = std_requests.Session()

    def _load_cookie_cache(self):
        """Muat cookie dari file cache lokal jika masih valid."""
        if os.path.exists(self._cache_file):
            try:
                with open(self._cache_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    cached_cookie = data.get("cookie", "")
                    cached_ts = data.get("timestamp", 0)
                    if cached_cookie and (time.time() - cached_ts) < COOKIE_MAX_AGE_SECONDS:
                        self._cookie_str = cached_cookie
                        self._cookie_ts = cached_ts
                        if data.get("device_id"):
                            self._device_id = data["device_id"]
                        if data.get("fp_did"):
                            self._fp_did = data["fp_did"]
                        print(f"  [Cookie] Dimuat dari cache lokal ({int((time.time() - cached_ts)/60)} menit lalu) ✓")
            except Exception as e:
                print(f"  [Cookie] Gagal membaca cache: {e}")

    def _save_cookie_cache(self):
        """Simpan cookie aktif ke file cache."""
        try:
            with open(self._cache_file, "w", encoding="utf-8") as f:
                json.dump({
                    "cookie": self._cookie_str,
                    "timestamp": self._cookie_ts,
                    "device_id": self._device_id,
                    "fp_did": self._fp_did,
                }, f, indent=2)
        except Exception as e:
            print(f"  [Cookie] Gagal menyimpan cache: {e}")

    def _parse_cookies_to_dict(self, cookie_str: str) -> dict:
        result = {}
        for part in cookie_str.split(";"):
            part = part.strip()
            if "=" in part:
                k, _, v = part.partition("=")
                result[k.strip()] = v.strip()
        return result

    def _cookie_dict_to_str(self, d: dict) -> str:
        return "; ".join(f"{k}={v}" for k, v in d.items())

    def _is_cookie_stale(self) -> bool:
        if not self._cookie_str:
            return True
        return (time.time() - self._cookie_ts) > COOKIE_MAX_AGE_SECONDS

    def _launch_browser(self) -> bool:
        """Inisialisasi ChromiumPage DrissionPage."""
        if not DRISSION_AVAILABLE:
            return False
        try:
            opts = ChromiumOptions()
            opts.headless(True)
            opts.set_argument("--no-sandbox")
            opts.set_argument("--disable-gpu")
            opts.set_argument("--disable-dev-shm-usage")
            opts.set_argument("--disable-blink-features=AutomationControlled")
            opts.set_pref("credentials_enable_service", False)
            self._browser = ChromiumPage(addr_or_opts=opts)
            return True
        except Exception as e:
            print(f"  [Browser] Gagal inisialisasi browser: {e}")
            self._browser = None
            return False

    def _refresh_cookie_via_browser(self, mint: Optional[str] = None) -> bool:
        """Kunjungi gmgn.ai di headless browser untuk melewati CF challenge & grab cookie."""
        if not DRISSION_AVAILABLE:
            return False

        if self._browser is None:
            if not self._launch_browser():
                return False

        target_url = f"{GMGN_BASE_URL}/sol/token/{mint}" if mint else GMGN_BASE_URL
        try:
            print("  [Browser] Membuka gmgn.ai untuk bypass Cloudflare & refresh cookie...")
            self._browser.get(target_url)

            for _ in range(20):
                title = (self._browser.title or "").lower()
                if "just a moment" not in title and "challenge" not in title and "cloudflare" not in title:
                    break
                time.sleep(1)

            time.sleep(2)
            raw_cookies = self._browser.cookies(as_dict=True)

            if not raw_cookies:
                print("  [Browser] Cookie kosong setelah navigasi")
                return False

            new_cookie_str = self._cookie_dict_to_str(raw_cookies)
            with self._lock:
                self._cookie_str = new_cookie_str
                self._cookie_ts = time.time()
                self._save_cookie_cache()

            print(f"  [Browser] Cookie berhasil diperbarui ({len(raw_cookies)} entri) ✓")
            return True
        except Exception as e:
            print(f"  [Browser] Gagal refresh cookie: {e}")
            return False

    def _prompt_manual_cookie(self):
        """Minta user input cookie manual jika auto-refresh gagal."""
        print("\n" + "=" * 65)
        print("  [PERHATIAN] Cookie GMGN diperlukan / expired.")
        print("  Langkah ambil cookie dari browser:")
        print("  1. Buka https://gmgn.ai di Chrome browser")
        print("  2. Buka DevTools (F12) -> Tab Network -> filter 'token_trades'")
        print("  3. Klik salah satu request -> Tab Headers -> Salin nilai 'cookie:'")
        print("  4. Paste di bawah ini (tekan Enter 2x setelah selesai):")
        print("=" * 65)

        lines = []
        while True:
            try:
                line = input()
                if line == "" and lines:
                    break
                if line:
                    lines.append(line)
            except EOFError:
                break

        new_cookie = " ".join(lines).strip()
        if new_cookie:
            if new_cookie.lower().startswith("cookie:"):
                new_cookie = new_cookie[7:].strip()

            with self._lock:
                self._cookie_str = new_cookie
                self._cookie_ts = time.time()
                self._save_cookie_cache()
            print("  Cookie manual tersimpan ✓\n")
        else:
            raise RuntimeError("Tidak ada cookie yang dimasukkan. Request dibatalkan.")

    def _build_headers(self, url: str, cookie_str: str) -> dict:
        return {
            "accept": "application/json, text/plain, */*",
            "accept-language": "en-US,en;q=0.9,id;q=0.8",
            "accept-encoding": "gzip, deflate, br, zstd",
            "cache-control": "no-cache",
            "pragma": "no-cache",
            "priority": "u=1, i",
            "referer": f"{GMGN_BASE_URL}/",
            "origin": GMGN_BASE_URL,
            "sec-ch-ua": '"Google Chrome";v="120", "Chromium";v="120", "Not-A.Brand";v="99"',
            "sec-ch-ua-mobile": "?0",
            "sec-ch-ua-platform": '"Windows"',
            "sec-fetch-dest": "empty",
            "sec-fetch-mode": "cors",
            "sec-fetch-site": "same-origin",
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "cookie": cookie_str,
        }

    def ensure_fresh_cookie(self, mint: Optional[str] = None):
        if self._is_cookie_stale():
            print("  [Session] Cookie belum ada atau mendekati expired, memperbarui...")
            refreshed = self._refresh_cookie_via_browser(mint)
            if not refreshed and not self._cookie_str:
                self._prompt_manual_cookie()

    def get(self, url: str, **kwargs) -> Any:
        with self._lock:
            cookie_str = self._cookie_str

        headers = self._build_headers(url, cookie_str)
        if "headers" in kwargs:
            headers.update(kwargs.pop("headers"))

        max_attempts = 5
        for attempt in range(max_attempts):
            try:
                resp = self._session.get(url, headers=headers, **kwargs)
            except Exception as e:
                print(f"  [Session] Request error: {e}, retry ke-{attempt + 1}...")
                time.sleep(2 ** attempt)
                continue

            if resp.status_code == 200:
                return resp

            if resp.status_code == 403:
                print(f"  [Session] 403 Forbidden (attempt {attempt + 1}/{max_attempts}) - Cloudflare Challenge")
                refreshed = self._refresh_cookie_via_browser()
                if not refreshed:
                    self._prompt_manual_cookie()
                with self._lock:
                    headers["cookie"] = self._cookie_str
                time.sleep(2)
                continue

            if resp.status_code == 429:
                wait_sec = 2 * (2 ** attempt)
                print(f"  [Session] 429 Too Many Requests, jeda {wait_sec} detik...")
                time.sleep(wait_sec)
                continue

            if resp.status_code == 401:
                print("  [Session] 401 Unauthorized - Session GMGN tidak valid.")
                refreshed = self._refresh_cookie_via_browser()
                if not refreshed:
                    self._prompt_manual_cookie()
                with self._lock:
                    headers["cookie"] = self._cookie_str
                time.sleep(2)
                continue

            resp.raise_for_status()

        raise RuntimeError(f"GET {url} gagal setelah {max_attempts} percobaan.")

    def close(self):
        if self._browser:
            try:
                self._browser.quit()
            except Exception:
                pass
            self._browser = None


# ══════════════════════════════════════════════════════════════════════════════
# 2. TOKEN METADATA FETCHER
# ══════════════════════════════════════════════════════════════════════════════

def fetch_token_info_gmgn(session: GMGNSession, mint: str) -> Dict[str, Any]:
    """Ambil detail token dari GMGN (creator, open timestamp, symbol, total supply)."""
    url = f"{GMGN_BASE_URL}/defi/quotation/v1/tokens/sol/{mint}"
    session.ensure_fresh_cookie(mint=mint)
    try:
        resp = session.get(url)
        payload = resp.json()
        if payload.get("code") in (0, None):
            token_data = payload.get("data", {}).get("token") or payload.get("data") or {}
            return {
                "symbol": token_data.get("symbol", ""),
                "name": token_data.get("name", ""),
                "decimals": token_data.get("decimals", 9),
                "open_timestamp": token_data.get("open_timestamp") or token_data.get("created_at") or token_data.get("launch_timestamp") or 0,
                "creator_address": token_data.get("creator") or token_data.get("creator_address") or token_data.get("dev_address") or "",
                "holder_count": token_data.get("holder_count", 0),
                "is_pump": token_data.get("is_pump", False),
                "total_supply": token_data.get("total_supply", 0),
            }
    except Exception as e:
        print(f"  [Info] Gagal mengambil metadata token via API ({e}).")
    return {}


# ══════════════════════════════════════════════════════════════════════════════
# 3. ROBUST TRADE NORMALIZER & DEEP FETCHER
# ══════════════════════════════════════════════════════════════════════════════

def _normalize_trade_record(item: dict) -> Optional[dict]:
    """Normalisasi trade item dari response GMGN menjadi struktur data seragam."""
    if not isinstance(item, dict):
        return None

    maker = (
        item.get("maker")
        or item.get("maker_address")
        or item.get("wallet")
        or item.get("address")
        or item.get("from_address")
    )
    if not maker:
        return None

    raw_event = str(
        item.get("event")
        or item.get("trade_type")
        or item.get("type")
        or item.get("direction")
        or "buy"
    ).lower()
    event = "buy" if "buy" in raw_event else "sell" if "sell" in raw_event else raw_event

    ts = item.get("timestamp") or item.get("time") or item.get("created_at") or 0
    try:
        ts = int(ts)
    except (ValueError, TypeError):
        ts = 0

    if ts <= 0:
        return None

    try:
        quote_amount = float(
            item.get("quote_amount")
            or item.get("amount_sol")
            or item.get("sol_amount")
            or item.get("quote_volume")
            or 0.0
        )
    except (ValueError, TypeError):
        quote_amount = 0.0

    try:
        base_amount = float(
            item.get("base_amount")
            or item.get("token_amount")
            or item.get("amount")
            or item.get("token_volume")
            or 0.0
        )
    except (ValueError, TypeError):
        base_amount = 0.0

    try:
        amount_usd = float(
            item.get("amount_usd")
            or item.get("usd_amount")
            or item.get("cost_usd")
            or 0.0
        )
    except (ValueError, TypeError):
        amount_usd = 0.0

    try:
        price = float(item.get("price") or item.get("price_usd") or 0.0)
    except (ValueError, TypeError):
        price = 0.0

    tx_hash = (
        item.get("tx_hash")
        or item.get("tx_id")
        or item.get("signature")
        or item.get("hash")
        or f"tx_{ts}_{maker[:8]}"
    )

    tags = item.get("maker_tags") or item.get("tags") or item.get("maker_token_tags") or []
    if isinstance(tags, str):
        tags = [tags]

    return {
        "wallet": maker,
        "direction": event,
        "sol": quote_amount,
        "token": base_amount,
        "usd": amount_usd,
        "price": price,
        "ts": ts,
        "tx_hash": tx_hash,
        "tags": list(tags),
    }


def fetch_gmgn_trades_window(
    session: GMGNSession,
    mint: str,
    start_ts: int,
    end_ts: int,
    max_pages: int = GMGN_MAX_PAGES_DEFAULT,
) -> List[Dict[str, Any]]:
    """
    Mengambil seluruh riwayat trades dalam rentang [start_ts, end_ts]
    dengan visual live progress (cakupan jam & persentase).
    """
    base_url = f"{GMGN_BASE_URL}/vas/api/v1/token_trades/sol/{mint}"
    trades: List[Dict[str, Any]] = []
    seen = set()
    cur_to = end_ts
    next_cursor = None

    total_window_sec = max(1, end_ts - start_ts)
    total_window_hours = total_window_sec / 3600.0

    start_dt_str = datetime.fromtimestamp(start_ts, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    end_dt_str = datetime.fromtimestamp(end_ts, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")

    print(f"\n  [Fetch] Memulai penarikan trades untuk {mint}")
    print(f"  [Window] Dari : {start_dt_str}")
    print(f"           Ke   : {end_dt_str} (Durasi: {total_window_hours:.1f} Jam)")

    for page in range(max_pages):
        session.ensure_fresh_cookie(mint=mint)

        params: Dict[str, Any] = {
            "device_id": session._device_id,
            "fp_did": session._fp_did,
            "client_id": session._client_id,
            "from_app": "gmgn",
            "app_ver": session._app_ver,
            "tz_name": "Asia/Jakarta",
            "tz_offset": 25200,
            "app_lang": "en-US",
            "os": "web",
            "worker": 0,
            "limit": GMGN_PAGE_LIMIT,
            "maker": "",
        }

        if next_cursor:
            params["cursor"] = next_cursor
        else:
            if start_ts > 0:
                params["from"] = start_ts
            params["to"] = cur_to

        try:
            resp = session.get(base_url, params=params)
            payload = resp.json()
        except Exception as e:
            print(f"  [Fetch] Gagal request halaman {page + 1}: {e}")
            break

        if payload.get("code") not in (0, None):
            err_msg = payload.get("msg") or payload.get("message") or "Unknown error"
            print(f"  [Fetch] GMGN API error: {err_msg}")
            break

        data_body = payload.get("data") or {}
        history = data_body.get("history") or []
        next_cursor = data_body.get("next") or data_body.get("cursor")

        if not history:
            print(f"  [Fetch] Halaman {page + 1}: Data riwayat kosong (mencapai batas awal transaksi).")
            break

        oldest_in_batch = None
        new_items_in_page = 0

        for raw_item in history:
            trade = _normalize_trade_record(raw_item)
            if not trade:
                continue

            ts = trade["ts"]
            if oldest_in_batch is None or ts < oldest_in_batch:
                oldest_in_batch = ts

            if ts < start_ts or ts > end_ts:
                continue

            dedup_key = (trade["tx_hash"], trade["direction"], trade["ts"], trade["wallet"])
            if dedup_key in seen:
                continue
            seen.add(dedup_key)

            trades.append(trade)
            new_items_in_page += 1

        current_reached_ts = oldest_in_batch if oldest_in_batch else cur_to
        covered_sec = max(0, end_ts - current_reached_ts)
        covered_hours = covered_sec / 3600.0
        progress_pct = min(100.0, max(0.0, (covered_sec / total_window_sec) * 100.0))
        current_dt_str = datetime.fromtimestamp(current_reached_ts, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")

        print(f"  [Hal {page+1:03d}] Progress: {progress_pct:5.1f}% | Sampai: {current_dt_str} "
              f"({covered_hours:4.1f}h / {total_window_hours:4.1f}h) | Terkumpul: {len(trades)} trades")

        if len(history) < GMGN_PAGE_LIMIT and not next_cursor:
            break

        if oldest_in_batch is not None and oldest_in_batch <= start_ts:
            print(f"  [Fetch] Berhasil mencapai target start_ts ({start_dt_str}) ✓")
            break

        if oldest_in_batch is not None:
            if cur_to == oldest_in_batch:
                cur_to = oldest_in_batch - 1
            else:
                cur_to = oldest_in_batch
        else:
            break

        time.sleep(0.35)

    trades.sort(key=lambda t: t["ts"])
    print(f"  [Fetch] Selesai: {len(trades)} trades terkumpul dalam window {total_window_hours:.1f} jam ✓\n")
    return trades


# ══════════════════════════════════════════════════════════════════════════════
# 4. ANALISA 48 JAM PRE-PUMP (TIMELINE + ACCUMULATORS + INSIDERS)
# ══════════════════════════════════════════════════════════════════════════════

def analyze_prepump_48h(
    trades: List[Dict[str, Any]],
    pump_ts: int,
    lookback_hours: float = 48.0,
    token_info: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Analisa komprehensif data trades 48 jam sebelum pump:
    1. Timeline Breakdown (5 periode)
    2. Ranking Top Accumulators
    3. Holding Retention Rate
    4. Dev Activity
    """
    if not trades:
        return {
            "summary": {"total_trades": 0, "msg": "Tidak ada trade yang ditemukan pada window ini."},
            "timeline_breakdown": [],
            "top_accumulators": [],
            "dev_activity": {},
            "all_wallets": [],
        }

    token_info = token_info or {}
    dev_wallet = token_info.get("creator_address", "")
    start_ts = pump_ts - int(lookback_hours * 3600)

    # 1. Timeline Bucketing
    ratio = lookback_hours / 48.0
    b_edges = [
        ("36h - 48h sebelum pump", pump_ts - int(48 * 3600 * ratio), pump_ts - int(36 * 3600 * ratio)),
        ("24h - 36h sebelum pump", pump_ts - int(36 * 3600 * ratio), pump_ts - int(24 * 3600 * ratio)),
        ("12h - 24h sebelum pump", pump_ts - int(24 * 3600 * ratio), pump_ts - int(12 * 3600 * ratio)),
        ("6h - 12h sebelum pump",  pump_ts - int(12 * 3600 * ratio), pump_ts - int(6 * 3600 * ratio)),
        ("0h - 6h sebelum pump (Front-run)", pump_ts - int(6 * 3600 * ratio), pump_ts),
    ]

    timeline = []
    for label, b_start, b_end in b_edges:
        b_trades = [t for t in trades if b_start <= t["ts"] <= b_end]
        b_buys = [t for t in b_trades if t["direction"] == "buy"]
        b_sells = [t for t in b_trades if t["direction"] == "sell"]
        b_buy_sol = sum(t["sol"] for t in b_buys)
        b_sell_sol = sum(t["sol"] for t in b_sells)
        timeline.append({
            "label": label,
            "start_ts": b_start,
            "end_ts": b_end,
            "trade_count": len(b_trades),
            "buy_count": len(b_buys),
            "sell_count": len(b_sells),
            "buy_sol": round(b_buy_sol, 3),
            "sell_sol": round(b_sell_sol, 3),
            "net_sol_inflow": round(b_buy_sol - b_sell_sol, 3),
            "unique_buyers": len(set(t["wallet"] for t in b_buys)),
        })

    # 2. Wallet Profiling
    wallets_data = defaultdict(lambda: {
        "wallet": "",
        "buy_count": 0,
        "sell_count": 0,
        "buy_sol": 0.0,
        "sell_sol": 0.0,
        "net_sol": 0.0,
        "buy_token": 0.0,
        "sell_token": 0.0,
        "net_token": 0.0,
        "first_trade_ts": 0,
        "last_trade_ts": 0,
        "tags": set(),
        "is_dev": False,
        "status": "UNKNOWN",
    })

    total_buy_sol = 0.0
    total_sell_sol = 0.0

    for t in trades:
        w = t["wallet"]
        wd = wallets_data[w]
        wd["wallet"] = w
        ts = t["ts"]
        sol = t["sol"]
        token = t["token"]

        if not wd["first_trade_ts"] or ts < wd["first_trade_ts"]:
            wd["first_trade_ts"] = ts
        if ts > wd["last_trade_ts"]:
            wd["last_trade_ts"] = ts

        for tag in t.get("tags", []):
            wd["tags"].add(tag)

        if dev_wallet and w.lower() == dev_wallet.lower():
            wd["is_dev"] = True
            wd["tags"].add("DEV")
        elif "dev" in [str(tag).lower() for tag in wd["tags"]]:
            wd["is_dev"] = True

        if t["direction"] == "buy":
            wd["buy_count"] += 1
            wd["buy_sol"] += sol
            wd["buy_token"] += token
            total_buy_sol += sol
        else:
            wd["sell_count"] += 1
            wd["sell_sol"] += sol
            wd["sell_token"] += token
            total_sell_sol += sol

    processed_wallets = []
    dev_stats = None

    for w, wd in wallets_data.items():
        wd["net_sol"] = wd["buy_sol"] - wd["sell_sol"]
        wd["net_token"] = wd["buy_token"] - wd["sell_token"]

        if wd["buy_token"] > 0:
            retention_rate = (wd["net_token"] / wd["buy_token"]) * 100.0
            wd["retention_pct"] = round(retention_rate, 1)

            if retention_rate >= 90.0:
                wd["status"] = "DIAMOND_HOLD"
            elif retention_rate >= 50.0:
                wd["status"] = "PARTIAL_HOLD"
            elif retention_rate <= 5.0 and wd["sell_count"] > 0:
                wd["status"] = "DUMPED_OUT"
            else:
                wd["status"] = "REDUCED"
        else:
            wd["retention_pct"] = 0.0
            wd["status"] = "SELL_ONLY"

        wd["avg_buy_price_sol"] = (wd["buy_sol"] / wd["buy_token"]) if wd["buy_token"] > 0 else 0.0
        wd["tags"] = sorted(list(wd["tags"]))

        if wd["is_dev"]:
            dev_stats = wd

        processed_wallets.append(wd)

    top_accumulators = sorted(
        [w for w in processed_wallets if w["net_token"] > 0],
        key=lambda x: x["net_sol"],
        reverse=True
    )[:25]

    summary = {
        "total_trades": len(trades),
        "unique_wallets": len(wallets_data),
        "total_buy_sol": round(total_buy_sol, 3),
        "total_sell_sol": round(total_sell_sol, 3),
        "net_sol_inflow": round(total_buy_sol - total_sell_sol, 3),
        "buy_trade_count": sum(1 for t in trades if t["direction"] == "buy"),
        "sell_trade_count": sum(1 for t in trades if t["direction"] == "sell"),
        "pump_timestamp": pump_ts,
        "pump_datetime_utc": datetime.fromtimestamp(pump_ts, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
        "start_datetime_utc": datetime.fromtimestamp(start_ts, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
        "lookback_hours": lookback_hours,
    }

    return {
        "summary": summary,
        "timeline_breakdown": timeline,
        "top_accumulators": top_accumulators,
        "dev_activity": dev_stats or {"status": "NO_DEV_TRADES_FOUND", "is_dev": False},
        "all_wallets": processed_wallets,
    }


def print_prepump_48h_report(analysis: Dict[str, Any], mint: str = ""):
    """Cetak laporan visual analisa 48 Jam Pre-Pump di terminal."""
    s = analysis.get("summary", {})
    if not s or s.get("total_trades", 0) == 0:
        print("  [Report] Tidak ada data trades pada periode ini.")
        return

    print("\n" + "═" * 84)
    print(f"  📈 LAPORAN ANALISA {s.get('lookback_hours', 48):.0f} JAM PRE-PUMP (MINT: {mint or 'N/A'})")
    print("═" * 84)
    print(f"  • Titik Pump (Waktu Target) : {s.get('pump_datetime_utc')}")
    print(f"  • Window Analisa Mulai Dari : {s.get('start_datetime_utc')}")
    print(f"  • Total Transaksi           : {s.get('total_trades')} (Buys: {s.get('buy_trade_count')} | Sells: {s.get('sell_trade_count')})")
    print(f"  • Total Volume SOL          : Buy {s.get('total_buy_sol')} SOL | Sell {s.get('total_sell_sol')} SOL")
    print(f"  • Net SOL Inflow Akumulasi  : {s.get('net_sol_inflow')} SOL")
    print(f"  • Jumlah Wallet Unik        : {s.get('unique_wallets')} wallets")

    # ── Timeline Section ──────────────────────────────────────────────────────
    print("\n" + "─" * 84)
    print("  ⏳ TIMELINE INFLOW AKUMULASI (PERIODE MUNDUR DARI TITIK PUMP):")
    print(f"  {'Periode Waktu':<35} | {'Trades':<7} | {'Buy SOL':<9} | {'Sell SOL':<9} | {'Net Inflow':<11} | {'Buyers'}")
    print("  " + "-" * 80)
    for b in analysis.get("timeline_breakdown", []):
        inflow_str = f"+{b['net_sol_inflow']}" if b['net_sol_inflow'] >= 0 else f"{b['net_sol_inflow']}"
        print(f"  {b['label']:<35} | {b['trade_count']:<7} | {b['buy_sol']:<9.2f} | {b['sell_sol']:<9.2f} | {inflow_str:<11} | {b['unique_buyers']}")

    # ── Dev Activity ──────────────────────────────────────────────────────────
    print("\n" + "─" * 84)
    dev = analysis.get("dev_activity", {})
    if dev.get("is_dev"):
        print(f"  👨‍💻 DEV WALLET ACTIVITY ({dev.get('wallet')[:8]}...{dev.get('wallet')[-6:]}):")
        print(f"     Status: {dev.get('status')} | Net SOL: {round(dev.get('net_sol', 0), 3)} SOL | "
              f"Buys: {dev.get('buy_count')} ({round(dev.get('buy_sol', 0), 2)} SOL) | Sells: {dev.get('sell_count')}")
    else:
        print("  👨‍💻 DEV WALLET ACTIVITY : Tidak ada aktivitas trade dari wallet Dev dalam window ini.")

    # ── Top Accumulators ──────────────────────────────────────────────────────
    print("\n" + "─" * 84)
    print("  🏆 TOP 10 AKUMULATOR TERBESAR (Kandidat Insiders / Smart Money Pembeli Awal):")
    print(f"  {'Wallet':<18} | {'Net SOL':<9} | {'Buys':<5} | {'Sells':<5} | {'Hold %':<7} | {'Status':<13} | {'Tags'}")
    print("  " + "-" * 80)
    for acc in analysis.get("top_accumulators", [])[:10]:
        w_short = f"{acc['wallet'][:6]}...{acc['wallet'][-4:]}"
        tags_str = ",".join(acc.get("tags", []))[:18] or "-"
        hold_str = f"{acc.get('retention_pct', 0):.0f}%"
        print(f"  {w_short:<18} | {acc['net_sol']:<9.3f} | {acc['buy_count']:<5} | {acc['sell_count']:<5} | "
              f"{hold_str:<7} | {acc['status']:<13} | {tags_str}")

    print("═" * 84 + "\n")


# ══════════════════════════════════════════════════════════════════════════════
# 5. CSV & JSON EXPORTERS
# ══════════════════════════════════════════════════════════════════════════════

def export_trades_to_csv(trades: List[Dict[str, Any]], filepath: str):
    """Ekspor seluruh raw trades ke file CSV."""
    if not trades:
        return
    fieldnames = ["ts", "datetime_utc", "wallet", "direction", "sol", "token", "usd", "price", "tx_hash", "tags"]
    with open(filepath, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for t in trades:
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
    print(f"  [Export] File CSV Transaksi tersimpan: {filepath} ✓")


def export_accumulators_to_csv(accumulators: List[Dict[str, Any]], filepath: str):
    """Ekspor daftar top akumulator ke file CSV."""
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
    print(f"  [Export] File CSV Akumulator tersimpan: {filepath} ✓")


# ══════════════════════════════════════════════════════════════════════════════
# 6. HIGH-LEVEL API: FETCH 48H PRE-PUMP DATA
# ══════════════════════════════════════════════════════════════════════════════

_GMGN_SESSION: Optional[GMGNSession] = None

def get_gmgn_session(initial_cookie: str = "") -> GMGNSession:
    """Dapatkan instance singleton GMGNSession."""
    global _GMGN_SESSION
    if _GMGN_SESSION is None:
        _GMGN_SESSION = GMGNSession(initial_cookie=initial_cookie)
    return _GMGN_SESSION


def fetch_prepump_48h(
    mint: str,
    pump_time: Union[str, int, float, datetime],
    lookback_hours: float = 48.0,
    tz_name: str = "Asia/Jakarta",
    save_json_path: Optional[str] = None,
    save_csv_prefix: Optional[str] = None,
    initial_cookie: str = "",
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """
    Fungsi utama untuk mengambil data 48 jam sebelum pump pada tanggal yang ditentukan.
    """
    pump_ts = parse_datetime_to_ts(pump_time, tz_name=tz_name)
    start_ts = pump_ts - int(lookback_hours * 3600)

    session = get_gmgn_session(initial_cookie=initial_cookie)
    token_info = fetch_token_info_gmgn(session, mint)

    trades = fetch_gmgn_trades_window(
        session=session,
        mint=mint,
        start_ts=start_ts,
        end_ts=pump_ts,
    )

    analysis = analyze_prepump_48h(
        trades=trades,
        pump_ts=pump_ts,
        lookback_hours=lookback_hours,
        token_info=token_info,
    )

    if save_json_path:
        try:
            with open(save_json_path, "w", encoding="utf-8") as f:
                json.dump({
                    "mint": mint,
                    "summary": analysis["summary"],
                    "timeline_breakdown": analysis["timeline_breakdown"],
                    "top_accumulators": analysis["top_accumulators"],
                    "dev_activity": analysis["dev_activity"],
                    "trades_count": len(trades),
                    "trades": trades,
                }, f, indent=2)
            print(f"  [Save] Data berhasil disimpan ke JSON: {save_json_path} ✓")
        except Exception as e:
            print(f"  [Save] Gagal menyimpan file JSON: {e}")

    if save_csv_prefix:
        trades_csv = f"{save_csv_prefix}_trades.csv"
        accumulators_csv = f"{save_csv_prefix}_accumulators.csv"
        export_trades_to_csv(trades, trades_csv)
        export_accumulators_to_csv(analysis.get("top_accumulators", []), accumulators_csv)

    return trades, analysis


# ══════════════════════════════════════════════════════════════════════════════
# 7. CLI RUNNER
# ══════════════════════════════════════════════════════════════════════════════

if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Tarik data 48 jam trades pre-pump dari GMGN.")
    parser.add_argument("mint", nargs="?", default="DLWqN3x3wpEQiPPmnxB8rx3g6jQguEcmzjqbpBD7w8yT", help="Token Mint Solana")
    parser.add_argument("--pump-time", default="2026-04-23 15:30:00", help="Waktu pump (cth: '2026-04-23 15:30:00' atau Unix TS)")
    parser.add_argument("--lookback", type=float, default=48.0, help="Jumlah jam mundur sebelum pump (default: 48)")
    parser.add_argument("--tz", default="Asia/Jakarta", help="Timezone waktu input (default: Asia/Jakarta)")
    parser.add_argument("--save", default=None, help="Simpan output ke file JSON")
    parser.add_argument("--csv", default=None, help="Prefix nama file untuk ekspor CSV (cth: 'hasil_48h')")

    args = parser.parse_args()

    print("=" * 70)
    print("  🚀 GMGN 48-HOUR PRE-PUMP DATA EXTRACTOR & ANALYZER")
    print("=" * 70)
    print(f"  Mint Token : {args.mint}")
    print(f"  Waktu Pump : {args.pump_time} ({args.tz})")
    print(f"  Lookback   : {args.lookback} Jam")
    print("=" * 70)

    sess = get_gmgn_session()
    try:
        trades, analysis = fetch_prepump_48h(
            mint=args.mint,
            pump_time=args.pump_time,
            lookback_hours=args.lookback,
            tz_name=args.tz,
            save_json_path=args.save,
            save_csv_prefix=args.csv,
        )

        print_prepump_48h_report(analysis, mint=args.mint)
    except Exception as exc:
        print(f"\n[Error] Gagal menjalankan ekstraksi: {exc}")
    finally:
        sess.close()
