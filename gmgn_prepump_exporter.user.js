// ==UserScript==
// @name         GMGN.ai Trades to Excel & Pre-Pump Analyzer
// @namespace    http://tampermonkey.net/
// @version      2.0.0
// @description  Tarik riwayat trades dari GMGN dan ekspor ke Excel (.CSV) lengkap dengan rekapan TX, volume SOL/USD, Top Akumulator & Profit
// @author       Arena Assistant
// @match        https://gmgn.ai/*
// @match        https://*.gmgn.ai/*
// @grant        GM_setClipboard
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';
  if (window.__gmgnUserscriptInjectedV2) return;
  window.__gmgnUserscriptInjectedV2 = true;

  // Injeksi CSS Styles Modern
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    #gmgn-exporter-toggle {
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 999999;
      background: linear-gradient(135deg, #10b981 0%, #059669 100%);
      color: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      font-weight: 700;
      padding: 10px 18px;
      border-radius: 50px;
      border: 1px solid rgba(255, 255, 255, 0.2);
      box-shadow: 0 8px 24px rgba(16, 185, 129, 0.4), 0 2px 6px rgba(0, 0, 0, 0.3);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: all 0.25s ease;
      user-select: none;
    }
    #gmgn-exporter-toggle:hover {
      transform: translateY(-2px);
      box-shadow: 0 12px 28px rgba(16, 185, 129, 0.6);
    }
    #gmgn-exporter-panel {
      position: fixed;
      bottom: 80px;
      right: 24px;
      width: 460px;
      max-height: 85vh;
      background: #111827;
      border: 1px solid #374151;
      border-radius: 16px;
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.7);
      color: #f3f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      z-index: 999999;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .gmgn-header {
      padding: 14px 18px;
      background: #1f2937;
      border-bottom: 1px solid #374151;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .gmgn-header h3 { margin: 0; font-size: 14px; font-weight: 700; color: #10b981; }
    .gmgn-close-btn { background: none; border: none; color: #9ca3af; font-size: 18px; cursor: pointer; }
    .gmgn-close-btn:hover { color: #ffffff; }
    .gmgn-body { padding: 14px 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
    .gmgn-tabs { display: flex; gap: 8px; border-bottom: 1px solid #374151; padding-bottom: 8px; }
    .gmgn-tab-btn { background: none; border: none; color: #9ca3af; font-size: 12px; font-weight: 600; cursor: pointer; padding: 4px 8px; border-radius: 4px; }
    .gmgn-tab-btn.active { color: #10b981; background: #1f2937; }
    .gmgn-field-group { display: flex; flex-direction: column; gap: 4px; }
    .gmgn-label { font-size: 11px; font-weight: 600; color: #9ca3af; }
    .gmgn-input, .gmgn-textarea {
      background: #1f2937;
      border: 1px solid #374151;
      border-radius: 6px;
      padding: 8px 10px;
      color: #ffffff;
      font-size: 12px;
      outline: none;
    }
    .gmgn-textarea { height: 90px; resize: vertical; font-family: monospace; }
    .gmgn-input:focus, .gmgn-textarea:focus { border-color: #10b981; }
    .gmgn-btn-main {
      background: #10b981;
      color: #ffffff;
      border: none;
      border-radius: 6px;
      padding: 9px 14px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      display: flex;
      justify-content: center;
      align-items: center;
      gap: 6px;
    }
    .gmgn-btn-main:hover { background: #059669; }
    .gmgn-stats-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
      background: #1f2937;
      padding: 10px;
      border-radius: 8px;
      border: 1px solid #374151;
    }
    .gmgn-stat-box { display: flex; flex-direction: column; }
    .gmgn-stat-lbl { font-size: 10px; color: #9ca3af; }
    .gmgn-stat-val { font-size: 13px; font-weight: 700; color: #ffffff; }
    .gmgn-btn-export {
      background: #1f2937;
      color: #f3f4f6;
      border: 1px solid #10b981;
      border-radius: 6px;
      padding: 8px 12px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    .gmgn-btn-export:hover { background: #10b981; color: #ffffff; }
    .val-green { color: #10b981; }
    .val-red { color: #ef4444; }
  `;
  document.head.appendChild(styleEl);

  let rawTrades = [];
  let walletSummary = [];

  function getMintFromUrl() {
    const match = window.location.pathname.match(/\/token\/([a-zA-Z0-9]{32,44})/i);
    return match ? match[1] : "";
  }

  function injectUI() {
    const toggleBtn = document.createElement("div");
    toggleBtn.id = "gmgn-exporter-toggle";
    toggleBtn.innerHTML = `📊 <span>Excel Trades Exporter</span>`;
    document.body.appendChild(toggleBtn);

    const panel = document.createElement("div");
    panel.id = "gmgn-exporter-panel";
    panel.style.display = "none";
    panel.innerHTML = `
      <div class="gmgn-header">
        <h3>📊 GMGN Trades to Excel Exporter</h3>
        <button class="gmgn-close-btn" id="gmgn-close-panel">✕</button>
      </div>

      <div class="gmgn-body">
        <div class="gmgn-tabs">
          <button class="gmgn-tab-btn active" id="tab-btn-auto">⚡ 1-Click Auto Fetch</button>
          <button class="gmgn-tab-btn" id="tab-btn-manual">📋 Paste JSON Manual</button>
        </div>

        <!-- Mode 1: Auto Fetch -->
        <div id="mode-auto" style="display: flex; flex-direction: column; gap: 10px;">
          <div class="gmgn-field-group">
            <label class="gmgn-label">Token Mint Address:</label>
            <input type="text" id="gmgn-mint-input" class="gmgn-input" value="${getMintFromUrl()}" placeholder="Token Mint..." />
          </div>
          <div class="gmgn-field-group">
            <label class="gmgn-label">Maksimal Halaman (Pagination):</label>
            <input type="number" id="gmgn-pages-input" class="gmgn-input" value="10" min="1" max="100" />
          </div>
          <button id="gmgn-btn-fetch-auto" class="gmgn-btn-main">🚀 Tarik Data Langsung dari GMGN</button>
          <div id="gmgn-fetch-status" style="font-size: 11px; color: #9ca3af; display: none;">Mengambil data...</div>
        </div>

        <!-- Mode 2: Paste JSON Manual -->
        <div id="mode-manual" style="display: none; flex-direction: column; gap: 10px;">
          <div class="gmgn-field-group">
            <label class="gmgn-label">Paste JSON Response GMGN (cURL / DevTools):</label>
            <textarea id="gmgn-json-paste" class="gmgn-textarea" placeholder="Paste response JSON GMGN di sini..."></textarea>
          </div>
          <button id="gmgn-btn-process-json" class="gmgn-btn-main">⚡ Proses JSON</button>
        </div>

        <!-- Statistics Summary -->
        <div id="gmgn-stats-section" style="display: none; flex-direction: column; gap: 8px;">
          <div class="gmgn-label">📈 Rekapan Data Transaksi:</div>
          <div class="gmgn-stats-grid">
            <div class="gmgn-stat-box">
              <span class="gmgn-stat-lbl">Total Transaksi</span>
              <span id="stat-total-tx" class="gmgn-stat-val">0</span>
            </div>
            <div class="gmgn-stat-box">
              <span class="gmgn-stat-lbl">Buy vs Sell</span>
              <span id="stat-buys-sells" class="gmgn-stat-val">0 / 0</span>
            </div>
            <div class="gmgn-stat-box">
              <span class="gmgn-stat-lbl">Net SOL Inflow</span>
              <span id="stat-net-sol" class="gmgn-stat-val val-green">0.00 SOL</span>
            </div>
            <div class="gmgn-stat-box">
              <span class="gmgn-stat-lbl">Total Volume USD</span>
              <span id="stat-vol-usd" class="gmgn-stat-val">$0.00</span>
            </div>
            <div class="gmgn-stat-box">
              <span class="gmgn-stat-lbl">Unique Wallets</span>
              <span id="stat-wallets" class="gmgn-stat-val">0</span>
            </div>
            <div class="gmgn-stat-box">
              <span class="gmgn-stat-lbl">Next Cursor</span>
              <span id="stat-cursor" class="gmgn-stat-val" style="font-size: 10px; word-break: break-all;">-</span>
            </div>
          </div>

          <!-- Download Action Buttons -->
          <div style="display: flex; flex-direction: column; gap: 6px; margin-top: 4px;">
            <button id="gmgn-download-trades" class="gmgn-btn-export">📥 Download Semua Transaksi (.CSV / Excel)</button>
            <button id="gmgn-download-wallets" class="gmgn-btn-export">🏆 Download Rekapan Akumulator Per Wallet (.CSV)</button>
            <button id="gmgn-copy-clipboard" class="gmgn-btn-export">📋 Salin Rekapan Tabel ke Clipboard</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(panel);

    // Event Listeners
    toggleBtn.addEventListener("click", () => {
      panel.style.display = panel.style.display === "none" ? "flex" : "none";
      const mintField = document.getElementById("gmgn-mint-input");
      if (!mintField.value) mintField.value = getMintFromUrl();
    });

    document.getElementById("gmgn-close-panel").addEventListener("click", () => {
      panel.style.display = "none";
    });

    // Tab Switching
    const tabAuto = document.getElementById("tab-btn-auto");
    const tabManual = document.getElementById("tab-btn-manual");
    const modeAuto = document.getElementById("mode-auto");
    const modeManual = document.getElementById("mode-manual");

    tabAuto.addEventListener("click", () => {
      tabAuto.classList.add("active");
      tabManual.classList.remove("active");
      modeAuto.style.display = "flex";
      modeManual.style.display = "none";
    });

    tabManual.addEventListener("click", () => {
      tabManual.classList.add("active");
      tabAuto.classList.remove("active");
      modeManual.style.display = "flex";
      modeAuto.style.display = "none";
    });

    // Button Handlers
    document.getElementById("gmgn-btn-process-json").addEventListener("click", () => {
      const val = document.getElementById("gmgn-json-paste").value.trim();
      if (!val) { alert("Silakan paste JSON terlebih dahulu."); return; }
      try {
        const parsed = JSON.parse(val);
        processTradesData(parsed);
      } catch (e) {
        alert("JSON tidak valid: " + e.message);
      }
    });

    document.getElementById("gmgn-btn-fetch-auto").addEventListener("click", autoFetchTrades);
    document.getElementById("gmgn-download-trades").addEventListener("click", downloadTradesCSV);
    document.getElementById("gmgn-download-wallets").addEventListener("click", downloadWalletsCSV);
    document.getElementById("gmgn-copy-clipboard").addEventListener("click", copyWalletsClipboard);
  }

  // ── Auto Fetch via GMGN Internal API ───────────────────────────────────────
  async function autoFetchTrades() {
    const mint = document.getElementById("gmgn-mint-input").value.trim();
    if (!mint) { alert("Masukkan token mint."); return; }

    const maxPages = parseInt(document.getElementById("gmgn-pages-input").value) || 10;
    const statusEl = document.getElementById("gmgn-fetch-status");
    const fetchBtn = document.getElementById("gmgn-btn-fetch-auto");

    statusEl.style.display = "block";
    fetchBtn.disabled = true;
    fetchBtn.innerText = "Mengambil data...";

    let allHistory = [];
    let cursor = null;

    try {
      for (let page = 0; page < maxPages; page++) {
        statusEl.innerText = `Mengambil halaman ${page + 1}/${maxPages}... (${allHistory.length} trades)`;
        let url = `/vas/api/v1/token_trades/sol/${mint}?limit=50&maker=`;
        if (cursor) url += `&cursor=${encodeURIComponent(cursor)}`;

        const resp = await fetch(url, {
          method: "GET",
          credentials: "include",
          headers: { accept: "application/json" }
        });

        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json = await resp.json();
        if (json.code !== 0 && json.code !== undefined && json.code !== null) {
          throw new Error(json.msg || json.message || "API Error");
        }

        const history = (json.data && json.data.history) || [];
        cursor = (json.data && json.data.next) || null;

        if (!history.length) break;
        allHistory = allHistory.concat(history);
        if (!cursor) break;

        await new Promise(r => setTimeout(r, 250));
      }

      statusEl.innerText = `Selesai! ${allHistory.length} transaksi terkumpul.`;
      processTradesData({ data: { history: allHistory, next: cursor } });
    } catch (err) {
      alert("Error saat mengambil data: " + err.message);
      statusEl.innerText = "Error: " + err.message;
    } finally {
      fetchBtn.disabled = false;
      fetchBtn.innerText = "🚀 Tarik Ulang Data";
    }
  }

  // ── Processing & Calculation ───────────────────────────────────────────────
  function processTradesData(parsed) {
    let history = [];
    let nextCursor = "-";

    if (parsed.data && Array.isArray(parsed.data.history)) {
      history = parsed.data.history;
      nextCursor = parsed.data.next || "-";
    } else if (Array.isArray(parsed.history)) {
      history = parsed.history;
      nextCursor = parsed.next || "-";
    } else if (Array.isArray(parsed)) {
      history = parsed;
    }

    if (!history.length) {
      alert("Array riwayat trade kosong.");
      return;
    }

    rawTrades = history.map(item => {
      const tags = [
        ...(Array.isArray(item.maker_tags) ? item.maker_tags : []),
        ...(Array.isArray(item.maker_token_tags) ? item.maker_token_tags : []),
        ...(Array.isArray(item.maker_event_tags) ? item.maker_event_tags : [])
      ];

      return {
        maker: item.maker || item.wallet || "Unknown",
        event: (item.event || "buy").toLowerCase(),
        sol: parseFloat(item.quote_amount || 0),
        token: parseFloat(item.base_amount || 0),
        usd: parseFloat(item.amount_usd || 0),
        price: parseFloat(item.price_usd || item.price || 0),
        ts: parseInt(item.timestamp || 0),
        tx_hash: item.tx_hash || "",
        balance: parseFloat(item.balance || 0),
        realized_profit: parseFloat(item.realized_profit || 0),
        tags: Array.from(new Set(tags))
      };
    });

    let totalBuySol = 0, totalSellSol = 0, totalUsd = 0;
    let buyCount = 0, sellCount = 0;
    const walletMap = {};

    rawTrades.forEach(t => {
      totalUsd += t.usd;
      if (t.event === "buy") {
        buyCount++;
        totalBuySol += t.sol;
      } else {
        sellCount++;
        totalSellSol += t.sol;
      }

      if (!walletMap[t.maker]) {
        walletMap[t.maker] = {
          wallet: t.maker,
          buy_count: 0,
          sell_count: 0,
          buy_sol: 0,
          sell_sol: 0,
          buy_token: 0,
          sell_token: 0,
          realized_profit: t.realized_profit,
          balance: t.balance,
          tags: new Set()
        };
      }

      const w = walletMap[t.maker];
      t.tags.forEach(tag => w.tags.add(tag));
      if (t.event === "buy") {
        w.buy_count++;
        w.buy_sol += t.sol;
        w.buy_token += t.token;
      } else {
        w.sell_count++;
        w.sell_sol += t.sol;
        w.sell_token += t.token;
      }
    });

    walletSummary = Object.values(walletMap).map(w => ({
      ...w,
      net_sol: w.buy_sol - w.sell_sol,
      net_token: w.buy_token - w.sell_token,
      tags: Array.from(w.tags)
    }));

    walletSummary.sort((a, b) => b.net_sol - a.net_sol);

    // Update Stats UI
    document.getElementById("stat-total-tx").innerText = rawTrades.length.toLocaleString();
    document.getElementById("stat-buys-sells").innerText = `${buyCount} B / ${sellCount} S`;
    const netSol = totalBuySol - totalSellSol;
    const netEl = document.getElementById("stat-net-sol");
    netEl.innerText = `${netSol >= 0 ? "+" : ""}${netSol.toFixed(3)} SOL`;
    netEl.className = `gmgn-stat-val ${netSol >= 0 ? "val-green" : "val-red"}`;
    document.getElementById("stat-vol-usd").innerText = `$${totalUsd.toFixed(2)}`;
    document.getElementById("stat-wallets").innerText = walletSummary.length.toLocaleString();
    document.getElementById("stat-cursor").innerText = nextCursor || "-";

    document.getElementById("gmgn-stats-section").style.display = "flex";
  }

  // ── CSV Exporters ──────────────────────────────────────────────────────────
  function downloadCSV(filename, csvContent) {
    const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  function downloadTradesCSV() {
    if (!rawTrades.length) return;
    const headers = ["Timestamp (UTC)", "Waktu Lokal", "Arah (BUY/SELL)", "SOL Amount", "Token Amount", "USD Value", "Price USD", "Wallet Address", "Realized Profit USD", "Tags", "Tx Hash"];
    const rows = [headers.join(",")];

    rawTrades.forEach(t => {
      const dtUtc = new Date(t.ts * 1000).toISOString().replace("T", " ").replace("Z", "");
      const dtLocal = new Date(t.ts * 1000).toLocaleString();
      rows.push([
        dtUtc,
        `"${dtLocal}"`,
        t.event.toUpperCase(),
        t.sol,
        t.token,
        t.usd,
        t.price,
        t.maker,
        t.realized_profit,
        `"${t.tags.join("; ")}"`,
        t.tx_hash
      ].join(","));
    });

    downloadCSV("GMGN_Trades_Detail.csv", rows.join("\r\n"));
  }

  function downloadWalletsCSV() {
    if (!walletSummary.length) return;
    const headers = ["Rank", "Wallet Address", "Buy Count", "Sell Count", "Total Buy SOL", "Total Sell SOL", "Net SOL", "Sisa Token (Net)", "Realized Profit USD", "Balance", "Tags"];
    const rows = [headers.join(",")];

    walletSummary.forEach((w, idx) => {
      rows.push([
        idx + 1,
        w.wallet,
        w.buy_count,
        w.sell_count,
        w.buy_sol.toFixed(4),
        w.sell_sol.toFixed(4),
        w.net_sol.toFixed(4),
        w.net_token.toFixed(2),
        w.realized_profit.toFixed(2),
        w.balance,
        `"${w.tags.join("; ")}"`
      ].join(","));
    });

    downloadCSV("GMGN_Rekapan_Akumulator_Wallets.csv", rows.join("\r\n"));
  }

  function copyWalletsClipboard() {
    if (!walletSummary.length) return;
    const headers = "Rank\tWallet Address\tBuy Count\tSell Count\tTotal Buy SOL\tTotal Sell SOL\tNet SOL\tSisa Token\tRealized Profit USD\tTags";
    const rows = [headers];

    walletSummary.forEach((w, idx) => {
      rows.push(`${idx + 1}\t${w.wallet}\t${w.buy_count}\t${w.sell_count}\t${w.buy_sol.toFixed(4)}\t${w.sell_sol.toFixed(4)}\t${w.net_sol.toFixed(4)}\t${w.net_token.toFixed(2)}\t${w.realized_profit.toFixed(2)}\t${w.tags.join(", ")}`);
    });

    navigator.clipboard.writeText(rows.join("\n")).then(() => {
      alert("✓ Rekapan berhasil disalin! Tekan Ctrl + V di Excel untuk paste langsung.");
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", injectUI);
  } else {
    injectUI();
  }
})();
