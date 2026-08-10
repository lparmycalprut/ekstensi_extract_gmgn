/**
 * GMGN Auto-Sniffer, Multi-Day CVD Analyzer & Pre-Pump Buy Decision Matrix (Chrome Extension v19.0)
 * 
 * Fitur Lengkap:
 * 1. MATRIKS ANALISA CVD MULTI-HARI (DAY-BY-DAY PROGRESSION):
 *    - Memecah data beberapa hari menjadi tabel harian lengkap (Volume, Delta Volume %, Net Delta SOL, Running CVD, Status CVD Harian).
 *    - Deteksi otomatis fase: 'DATAR/PENYERAPAN', 'KERING/TEST SUPLAI (LPS)', 'NAIK TAJAM/MARK-UP', 'TURUN/DISTRIBUSI'.
 * 2. KESIMPULAN SINYAL KEPUTUSAN BELI:
 *    - '🚀 SUDAH BISA IKUT BELI (FASE MARK-UP TERKONFIRMASI)'
 *    - '👀 WATCHLIST UTAMA / SIAPKAN AMUNISI (FASE SUPLAI KERING)'
 *    - '⏳ WAIT & SEE (FASE PENYERAPAN AWAL)'
 *    - '❌ BELUM BISA BELI (FASE DISTRIBUSI/DUMP)'
 * 3. RETENSI MULTI-HARI AKUMULATOR: Melacak apakah pembeli hari awal masih menahan koin sampai hari terakhir.
 * 4. ANALISA TOP 100 HOLDERS: % Pure Accumulator (Jual <= 10%) & % Total Supply Terkunci.
 * 5. JENDELA DRAGGABLE: Bebas digeser ke mana saja di layar.
 * 6. MURNI BUY & SELL (Abaikan Add/Remove/Transfer) + Sanitizer Nilai SOL/USD.
 */

