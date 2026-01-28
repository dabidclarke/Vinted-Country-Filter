// content.js
// Vinted Shipping Filter (IE/FR) — Option 1
// Filters catalog cards by calling:
//   GET /api/v2/items/{ITEM_ID}/escrow_fees
// and reading:
//   shipping.final_price.amount
//
// Notes:
// - This filters by *computed min postage for you*, not explicit seller country.
// - Uses rate limiting + caching.
// - Works with infinite scroll via MutationObserver.

console.log("[VintedShippingFilter] content.js loaded on", location.href);

alert("Vinted filter content script injected");

const browserApi = (typeof browser !== "undefined")
  ? browser
  : (typeof chrome !== "undefined" ? chrome : null);

if (!browserApi?.storage?.local) {
  console.error("[VSF] Extension storage API not available in this context.");
}


// --- CONFIG (based on your observed values) ---
const IE_POSTAGE = 3.09;
const FR_POSTAGE = 7.29;
const EPS = 0.01; // tolerance for floating comparisons

// --- RATE LIMITING ---
const MAX_CONCURRENT = 3;
const WORKER_TICK_MS = 400;
const INITIAL_DELAY_MS = 800;

// --- STATE ---
const state = {
  mode: "ALL",                 // "ALL" | "IE" | "FR"
  cache: new Map(),            // itemId -> postageNumber | null
  queue: [],                   // pending itemIds
  queued: new Set(),           // itemIds queued (avoid duplicates)
  inFlight: new Set(),         // itemIds currently being fetched
  running: 0,
  observer: null,
};

function log(...args) {
  // Comment out if too noisy:
  console.log("[VintedShippingFilter]", ...args);
}

// --------------------------
// DOM: locate item cards / ids
// --------------------------
function getVisibleItemCards() {
  // Verified from your saved HTML: data-testid="product-item-id-<digits>"
  return Array.from(document.querySelectorAll('[data-testid^="product-item-id-"]'))
    .filter(el => /^product-item-id-\d+$/.test(el.getAttribute("data-testid") || ""));
}

function getItemIdFromCard(cardEl) {
  const tid = cardEl.getAttribute("data-testid") || "";
  const m = tid.match(/^product-item-id-(\d+)$/);
  return m ? m[1] : null;
}

// --------------------------
// Network: build escrow_fees URL (confirmed)
// --------------------------
function buildEscrowFeesUrl(itemId) {
  // Confirmed from your DevTools:
  // GET https://www.vinted.ie/api/v2/items/804724001/escrow_fees
  return `${location.origin}/api/v2/items/${itemId}/escrow_fees`;
}

// --------------------------
// Fetch + parse postage
// --------------------------
async function fetchPostage(itemId) {
  if (state.cache.has(itemId)) return state.cache.get(itemId);
  if (state.inFlight.has(itemId)) return null;

  state.inFlight.add(itemId);
  state.running += 1;

  try {
    const url = buildEscrowFeesUrl(itemId);
    const res = await fetch(url, { credentials: "include" });

    if (!res.ok) {
      log("escrow_fees failed", itemId, res.status);
      state.cache.set(itemId, null);
      return null;
    }

    const data = await res.json();

    // Confirmed from your Response view:
    // data.shipping.final_price.amount is a string like "3.09"
    const amountStr = data?.shipping?.final_price?.amount;
    const postage = amountStr != null ? Number(amountStr) : null;

    const normalized = Number.isFinite(postage) ? postage : null;
    state.cache.set(itemId, normalized);
    return normalized;
  } catch (e) {
    log("Fetch exception", itemId, e);
    state.cache.set(itemId, null);
    return null;
  } finally {
    state.inFlight.delete(itemId);
    state.running -= 1;
  }
}

// --------------------------
// Filtering logic
// --------------------------
function matchesMode(postage) {
  if (state.mode === "ALL") return true;
  if (!Number.isFinite(postage)) return true; // unknown -> don't hide (safer)

  if (state.mode === "IE") return Math.abs(postage - IE_POSTAGE) <= EPS;
  if (state.mode === "FR") return Math.abs(postage - FR_POSTAGE) <= EPS;

  return true;
}

function applyFilterToCard(cardEl, postage) {
  const show = matchesMode(postage);
  cardEl.style.display = show ? "" : "none";

  // Optional debug attribute:
  // cardEl.setAttribute("data-vsf-postage", postage == null ? "" : String(postage));
}

// --------------------------
// Queue + worker
// --------------------------
function enqueue(itemId) {
  if (!itemId) return;
  if (state.cache.has(itemId)) return;
  if (state.inFlight.has(itemId)) return;
  if (state.queued.has(itemId)) return;

  state.queue.push(itemId);
  state.queued.add(itemId);
}

async function workerTick() {
  while (state.running < MAX_CONCURRENT && state.queue.length > 0) {
    const itemId = state.queue.shift();
    if (!itemId) continue;

    state.queued.delete(itemId);

    if (state.cache.has(itemId) || state.inFlight.has(itemId)) continue;

    // Fire fetch; when done, update any matching cards still in DOM
    fetchPostage(itemId).then((postage) => {
      // Find cards for this id and apply filter
      const cards = getVisibleItemCards();
      for (const card of cards) {
        const cid = getItemIdFromCard(card);
        if (cid === itemId) {
          applyFilterToCard(card, postage);
        }
      }
    });
  }
}

// --------------------------
// Scan page: apply known values, enqueue unknown
// --------------------------
function scanAndFilter() {
  const cards = getVisibleItemCards();
  // log("scan cards:", cards.length, "mode:", state.mode);
  console.log("[VSF] scan cards =", getVisibleItemCards().length);
  for (const card of cards) {
    const itemId = getItemIdFromCard(card);
    if (!itemId) continue;

    if (state.cache.has(itemId)) {
      applyFilterToCard(card, state.cache.get(itemId));
    } else {
      enqueue(itemId);
    }
  }

  workerTick();
}

// --------------------------
// Storage: load mode + react to changes
// --------------------------
async function loadMode() {
  const { mode = "ALL" } = await browserApi.storage.local.get("mode");
  state.mode = mode;
  log("Loaded mode:", state.mode);
}

browserApi.storage.onChanged.addListener((changes) => {
  if (changes.mode) {
    state.mode = changes.mode.newValue || "ALL";
    log("Mode changed:", state.mode);
    // Re-apply immediately using cached values; missing values will be fetched
    scanAndFilter();
  }
});

// --------------------------
// Infinite scroll support
// --------------------------
function startObserver() {
  if (state.observer) return;

  state.observer = new MutationObserver(() => {
    scanAndFilter();
  });

  state.observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  log("MutationObserver started");
}

// --------------------------
// Init
// --------------------------
(async function init() {
  // Run only on vinted.* domains
  if (!location.hostname.includes("vinted.")) return;

  await loadMode();
  startObserver();

  // Allow initial hydration
  setTimeout(() => {
    scanAndFilter();
  }, INITIAL_DELAY_MS);

  // Keep worker pumping in case DOM changes slow down
  setInterval(workerTick, WORKER_TICK_MS);
})();