(function () {
  'use strict';

  if (window.__gmgnSnifferInjected) return;
  window.__gmgnSnifferInjected = true;

  let isAutoFetching = false;
  let isAutoScrolling = false;
  let shouldStop = false;
  let scrollInterval = null;
  let activeApiBaseUrl = null;
  let activeApiParams = null;
  let detectedFromTs = null;
  let detectedToTs = null;
  let lastCapturedCursor = null;
  const capturedTrades = new Map();
  let cachedHolders = [];

  // ══════════════════════════════════════════════════════════════════════════
  // 1. AUTO-INTERCEPT REQUESTS (HANYA BUY & SELL MURNI)
  // ══════════════════════════════════════════════════════════════════════════

  function handleInterceptionData(json, url) {
    if (!json || typeof json !== 'object') return;

    try {
      const urlObj = new URL(url, window.location.origin);
      activeApiBaseUrl = urlObj.pathname;
      activeApiParams = new URLSearchParams(urlObj.search);

      const fromParam = activeApiParams.get("from");
      const toParam = activeApiParams.get("to");
      const cursorParam = activeApiParams.get("cursor");

      const newFrom = fromParam && parseInt(fromParam) > 0 ? parseInt(fromParam) : null;
      const newTo = toParam && parseInt(toParam) > 0 ? parseInt(toParam) : null;

      // Jika filter tanggal di GMGN berubah, bersihkan data lama agar murni tanggal baru
      if (newFrom !== detectedFromTs || newTo !== detectedToTs) {
        if (newFrom !== null && newTo !== null) {
          detectedFromTs = newFrom;
          detectedToTs = newTo;
          capturedTrades.clear();
          updateFilterDetectionLabel();
        }
      }

      if (cursorParam) lastCapturedCursor = cursorParam;
    } catch (e) {}

    const history = (json.data && json.data.history) || json.history || (Array.isArray(json) ? json : []);
    const nextCursor = (json.data && json.data.next) || json.next || null;
    if (nextCursor) lastCapturedCursor = nextCursor;

    if (history.length) {
      processHistoryItems(history);
    }
  }

  function processHistoryItems(history) {
    if (!Array.isArray(history) || !history.length) return 0;

    let addedCount = 0;
    for (const item of history) {
      if (!item || !item.maker) continue;

      const rawEvent = String(item.event || item.type || item.trade_type || "").toLowerCase().trim();

      // HANYA MEREKAM TRANSAKSI MURNI 'BUY' DAN 'SELL'
      if (rawEvent !== "buy" && rawEvent !== "sell") {
        continue;
      }
      const event = rawEvent;
      const ts = parseInt(item.timestamp || 0);

      // Filter ketat rentang tanggal agar hari lain tidak ikut masuk
      if (detectedFromTs && detectedFromTs > 0 && ts < detectedFromTs) continue;
      if (detectedToTs && detectedToTs > 0 && ts > detectedToTs) continue;

      let quoteAmount = parseFloat(item.quote_amount || 0);
      const baseAmount = parseFloat(item.base_amount || 0);
      let amountUsd = parseFloat(item.amount_usd || 0);
      const priceUsd = parseFloat(item.price_usd || item.price || 0);

      // Validasi USD jika kosong
      if (amountUsd <= 0 && baseAmount > 0 && priceUsd > 0) {
        amountUsd = baseAmount * priceUsd;
      }

      // Auto-Sanitizer untuk mengatasi bug glitch quote_amount dari GMGN
      if (amountUsd > 0 && quoteAmount > 0) {
        const impliedSolPrice = amountUsd / quoteAmount;
        if (impliedSolPrice < 10.0 || impliedSolPrice > 500.0) {
          quoteAmount = amountUsd / 160.0;
        }
      }

      const txHash = item.tx_hash || item.signature || `id_${item.id || Math.random()}`;
      const dedupKey = `${txHash}_${event}_${ts}_${item.maker}`;

      if (!capturedTrades.has(dedupKey)) {
        const tags = [
          ...(Array.isArray(item.maker_tags) ? item.maker_tags : []),
          ...(Array.isArray(item.maker_token_tags) ? item.maker_token_tags : []),
          ...(Array.isArray(item.maker_event_tags) ? item.maker_event_tags : [])
        ];

        capturedTrades.set(dedupKey, {
          maker: item.maker,
          event: event,
          sol: quoteAmount,
          token: baseAmount,
          usd: amountUsd,
          price: priceUsd,
          ts: ts,
          tx_hash: txHash,
          id: item.id || "",
          balance: parseFloat(item.balance || 0),
          realized_profit: parseFloat(item.realized_profit || 0),
          total_trade: parseInt(item.total_trade || 0),
          tags: Array.from(new Set(tags))
        });
        addedCount++;
      }
    }

    if (addedCount > 0) {
      updateUI();
    }
    return addedCount;
  }

  // Intercept window.fetch
  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await originalFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      if (url.includes('token_trades') || url.includes('trades')) {
        const clone = response.clone();
        clone.json().then(data => handleInterceptionData(data, url)).catch(() => {});
      } else if (url.includes('token_holders') || url.includes('holders')) {
        const clone = response.clone();
        clone.json().then(data => {
          const list = (data && data.data && (data.data.list || data.data.holders || data.data.rank)) || (data && data.list) || [];
          if (Array.isArray(list) && list.length) cachedHolders = list;
        }).catch(() => {});
      }
    } catch (e) {}
    return response;
  };

  // Intercept XMLHttpRequest
  const originalXhrOpen = XMLHttpRequest.prototype.open;
  const originalXhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this._url = url;
    return originalXhrOpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      try {
        if (this._url && (this._url.includes('token_trades') || this._url.includes('trades'))) {
          const data = JSON.parse(this.responseText);
          handleInterceptionData(data, this._url);
        } else if (this._url && (this._url.includes('token_holders') || this._url.includes('holders'))) {
          const data = JSON.parse(this.responseText);
          const list = (data && data.data && (data.data.list || data.data.holders || data.data.rank)) || (data && data.list) || [];
          if (Array.isArray(list) && list.length) cachedHolders = list;
        }
      } catch (e) {}
    });
    return originalXhrSend.apply(this, args);
  };

  // ══════════════════════════════════════════════════════════════════════════
  // 2. FETCH TOP 100 HOLDERS & ANALISA SUPPLY LOCK
  // ══════════════════════════════════════════════════════════════════════════

  async function fetchTopHoldersData(mint) {
    if (cachedHolders.length >= 50) return cachedHolders;
    try {
      const url = `/vas/api/v1/token_holders/sol/${mint}?limit=100&cost=20&orderby=amount_percentage&direction=desc`;
      const resp = await fetch(url, {
        method: "GET",
        credentials: "include",
        headers: { "accept": "application/json, text/plain, */*" }
      });
      if (resp.ok) {
        const json = await resp.json();
        const list = (json && json.data && (json.data.list || json.data.holders || json.data.rank)) || (json && json.list) || [];
        if (Array.isArray(list) && list.length) {
          cachedHolders = list;
          return list;
        }
      }
    } catch (e) {}
    return cachedHolders;
  }

  function analyzeHoldersStructure(holdersList) {
    if (!Array.isArray(holdersList) || !holdersList.length) {
      return {
        totalChecked: 0,
        pureAccumulatorsCount: 0,
        pureAccumulatorsPct: 0,
        lockedSupplyPct: 0,
        totalHoldersUsd: 0,
        holdersParsed: []
      };
    }

    let pureAccumulatorsCount = 0;
    let lockedSupplyPct = 0;
    let totalHoldersUsd = 0;

    const holdersParsed = holdersList.map((h, idx) => {
      const wallet = h.address || h.wallet || h.maker || h.account || `Holder_${idx + 1}`;
      const balance = parseFloat(h.amount_cur || h.balance || h.token_amount || 0);
      const balancePct = parseFloat(h.amount_percentage || h.holding_rate || h.balance_pct || 0);
      const usdVal = parseFloat(h.usd_value || h.balance_usd || h.value_usd || 0);
      const bought = parseFloat(h.history_bought_amount || h.total_bought || balance || 0);
      const sold = parseFloat(h.history_sold_amount || h.total_sold || 0);
      const profitUsd = parseFloat(h.realized_profit || 0);

      const tags = [
        ...(Array.isArray(h.tags) ? h.tags : []),
        ...(Array.isArray(h.maker_token_tags) ? h.maker_token_tags : [])
      ];

      totalHoldersUsd += usdVal;

      const sellPct = bought > 0 ? (sold / bought) * 100 : 0;
      const holdPct = Math.max(0, 100 - sellPct);

      // Kriteria Pure Accumulator: Jual <= 10% (Hold >= 90%)
      const isPureAccumulator = sellPct <= 10.0;
      if (isPureAccumulator) {
        pureAccumulatorsCount++;
        lockedSupplyPct += balancePct;
      }

      let status = "REDUCED";
      if (sellPct <= 10.0) status = "PURE_ACCUMULATOR (Hold >=90%)";
      else if (sellPct <= 50.0) status = "PARTIAL_HOLD (Hold >=50%)";
      else if (sellPct >= 90.0) status = "DUMPED_OUT (Jual >=90%)";

      return {
        rank: idx + 1,
        wallet: wallet,
        balancePct: balancePct,
        usdVal: usdVal,
        balance: balance,
        bought: bought,
        sold: sold,
        sellPct: sellPct,
        holdPct: holdPct,
        isPureAccumulator: isPureAccumulator,
        status: status,
        profitUsd: profitUsd,
        tags: Array.from(new Set(tags))
      };
    });

    const pureAccumulatorsPct = holdersList.length > 0 ? (pureAccumulatorsCount / holdersList.length) * 100 : 0;

    return {
      totalChecked: holdersList.length,
      pureAccumulatorsCount: pureAccumulatorsCount,
      pureAccumulatorsPct: pureAccumulatorsPct,
      lockedSupplyPct: lockedSupplyPct,
      totalHoldersUsd: totalHoldersUsd,
      holdersParsed: holdersParsed
    };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // 3. AUTO-SCROLL DENGAN COOLDOWN & DRAGGABLE UI
  // ══════════════════════════════════════════════════════════════════════════

  function getCooldownDelayMs() {
    const el = document.getElementById("gmgn-cooldown-select");
    return el ? parseInt(el.value) : 700;
  }

  function findScrollContainer() {
    const candidates = document.querySelectorAll('div, main, section, [class*="table"], [class*="list"], [class*="virtual"], [class*="body"]');
    let best = null;
    let maxScroll = 0;

    for (const el of candidates) {
      const style = window.getComputedStyle(el);
      const isScrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 50;
      if (isScrollable && el.scrollHeight > maxScroll) {
        maxScroll = el.scrollHeight;
        best = el;
      }
    }
    return best || window;
  }

  function startPhysicalAutoScroll() {
    isAutoScrolling = true;
    const cooldownMs = getCooldownDelayMs();
    let scrollTarget = findScrollContainer();
    let noNewCount = 0;
    let lastSize = capturedTrades.size;

    const mainBtn = document.getElementById("gmgn-btn-scroll");
    const statusDot = document.getElementById("gmgn-status-dot");
    const statusText = document.getElementById("gmgn-status-text");

    mainBtn.className = "gmgn-btn-main gmgn-btn-stop";
    mainBtn.innerHTML = `<span>⏹ STOP Auto-Scroll</span>`;
    statusDot.className = "gmgn-dot-status gmgn-dot-active";
    statusText.innerText = `SCROLLING (${cooldownMs}ms)...`;
    statusText.style.color = "#10b981";

    if (scrollInterval) clearInterval(scrollInterval);
    scrollInterval = setInterval(() => {
      if (!isAutoScrolling) {
        clearInterval(scrollInterval);
        return;
      }

      if (scrollTarget === window || !scrollTarget.scrollTop) {
        window.scrollBy({ top: 450, behavior: 'smooth' });
      } else {
        scrollTarget.scrollTop += 450;
      }

      if (capturedTrades.size === lastSize) {
        noNewCount++;
        if (scrollTarget !== window && scrollTarget.scrollTop) {
          scrollTarget.scrollTop = scrollTarget.scrollHeight;
        }
        window.scrollTo(0, document.body.scrollHeight);

        if (noNewCount >= 16) {
          stopPhysicalAutoScroll(true);
        }
      } else {
        noNewCount = 0;
        lastSize = capturedTrades.size;
      }

      updateUI();
    }, cooldownMs);
  }

  function stopPhysicalAutoScroll(isMentok = false) {
    isAutoScrolling = false;
    if (scrollInterval) {
      clearInterval(scrollInterval);
      scrollInterval = null;
    }

    const mainBtn = document.getElementById("gmgn-btn-scroll");
    const statusDot = document.getElementById("gmgn-status-dot");
    const statusText = document.getElementById("gmgn-status-text");
    const dlBtn = document.getElementById("gmgn-btn-dl-cvd");

    if (mainBtn) {
      mainBtn.className = "gmgn-btn-main gmgn-btn-start";
      mainBtn.innerHTML = `<span>⚡ Mulai Auto-Scroll (Buy/Sell)</span>`;
    }
    if (statusDot) statusDot.className = "gmgn-dot-status";

    if (statusText) {
      if (isMentok) {
        statusText.innerText = `MENTOK (HABIS: ${capturedTrades.size} TX)`;
        statusText.style.color = "#38bdf8";
      } else {
        statusText.innerText = `PAUSED (${capturedTrades.size} TX)`;
        statusText.style.color = "#9ca3af";
      }
    }

    if (dlBtn) dlBtn.disabled = capturedTrades.size === 0;
    updateUI();
  }

  async function startAutoFetchBackground() {
    const mint = getMintFromUrl();
    if (!mint) {
      alert("Token Mint tidak terdeteksi.");
      return;
    }

    const cooldownMs = getCooldownDelayMs();
    isAutoFetching = true;
    shouldStop = false;

    const bgBtn = document.getElementById("gmgn-btn-fetch-bg");
    const statusDot = document.getElementById("gmgn-status-dot");
    const statusText = document.getElementById("gmgn-status-text");
    const dlBtn = document.getElementById("gmgn-btn-dl-cvd");

    bgBtn.className = "gmgn-sniff-btn-secondary gmgn-btn-stop";
    bgBtn.innerHTML = `<span>⏹ STOP Fetch</span>`;
    statusDot.className = "gmgn-dot-status gmgn-dot-active";
    statusText.innerText = `FETCHING (${cooldownMs}ms)...`;
    statusText.style.color = "#10b981";

    let currentCursor = lastCapturedCursor || null;
    let pageCount = 0;
    let emptyCount = 0;
    const baseUrl = activeApiBaseUrl || `/vas/api/v1/token_trades/sol/${mint}`;

    try {
      while (!shouldStop) {
        pageCount++;
        statusText.innerText = `Hal ${pageCount} (${capturedTrades.size} Buy/Sell)...`;

        const queryParams = new URLSearchParams(activeApiParams || "");
        queryParams.set("limit", "50");
        if (currentCursor) {
          queryParams.set("cursor", currentCursor);
        }

        const fetchUrl = `${baseUrl}?${queryParams.toString()}`;

        const resp = await fetch(fetchUrl, {
          method: "GET",
          credentials: "include",
          headers: { "accept": "application/json, text/plain, */*" }
        });

        if (resp.status === 429) {
          statusText.innerText = "Rate limit, jeda 2.5 detik...";
          await new Promise(r => setTimeout(r, 2500));
          continue;
        }

        if (!resp.ok) throw new Error(`HTTP Error ${resp.status}`);

        const json = await resp.json();
        const history = (json.data && json.data.history) || [];
        const nextCursor = (json.data && json.data.next) || null;

        if (!history.length) {
          emptyCount++;
          if (emptyCount >= 2 || !nextCursor) {
            console.log("[Auto-Fetch] Seluruh data pada tanggal filter GMGN sudah habis.");
            break;
          }
        } else {
          emptyCount = 0;
          processHistoryItems(history);
        }

        let oldestInBatch = Infinity;
        for (const item of history) {
          const ts = parseInt(item.timestamp || 0);
          if (ts && ts < oldestInBatch) oldestInBatch = ts;
        }

        if (detectedFromTs && detectedFromTs > 0 && oldestInBatch !== Infinity && oldestInBatch < detectedFromTs) {
          break;
        }

        if (!nextCursor || nextCursor === currentCursor) {
          break;
        }

        currentCursor = nextCursor;
        await new Promise(r => setTimeout(r, cooldownMs));
      }

      statusText.innerText = `SELESAI! (${capturedTrades.size} TX)`;
      statusText.style.color = "#38bdf8";
    } catch (err) {
      statusText.innerText = `Status: ${err.message}`;
    } finally {
      isAutoFetching = false;
      bgBtn.className = "gmgn-sniff-btn-secondary";
      bgBtn.innerHTML = `<span>⚡ Fast Auto-Fetch (Background)</span>`;
      statusDot.className = "gmgn-dot-status";
      dlBtn.disabled = capturedTrades.size === 0;
      updateUI();
    }
  }

  function updateFilterDetectionLabel() {
    const rangeEl = document.getElementById("gmgn-badge-range");
    if (!rangeEl) return;

    if (detectedFromTs && detectedToTs) {
      const dFrom = new Date(detectedFromTs * 1000).toLocaleString();
      const dTo = new Date(detectedToTs * 1000).toLocaleString();
      rangeEl.innerHTML = `🟢 <b>Filter GMGN Terdeteksi:</b><br><span style="color:#10b981; font-weight:700;">${dFrom} ➔ ${dTo}</span>`;
    } else if (detectedFromTs) {
      const dFrom = new Date(detectedFromTs * 1000).toLocaleString();
      rangeEl.innerHTML = `🟢 <b>Filter GMGN Terdeteksi:</b><br>Mulai: ${dFrom}`;
    } else {
      rangeEl.innerHTML = `🟡 <b>Siap:</b> Set tanggal di GMGN untuk otomatis mendeteksi.`;
    }
  }

  function getCleanFilteredTrades() {
    const result = [];
    for (const t of capturedTrades.values()) {
      if (t.event !== "buy" && t.event !== "sell") continue;
      if (detectedFromTs && detectedFromTs > 0 && t.ts < detectedFromTs) continue;
      if (detectedToTs && detectedToTs > 0 && t.ts > detectedToTs) continue;
      result.push(t);
    }
    result.sort((a, b) => a.ts - b.ts);
    return result;
  }

  function updateUI() {
    const filtered = getCleanFilteredTrades();
    const countEl = document.getElementById("gmgn-badge-count");
    if (countEl) {
      countEl.innerText = `${filtered.length.toLocaleString()} Buy/Sell`;
    }

    const cvdEl = document.getElementById("gmgn-badge-cvd");
    const volEl = document.getElementById("gmgn-badge-vol");

    if (cvdEl && volEl) {
      let buySol = 0, sellSol = 0;
      for (const t of filtered) {
        if (t.event === "buy") buySol += t.sol;
        else if (t.event === "sell") sellSol += t.sol;
      }
      const cvdSol = buySol - sellSol;
      cvdEl.innerText = `CVD: ${cvdSol >= 0 ? "+" : ""}${cvdSol.toFixed(2)} SOL`;
      cvdEl.style.color = cvdSol >= 0 ? "#10b981" : "#ef4444";
      volEl.innerText = `Vol: ${(buySol + sellSol).toFixed(2)} SOL`;
    }
  }

  function makeWidgetDraggable(widget, handle) {
    let isDragging = false;
    let startX = 0, startY = 0;
    let initLeft = 0, initTop = 0;

    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || e.target.tagName === "BUTTON" || e.target.tagName === "SELECT") return;
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;

      const rect = widget.getBoundingClientRect();
      initLeft = rect.left;
      initTop = rect.top;

      widget.style.right = "auto";
      widget.style.bottom = "auto";
      widget.style.left = `${initLeft}px`;
      widget.style.top = `${initTop}px`;

      handle.style.cursor = "grabbing";
      e.preventDefault();
    });

    document.addEventListener("mousemove", (e) => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      widget.style.left = `${Math.max(10, Math.min(window.innerWidth - widget.offsetWidth - 10, initLeft + dx))}px`;
      widget.style.top = `${Math.max(10, Math.min(window.innerHeight - widget.offsetHeight - 10, initTop + dy))}px`;
    });

    document.addEventListener("mouseup", () => {
      if (isDragging) {
        isDragging = false;
        handle.style.cursor = "grab";
      }
    });
  }

  function executeCleanReset() {
    capturedTrades.clear();
    lastCapturedCursor = null;
    detectedFromTs = null;
    detectedToTs = null;
    activeApiParams = null;
    activeApiBaseUrl = null;
    isAutoScrolling = false;
    isAutoFetching = false;

    if (scrollInterval) {
      clearInterval(scrollInterval);
      scrollInterval = null;
    }

    updateUI();

    const dlBtn = document.getElementById("gmgn-btn-dl-cvd");
    if (dlBtn) dlBtn.disabled = true;

    const statusDot = document.getElementById("gmgn-status-dot");
    if (statusDot) statusDot.className = "gmgn-dot-status";

    const statusText = document.getElementById("gmgn-status-text");
    if (statusText) {
      statusText.innerText = "IDLE (Reset Bersih)";
      statusText.style.color = "#9ca3af";
    }

    const rangeEl = document.getElementById("gmgn-badge-range");
    if (rangeEl) {
      rangeEl.innerHTML = `🟡 <b>Data Direset Bersih:</b><br>Set tanggal baru di GMGN atau scroll sedikit untuk re-sync.`;
    }
  }

  function injectWidget() {
    if (document.getElementById("gmgn-sniffer-widget")) return;

    const style = document.createElement("style");
    style.textContent = `
      #gmgn-sniffer-widget {
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 9999999;
        background: #111827;
        border: 1px solid #374151;
        border-radius: 14px;
        padding: 14px 16px;
        box-shadow: 0 14px 40px rgba(0,0,0,0.8);
        color: #f3f4f6;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 330px;
        user-select: none;
      }
      .gmgn-sniff-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        border-bottom: 1px solid #374151;
        padding-bottom: 8px;
        cursor: grab;
      }
      .gmgn-sniff-header:active { cursor: grabbing; }
      .gmgn-sniff-title {
        font-size: 13px;
        font-weight: 700;
        color: #ffffff;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .gmgn-dot-status {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        display: inline-block;
        background: #6b7280;
      }
      .gmgn-dot-active {
        background: #10b981 !important;
        box-shadow: 0 0 10px #10b981;
        animation: gmgnBlink 1s infinite;
      }
      @keyframes gmgnBlink {
        0% { opacity: 0.3; }
        50% { opacity: 1; }
        100% { opacity: 0.3; }
      }
      .gmgn-sniff-stats {
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        font-weight: 600;
        background: #1f2937;
        padding: 7px 10px;
        border-radius: 6px;
      }
      .gmgn-date-range {
        font-size: 10px;
        color: #9ca3af;
        text-align: center;
        line-height: 1.4;
        background: #1f2937;
        padding: 6px 8px;
        border-radius: 6px;
      }
      .gmgn-cooldown-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11px;
        color: #9ca3af;
        background: #1f2937;
        padding: 5px 8px;
        border-radius: 6px;
      }
      .gmgn-cooldown-row select {
        background: #111827;
        border: 1px solid #4b5563;
        color: #ffffff;
        border-radius: 4px;
        padding: 2px 6px;
        font-size: 11px;
        outline: none;
      }
      .gmgn-btn-group { display: flex; flex-direction: column; gap: 6px; }
      .gmgn-btn-main {
        color: #ffffff;
        border: none;
        border-radius: 8px;
        padding: 11px 14px;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        transition: all 0.2s;
      }
      .gmgn-btn-start {
        background: linear-gradient(135deg, #10b981 0%, #059669 100%);
        box-shadow: 0 4px 14px rgba(16, 185, 129, 0.3);
      }
      .gmgn-btn-start:hover { background: #059669; }
      .gmgn-btn-stop {
        background: #ef4444 !important;
        box-shadow: 0 4px 14px rgba(239, 68, 68, 0.4);
      }
      .gmgn-btn-stop:hover { background: #dc2626 !important; }
      .gmgn-sniff-btn-download {
        background: #1f2937;
        border: 1px solid #10b981;
        color: #f3f4f6;
        border-radius: 6px;
        padding: 9px 12px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        transition: all 0.15s;
      }
      .gmgn-sniff-btn-download:hover { background: #10b981; color: #ffffff; }
      .gmgn-sniff-btn-download:disabled {
        border-color: #4b5563;
        color: #6b7280;
        cursor: not-allowed;
        background: #111827;
      }
      .gmgn-sniff-btn-secondary {
        background: #1f2937;
        border: 1px solid #374151;
        color: #e5e7eb;
        border-radius: 6px;
        padding: 6px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
      }
      .gmgn-sniff-btn-secondary:hover { background: #374151; }
    `;
    document.head.appendChild(style);

    const widget = document.createElement("div");
    widget.id = "gmgn-sniffer-widget";
    widget.innerHTML = `
      <div class="gmgn-sniff-header" id="gmgn-sniff-drag-header" title="Klik & geser untuk memindahkan posisi jendela">
        <div class="gmgn-sniff-title">
          <span style="color:#9ca3af; font-size:14px;">⠿</span>
          <span id="gmgn-status-dot" class="gmgn-dot-status"></span>
          <span id="gmgn-status-text" style="font-size: 12px; color: #9ca3af;">IDLE (Siap)</span>
        </div>
        <span style="font-size: 11px; font-weight: 700; color: #10b981;" id="gmgn-badge-count">0 Buy/Sell</span>
      </div>

      <div class="gmgn-sniff-stats">
        <span id="gmgn-badge-cvd" style="color: #10b981;">CVD: +0.00 SOL</span>
        <span id="gmgn-badge-vol" style="color: #9ca3af;">Vol: 0.00 SOL</span>
      </div>

      <!-- Deteksi Filter Tanggal GMGN -->
      <div id="gmgn-badge-range" class="gmgn-date-range">
        💡 Set tanggal di GMGN (cth: 07/14 - 07/17), lalu klik Auto-Scroll.
      </div>

      <!-- Cooldown Selector -->
      <div class="gmgn-cooldown-row">
        <span>⏱️ Cooldown Jeda Scroll:</span>
        <select id="gmgn-cooldown-select">
          <option value="400">400ms (Cepat)</option>
          <option value="700" selected>700ms (Normal - Aman)</option>
          <option value="1200">1200ms (Jaringan Lemot)</option>
        </select>
      </div>

      <div class="gmgn-btn-group">
        <!-- Tombol Utama: Auto-Scroll Fisik Layar -->
        <button id="gmgn-btn-scroll" class="gmgn-btn-main gmgn-btn-start">
          <span>⚡ Mulai Auto-Scroll (Buy/Sell)</span>
        </button>

        <!-- Tombol Tambahan: Fast Background Fetch -->
        <button id="gmgn-btn-fetch-bg" class="gmgn-sniff-btn-secondary">
          <span>⚡ Fast Auto-Fetch (Background)</span>
        </button>

        <!-- Tombol Download 1 File CSV Lengkap Analisa Multi-Hari & Sinyal Beli -->
        <button id="gmgn-btn-dl-cvd" class="gmgn-sniff-btn-download" disabled>
          📥 Download 1 File Rekapan CVD & Sinyal (.CSV)
        </button>

        <div style="display: flex; gap: 6px;">
          <button id="gmgn-btn-copy" class="gmgn-sniff-btn-secondary" style="flex: 1;">
            📋 Salin Data
          </button>
          <button id="gmgn-btn-reset" class="gmgn-sniff-btn-secondary" style="color: #ef4444; flex: 1;">
            🗑️ Reset
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(widget);

    // Jadikan jendela draggable
    const dragHeader = document.getElementById("gmgn-sniff-drag-header");
    makeWidgetDraggable(widget, dragHeader);

    const mainBtn = document.getElementById("gmgn-btn-scroll");
    const bgBtn = document.getElementById("gmgn-btn-fetch-bg");
    const dlBtn = document.getElementById("gmgn-btn-dl-cvd");

    mainBtn.addEventListener("click", () => {
      if (isAutoScrolling) {
        stopPhysicalAutoScroll(false);
      } else {
        startPhysicalAutoScroll();
      }
    });

    bgBtn.addEventListener("click", () => {
      if (isAutoFetching) {
        shouldStop = true;
      } else {
        startAutoFetchBackground();
      }
    });

    dlBtn.addEventListener("click", exportSingleCvdCSV);
    document.getElementById("gmgn-btn-copy").addEventListener("click", copyCSVClipboard);
    document.getElementById("gmgn-btn-reset").addEventListener("click", () => {
      if (confirm("Reset seluruh rekaman transaksi & segarkan deteksi filter?")) {
        executeCleanReset();
      }
    });
  }

  // ══════════════════════════════════════════════════════════════════════════
  // 4. GENERATOR 1 FILE CSV MULTI-HARI, SINYAL KELAYAKAN BELI & CVD
  // ══════════════════════════════════════════════════════════════════════════

  function getMintFromUrl() {
    const match = window.location.pathname.match(/\/token\/([a-zA-Z0-9]{32,44})/i);
    return match ? match[1] : "GMGN";
  }

  function downloadCSVFile(filename, content) {
    const blob = new Blob(["\uFEFF" + content], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  async function exportSingleCvdCSV() {
    const sortedTrades = getCleanFilteredTrades();
    if (!sortedTrades.length) {
      alert("Tidak ada transaksi Buy/Sell yang tersaring dalam rentang tanggal filter GMGN.");
      return;
    }

    const mint = getMintFromUrl();

    // 1. Ambil data Top 100 Holders secara otomatis di background
    const rawHolders = await fetchTopHoldersData(mint);
    const holdersAnalysis = analyzeHoldersStructure(rawHolders);

    const firstTs = sortedTrades[0].ts;
    const lastTs = sortedTrades[sortedTrades.length - 1].ts;
    const durationHours = Math.max(0.01, (lastTs - firstTs) / 3600);
    const durationDays = (durationHours / 24).toFixed(2);

    const startDtUtc = firstTs ? new Date(firstTs * 1000).toISOString().replace("T", " ").replace("Z", " UTC") : "-";
    const endDtUtc = lastTs ? new Date(lastTs * 1000).toISOString().replace("T", " ").replace("Z", " UTC") : "-";

    // ── 2. ANALISA MULTI-HARI (DAY-BY-DAY PROGRESSION MATRIX) ─────────────────
    const dailyMap = {};
    const dayOneBuyers = new Set();
    let earliestDayKey = null;

    sortedTrades.forEach(t => {
      const dObj = new Date(t.ts * 1000);
      const dayKey = dObj.toISOString().split("T")[0]; // YYYY-MM-DD
      if (!earliestDayKey) earliestDayKey = dayKey;

      if (!dailyMap[dayKey]) {
        dailyMap[dayKey] = {
          dayKey: dayKey,
          buyTx: 0,
          sellTx: 0,
          buySol: 0,
          sellSol: 0,
          buyUsd: 0,
          sellUsd: 0,
          uniqueWallets: new Set()
        };
      }

      const d = dailyMap[dayKey];
      d.uniqueWallets.add(t.maker);
      if (t.event === "buy") {
        d.buyTx++;
        d.buySol += t.sol;
        d.buyUsd += t.usd;
        if (dayKey === earliestDayKey) dayOneBuyers.add(t.maker);
      } else {
        d.sellTx++;
        d.sellSol += t.sol;
        d.sellUsd += t.usd;
      }
    });

    const sortedDayKeys = Object.keys(dailyMap).sort();
    let prevDayVol = 0;
    let runningMultiDayCvd = 0;
    const dailyBreakdown = [];

    sortedDayKeys.forEach((dayKey, idx) => {
      const d = dailyMap[dayKey];
      const dayVolSol = d.buySol + d.sellSol;
      const dayDeltaSol = d.buySol - d.sellSol;
      runningMultiDayCvd += dayDeltaSol;

      const volChangePct = prevDayVol > 0 ? ((dayVolSol - prevDayVol) / prevDayVol) * 100 : 0;
      const cvdRatioPct = dayVolSol > 0 ? (dayDeltaSol / dayVolSol) * 100 : 0;
      const buyTxPct = (d.buyTx + d.sellTx) > 0 ? (d.buyTx / (d.buyTx + d.sellTx)) * 100 : 0;
      prevDayVol = dayVolSol;

      // Status Evaluasi Harian
      let dayStatus = "NORMAL";
      let actionInsight = "Pantau pergerakan volume & CVD.";

      if (idx > 0 && volChangePct <= -40.0 && Math.abs(cvdRatioPct) <= 10.0) {
        dayStatus = "KERING / TEST SUPLAI (LPS)";
        actionInsight = "👀 SIAGA: Volume kering >=40% dari hari sebelumnya, suplai habis terjual!";
      } else if (Math.abs(cvdRatioPct) <= 7.5) {
        dayStatus = "DATAR / PENYERAPAN (ABSORPTION)";
        actionInsight = "⏳ ABSORPTION: CVD nyaris seimbang di lantai harga, ada whale menampung.";
      } else if (cvdRatioPct > 7.5 && buyTxPct >= 52.0) {
        dayStatus = "NAIK TAJAM / AGGRESSIVE BUY (MARK-UP)";
        actionInsight = "🚀 MARK-UP: Pembeli agresif mendominasi, momentum pump dimulai!";
      } else if (cvdRatioPct < -15.0) {
        dayStatus = "TURUN / DISTRIBUSI / DUMP";
        actionInsight = "❌ DUMP: Tekanan jual bebas tanpa penyerapan. Hindari entry.";
      }

      dailyBreakdown.push({
        dayIndex: idx + 1,
        date: dayKey,
        totalTx: d.buyTx + d.sellTx,
        buyTx: d.buyTx,
        sellTx: d.sellTx,
        buyTxPct: buyTxPct,
        volSol: dayVolSol,
        volChangePct: volChangePct,
        deltaSol: dayDeltaSol,
        cvdRatioPct: cvdRatioPct,
        runningCvdSol: runningMultiDayCvd,
        status: dayStatus,
        insight: actionInsight,
        uniqueWallets: d.uniqueWallets.size
      });
    });

    // ── 3. RETENSI MULTI-HARI PEMBELI HARI AWAL (DAY 1 RETENTION) ────────────
    const subsequentSellers = new Set();
    sortedTrades.forEach(t => {
      const dKey = new Date(t.ts * 1000).toISOString().split("T")[0];
      if (dKey !== earliestDayKey && t.event === "sell" && dayOneBuyers.has(t.maker)) {
        subsequentSellers.add(t.maker);
      }
    });

    const dayOneHeldCount = Math.max(0, dayOneBuyers.size - subsequentSellers.size);
    const dayOneRetentionPct = dayOneBuyers.size > 0 ? (dayOneHeldCount / dayOneBuyers.size) * 100 : 0;

    // ── 4. LOGIKA KEPUTUSAN KELAYAKAN BELI PRE-PUMP MULTI-HARI ───────────────
    const latestDay = dailyBreakdown[dailyBreakdown.length - 1] || {};
    let multiDayVerdict = "";
    let multiDayReason = "";
    let prepumpScore = 50;

    const hasDryTestDay = dailyBreakdown.some(d => d.status.includes("KERING") || d.volChangePct <= -40.0);
    const hasAbsorptionDay = dailyBreakdown.some(d => d.status.includes("DATAR") || Math.abs(d.cvdRatioPct) <= 7.5);
    const latestIsMarkUp = latestDay.status && latestDay.status.includes("NAIK TAJAM");
    const latestIsDry = latestDay.status && latestDay.status.includes("KERING");

    if (latestIsMarkUp && (hasDryTestDay || hasAbsorptionDay) && dayOneRetentionPct >= 40.0) {
      prepumpScore = 90;
      multiDayVerdict = "🚀 SUDAH BISA IKUT BELI (FASE MARK-UP TERKONFIRMASI)";
      multiDayReason = "Siklus akumulasi lengkap: Hari sebelumnya terserap & kering, hari ini CVD melompat naik tajam didorong pembeli agresif tanpa ada dump dari pembeli awal.";
    } else if (latestIsDry || (hasAbsorptionDay && dayOneRetentionPct >= 50.0)) {
      prepumpScore = 75;
      multiDayVerdict = "👀 WATCHLIST UTAMA / SIAPKAN AMUNISI (FASE SUPLAI KERING / TEST LOKAL)";
      multiDayReason = "Suplai di pasar sudah kering dan CVD stabil datar. Bersiap untuk entry saat muncul lonjakan Buy TX / volume pertama.";
    } else if (hasAbsorptionDay) {
      prepumpScore = 60;
      multiDayVerdict = "⏳ WAIT & SEE (FASE PENYERAPAN AWAL SEDANG BERJALAN)";
      multiDayReason = "CVD datar menunjukkan whale mulai menampung, namun volume belum kering total. Tunggu konfirmasi fase tes atau pembalikan arah.";
    } else {
      prepumpScore = 30;
      multiDayVerdict = "❌ BELUM BISA BELI (FASE DISTRIBUSI / TEKANAN JUAL MASIH DOMINAN)";
      multiDayReason = "CVD harian masih meluncur negatif dan belum terbentuk lantai akumulasi yang solid.";
    }

    // ── 5. REKAPAN GLOBAL TRANSAKSI ──────────────────────────────────────────
    let totalBuySol = 0, totalSellSol = 0;
    let totalBuyUsd = 0, totalSellUsd = 0;
    let totalBuyTokens = 0, totalSellTokens = 0;
    let buyTxCount = 0, sellTxCount = 0;
    let whaleBuySol = 0, whaleSellSol = 0;
    let whaleBuyTx = 0, whaleSellTx = 0;
    const walletMap = {};

    for (const t of sortedTrades) {
      const isBuy = t.event === "buy";
      const isSell = t.event === "sell";

      if (isBuy) {
        buyTxCount++;
        totalBuySol += t.sol;
        totalBuyUsd += t.usd;
        totalBuyTokens += t.token;
        if (t.sol >= 1.0) { whaleBuyTx++; whaleBuySol += t.sol; }
      } else if (isSell) {
        sellTxCount++;
        totalSellSol += t.sol;
        totalSellUsd += t.usd;
        totalSellTokens += t.token;
        if (t.sol >= 1.0) { whaleSellTx++; whaleSellSol += t.sol; }
      }

      if (!walletMap[t.maker]) {
        walletMap[t.maker] = { wallet: t.maker, buySol: 0, sellSol: 0, buyTokens: 0, sellTokens: 0, tags: new Set() };
      }
      const w = walletMap[t.maker];
      t.tags.forEach(tag => w.tags.add(tag));
      if (isBuy) {
        w.buySol += t.sol;
        w.buyTokens += t.token;
      } else if (isSell) {
        w.sellSol += t.sol;
        w.sellTokens += t.token;
      }
    }

    const finalCvdSol = totalBuySol - totalSellSol;
    const finalCvdUsd = totalBuyUsd - totalSellUsd;
    const finalCvdTokens = totalBuyTokens - totalSellTokens;
    const totalVolumeSol = totalBuySol + totalSellSol;
    const totalVolumeUsd = totalBuyUsd + totalSellUsd;
    const totalTx = sortedTrades.length;
    const cvdBiasPct = totalVolumeSol > 0 ? (finalCvdSol / totalVolumeSol) * 100 : 0;
    const buyTxRatio = totalTx > 0 ? (buyTxCount / totalTx) * 100 : 0;
    const avgBuySizeSol = buyTxCount > 0 ? (totalBuySol / buyTxCount) : 0;
    const avgSellSizeSol = sellTxCount > 0 ? (totalSellSol / sellTxCount) : 0;
    const whaleNetSol = whaleBuySol - whaleSellSol;

    const walletList = Object.values(walletMap).map(w => ({
      ...w,
      netSol: w.buySol - w.sellSol,
      netTokens: w.buyTokens - w.sellTokens,
      retPct: w.buyTokens > 0 ? ((w.buyTokens - w.sellTokens) / w.buyTokens) * 100 : 0
    }));
    walletList.sort((a, b) => b.netSol - a.netSol);

    // ── 6. KONSTRUKSI KONTEN CSV TUNGGAL LENGKAP ──────────────────────────────
    const lines = [];
    lines.push("==========================================================================================");
    lines.push("📊 REKAPAN ANALISA KELAYAKAN BELI PRE-PUMP, MATRIKS CVD MULTI-HARI & TOP 100 HOLDERS");
    lines.push("Referensi Standar: https://github.com/lparmycalprut/prepump_baru");
    lines.push("==========================================================================================");
    lines.push(`Token Mint Address,${mint}`);
    lines.push(`Timeframe Awal (UTC),${startDtUtc}`);
    lines.push(`Timeframe Akhir (UTC),${endDtUtc}`);
    lines.push(`Total Durasi Timeframe,${durationHours.toFixed(2)} Jam (${durationDays} Hari)`);
    lines.push("");

    lines.push("------------------------------------------------------------------------------------------");
    lines.push("🏆 KESIMPULAN SINYAL KELAYAKAN BELI (EXECUTIVE ACTION DECISION)");
    lines.push("------------------------------------------------------------------------------------------");
    lines.push(`SKOR KELAYAKAN PRE-PUMP,${prepumpScore} / 100`);
    lines.push(`STATUS KEPUTUSAN AKSI,${multiDayVerdict}`);
    lines.push(`PENJELASAN ANALISA LINTAS HARI,${multiDayReason}`);
    lines.push("");

    lines.push("------------------------------------------------------------------------------------------");
    lines.push("📅 MATRIKS ANALISA CVD & VOLUME PER HARI (DAY-BY-DAY PROGRESSION)");
    lines.push("------------------------------------------------------------------------------------------");
    lines.push("No,Tanggal (UTC),Total TX (Buy / Sell),Total Vol SOL,Perubahan Vol vs H-1 %,Net Delta SOL (CVD Hari Itu),CVD/Vol Ratio %,Running CVD Total SOL,Status CVD Harian,Analisa & Sinyal Aksi");
    dailyBreakdown.forEach(d => {
      const volChgStr = d.dayIndex === 1 ? "-" : `${d.volChangePct >= 0 ? "+" : ""}${d.volChangePct.toFixed(1)}%`;
      lines.push(`${d.dayIndex},${d.date},"${d.totalTx} (${d.buyTx} B / ${d.sellTx} S [${d.buyTxPct.toFixed(0)}%])",${d.volSol.toFixed(3)} SOL,"${volChgStr}",${d.deltaSol >= 0 ? "+" : ""}${d.deltaSol.toFixed(3)} SOL,${d.cvdRatioPct.toFixed(2)}%,${d.runningCvdSol >= 0 ? "+" : ""}${d.runningCvdSol.toFixed(3)} SOL,"${d.status}","${d.insight}"`);
    });
    lines.push("");

    lines.push("------------------------------------------------------------------------------------------");
    lines.push("🔒 ANALISA RETENSI MULTI-HARI PEMBELI HARI AWAL (SUPPLY LOCK PROGRESSION)");
    lines.push("------------------------------------------------------------------------------------------");
    lines.push(`Total Pembeli Unik di Hari Awal (${earliestDayKey || "-"}),${dayOneBuyers.size} Wallets`);
    lines.push(`Pembeli Hari Awal yang MASIH HOLD sampai Hari Terakhir,${dayOneHeldCount} Wallets (${dayOneRetentionPct.toFixed(1)}%)`);
    lines.push(`Pembeli Hari Awal yang Melakukan Jual di Hari Berikutnya,${subsequentSellers.size} Wallets (${(100 - dayOneRetentionPct).toFixed(1)}%)`);
    lines.push(`Status Kuncian Suplai Lintas Hari,${dayOneRetentionPct >= 50.0 ? "✅ SUPPLY TERKUNCI RAPAT (DIAMOND HANDS MENAHAN KOIN)" : "⚠️ SEBAGIAN PEMBELI AWAL MELAKUKAN PROFIT TAKING"}`);
    lines.push("");

    lines.push("------------------------------------------------------------------------------------------");
    lines.push("👥 ANALISA BASIS TOP 100 HOLDERS SAAT INI (SUPPLY LOCK RATE)");
    lines.push("------------------------------------------------------------------------------------------");
    lines.push(`Total Top Holders Dianalisa,${holdersAnalysis.totalChecked} Wallets`);
    lines.push(`Total Nilai Saldo Top Holders,$${holdersAnalysis.totalHoldersUsd.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`);
    lines.push(`Pure Accumulators (TIDAK Jual > 10%),${holdersAnalysis.pureAccumulatorsCount} Wallets (${holdersAnalysis.pureAccumulatorsPct.toFixed(1)}% dari Top 100 Holders)`);
    lines.push(`Total Supply Terkunci (Supply Lock Rate),${holdersAnalysis.lockedSupplyPct.toFixed(2)}% dari seluruh total pasokan koin`);
    lines.push("");

    lines.push("--- RINGKASAN METRIK TRANSAKSI & VOLUME KESELURUHAN ---");
    lines.push(`FINAL CVD SOL (Net Delta Inflow),${finalCvdSol >= 0 ? "+" : ""}${finalCvdSol.toFixed(4)} SOL`);
    lines.push(`FINAL CVD USD (Net Delta Inflow),${finalCvdUsd >= 0 ? "+" : ""}$${finalCvdUsd.toFixed(2)}`);
    lines.push(`FINAL CVD TOKENS,${finalCvdTokens >= 0 ? "+" : ""}${finalCvdTokens.toLocaleString()}`);
    lines.push(`CVD Bias / Net Inflow Ratio,${cvdBiasPct.toFixed(2)}% (${cvdBiasPct >= 0 ? "BUY DOMINANT / ACCUMULATION" : "SELL DOMINANT / DISTRIBUTION"})`);
    lines.push(`Total Volume SOL,${totalVolumeSol.toFixed(4)} SOL (Buy: ${totalBuySol.toFixed(4)} SOL | Sell: ${totalSellSol.toFixed(4)} SOL)`);
    lines.push(`Total Volume USD,$${totalVolumeUsd.toFixed(2)} (Buy: $${totalBuyUsd.toFixed(2)} | Sell: $${totalSellUsd.toFixed(2)})`);
    lines.push(`Total Transaksi Buy & Sell,${totalTx} TX (Buy: ${buyTxCount} [${buyTxRatio.toFixed(1)}%] | Sell: ${sellTxCount} [${(100 - buyTxRatio).toFixed(1)}%])`);
    lines.push(`Rata-rata Ukuran Order,Buy: ${avgBuySizeSol.toFixed(3)} SOL | Sell: ${avgSellSizeSol.toFixed(3)} SOL`);
    lines.push(`Whale Flow (>1 SOL),${whaleNetSol >= 0 ? "+" : ""}${whaleNetSol.toFixed(2)} SOL (${whaleBuyTx} Buy vs ${whaleSellTx} Sell)`);
    lines.push(`Unique Traders,${Object.keys(walletMap).length} Wallets`);
    lines.push("");

    // Tabel Top Holders
    if (holdersAnalysis.holdersParsed.length > 0) {
      lines.push("--- TABEL TOP 100 HOLDERS & PERILAKU PENJUALAN (SUPPLY LOCK) ---");
      lines.push("Rank,Wallet Address,Holding Token %,Saldo USD,Total Beli (Tokens),Total Jual (Tokens),% Jual,% Hold,Status Holder,Realized Profit USD,Tags");
      holdersAnalysis.holdersParsed.slice(0, 50).forEach(h => {
        lines.push(`${h.rank},${h.wallet},${h.balancePct.toFixed(2)}%,$${h.usdVal.toFixed(2)},${h.bought.toFixed(2)},${h.sold.toFixed(2)},${h.sellPct.toFixed(1)}%,${h.holdPct.toFixed(1)}%,${h.status},$${h.profitUsd.toFixed(2)},"${h.tags.join("; ")}"`);
      });
      lines.push("");
    }

    lines.push("==========================================================================================");
    lines.push("📋 DETAIL TRANSAKSI BUY & SELL (LENGKAP DENGAN RUNNING CVD SOL & USD)");
    lines.push("==========================================================================================");

    const tableHeaders = [
      "No",
      "Timestamp (UTC)",
      "Waktu Lokal",
      "Arah (BUY/SELL)",
      "Delta SOL (+/-)",
      "CVD SOL (Cumulative Sum)",
      "Delta USD (+/-)",
      "CVD USD (Cumulative Sum)",
      "SOL Amount",
      "Token Amount",
      "USD Value",
      "Price USD",
      "Wallet Address",
      "Tags (Bundler/Holder/Bot)",
      "Realized Profit USD",
      "Current Balance",
      "Total Trades Wallet",
      "Tx Hash"
    ];
    lines.push(tableHeaders.join(","));

    let runningCvdSol = 0.0;
    let runningCvdUsd = 0.0;

    sortedTrades.forEach((t, idx) => {
      const isBuy = t.event === "buy";
      const isSell = t.event === "sell";
      let deltaSol = 0;
      let deltaUsd = 0;

      if (isBuy) {
        deltaSol = t.sol;
        deltaUsd = t.usd;
      } else if (isSell) {
        deltaSol = -t.sol;
        deltaUsd = -t.usd;
      }

      runningCvdSol += deltaSol;
      runningCvdUsd += deltaUsd;

      const dtUtc = t.ts ? new Date(t.ts * 1000).toISOString().replace("T", " ").replace("Z", "") : "";
      const dtLocal = t.ts ? new Date(t.ts * 1000).toLocaleString() : "";
      const tagsStr = `"${t.tags.join("; ")}"`;

      lines.push([
        idx + 1,
        dtUtc,
        `"${dtLocal}"`,
        t.event.toUpperCase(),
        deltaSol.toFixed(4),
        runningCvdSol.toFixed(4),
        deltaUsd.toFixed(2),
        runningCvdUsd.toFixed(2),
        t.sol.toFixed(4),
        t.token.toFixed(2),
        t.usd.toFixed(2),
        t.price.toFixed(8),
        t.maker,
        tagsStr,
        t.realized_profit.toFixed(2),
        t.balance.toFixed(2),
        t.total_trade,
        t.tx_hash
      ].join(","));
    });

    const filename = `GMGN_CVD_MultiDay_${mint.slice(0, 8)}_${durationDays}Hari_${totalTx}tx.csv`;
    downloadCSVFile(filename, lines.join("\r\n"));
  }

  function copyCSVClipboard() {
    const sortedTrades = getCleanFilteredTrades();
    if (!sortedTrades.length) {
      alert("Belum ada data.");
      return;
    }
    const rows = ["Waktu UTC\tArah\tDelta SOL\tCVD SOL\tSOL\tToken\tUSD\tHarga\tWallet Address\tTags\tTx Hash"];

    let runningCvd = 0.0;
    sortedTrades.forEach(t => {
      const isBuy = t.event === "buy";
      const isSell = t.event === "sell";
      let deltaSol = isBuy ? t.sol : (isSell ? -t.sol : 0);
      runningCvd += deltaSol;
      const dtUtc = t.ts ? new Date(t.ts * 1000).toISOString().replace("T", " ").replace("Z", "") : "";
      rows.push(`${dtUtc}\t${t.event.toUpperCase()}\t${deltaSol.toFixed(4)}\t${runningCvd.toFixed(4)}\t${t.sol.toFixed(4)}\t${t.token}\t${t.usd}\t${t.price}\t${t.maker}\t${t.tags.join("; ")}\t${t.tx_hash}`);
    });

    navigator.clipboard.writeText(rows.join("\n")).then(() => {
      alert(`✓ ${sortedTrades.length} baris data Buy/Sell dengan CVD berhasil disalin!`);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", injectWidget);
  } else {
    injectWidget();
  }
})();
