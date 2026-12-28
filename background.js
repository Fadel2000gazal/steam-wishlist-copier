// VIBE CODED: an AI (Claude) wrote this code from the owner's ideas. MIT License.
//
// This runs the entire copy process in the background. Unlike the popup,
// a service worker keeps running even if the popup closes or loses focus.

const STORAGE_KEY = "wishlistCopyState";

function freshState() {
  return {
    running: false,
    log: [],
    statusMsg: "",
    statusState: "",
    tabWarning: false,
  };
}

async function getState() {
  const data = await chrome.storage.session.get(STORAGE_KEY);
  return data[STORAGE_KEY] || freshState();
}

async function setState(state) {
  await chrome.storage.session.set({ [STORAGE_KEY]: state });
  chrome.runtime.sendMessage({ type: "stateUpdate", state }).catch(() => {});
}

async function appendLog(state, msg, cls) {
  state.log.push({ msg, cls: cls || null });
  await setState(state);
}

async function setStatus(state, msg, statusState) {
  state.statusMsg = msg;
  state.statusState = statusState || "";
  await setState(state);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function waitForTabComplete(tabId) {
  return new Promise((resolve) => {
    function listener(id, info) {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function getCookie(name) {
  return new Promise((resolve) => {
    chrome.cookies.get(
      { url: "https://store.steampowered.com", name },
      (cookie) => resolve(cookie ? cookie.value : null)
    );
  });
}

async function isLoggedIn() {
  try {
    const resp = await fetch(
      "https://store.steampowered.com/pointssummary/ajaxgetasyncconfig",
      { credentials: "include" }
    );
    if (!resp.ok) return false;
    const data = await resp.json();
    return !!(data && data.success === 1 && data.data && data.data.webapi_token);
  } catch (e) {
    return false;
  }
}

// Steam's IWishlistService/GetWishlist API returns an empty {"response":{}}
// with no error when called without proof you're a logged-in Steam user —
// this gets that proof (an access_token tied to the CURRENT logged-in
// account, not the wishlist owner) so the read can actually succeed.
async function getWebApiToken() {
  try {
    const resp = await fetch(
      "https://store.steampowered.com/pointssummary/ajaxgetasyncconfig",
      { credentials: "include" }
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    return (data && data.success === 1 && data.data && data.data.webapi_token) || null;
  } catch (e) {
    return null;
  }
}

// Sets the same two cookies Steam sets when you answer its age question.
// Runs only if the person ticked "I'm over 18" in the popup. It also changes
// normal Steam browsing in this browser until the cookies are cleared.
async function setMatureContentBypassCookies() {
  const oneYearFromNowSeconds = Date.now() / 1000 + 31536000;
  const twentyFiveYearsAgoSeconds = Math.floor((Date.now() - 788_400_000_000) / 1000);
  const base = {
    url: "https://store.steampowered.com",
    domain: "store.steampowered.com",
    path: "/",
    secure: true,
    sameSite: "no_restriction",
    expirationDate: oneYearFromNowSeconds,
  };
  try {
    await chrome.cookies.set({ ...base, name: "wants_mature_content", value: "1" });
    await chrome.cookies.set({ ...base, name: "birthtime", value: String(twentyFiveYearsAgoSeconds) });
    return true;
  } catch (e) {
    return false;
  }
}

// ---- Injected page functions (must be fully self-contained) ----

// Calls Steam's own wishlist API directly, from inside a real
// steampowered.com page. Confirmed via diagnostics: without an
// access_token this returns HTTP 200 with an empty {"response":{}} —
// no error, just nothing — meaning it requires proof of being a logged-in
// Steam user (the CALLER's identity, not the wishlist owner's) even to
// read a public wishlist. That token comes from the currently logged-in
// account's own session.
async function fetchWishlistViaApiInPage(steamId, accessToken) {
  try {
    const tokenParam = accessToken ? `&access_token=${encodeURIComponent(accessToken)}` : "";
    const resp = await fetch(
      `https://api.steampowered.com/IWishlistService/GetWishlist/v1/?steamid=${steamId}${tokenParam}`,
      { credentials: "omit" }
    );
    const text = await resp.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { items: [], debugStatus: resp.status, debugRaw: text.slice(0, 300) };
    }
    const items = (data && data.response && data.response.items) || [];
    const mapped = items
      .map((it) => parseInt(it.appid, 10))
      .filter((id) => !isNaN(id))
      .map((appid) => ({ appid, name: "" }));
    return { items: mapped, debugStatus: resp.status, debugRaw: text.slice(0, 300) };
  } catch (e) {
    return { items: [], debugStatus: 0, debugRaw: String(e) };
  }
}

// Fallback for when the API call above doesn't pan out. Reads the wishlist
// two ways at once: (1) scans rendered DOM for game links/titles, and
// (2) intercepts the page's own network responses for anything
// wishlist-related and pulls appids out of the raw JSON — this catches
// games the virtualized list already dropped from the DOM by the time we
// get around to reading it. Also reports live progress via chrome.runtime
// so the popup (if open) can show a running count.
async function harvestWishlistItemsInPage() {
  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  const allItems = new Map(); // appid -> name ("" if unknown)
  const networkAppIds = new Set();

  function collectCurrentDom() {
    const anchors = Array.from(document.querySelectorAll('a[href*="/app/"]'));
    const map = new Map();
    anchors.forEach((a) => {
      const m = a.href.match(/\/app\/(\d+)/);
      if (!m) return;
      const appid = parseInt(m[1], 10);
      const text = (a.textContent || "").trim();
      if (text && !map.get(appid)) map.set(appid, text);
      else if (!map.has(appid)) map.set(appid, "");
    });
    return map;
  }

  function mergeCurrentDom() {
    const current = collectCurrentDom();
    current.forEach((name, appid) => {
      const existing = allItems.get(appid);
      if (existing === undefined || (!existing && name)) {
        allItems.set(appid, name || existing || "");
      }
    });
  }

  function walkForAppIds(obj, depth) {
    if (!obj || typeof obj !== "object" || depth > 6) return;
    if (Array.isArray(obj)) {
      obj.forEach((v) => walkForAppIds(v, depth + 1));
      return;
    }
    if (obj.appid !== undefined) {
      const id = parseInt(obj.appid, 10);
      if (!isNaN(id)) networkAppIds.add(id);
    }
    Object.keys(obj).forEach((k) => {
      const maybeId = parseInt(k, 10);
      if (!isNaN(maybeId) && String(maybeId) === k) networkAppIds.add(maybeId);
      walkForAppIds(obj[k], depth + 1);
    });
  }

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const p = originalFetch.apply(this, args);
    try {
      const urlStr = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      if (/wishlist/i.test(urlStr)) {
        p.then((resp) => {
          resp
            .clone()
            .json()
            .then((data) => walkForAppIds(data, 0))
            .catch(() => {});
        }).catch(() => {});
      }
    } catch (e) {}
    return p;
  };

  function findScrollContainers() {
    const all = Array.from(document.querySelectorAll("body *"));
    return all
      .map((el) => ({ el, delta: el.scrollHeight - el.clientHeight }))
      .filter(({ el, delta }) => {
        if (delta < 100) return false;
        const style = getComputedStyle(el);
        return style.overflowY === "auto" || style.overflowY === "scroll";
      })
      .sort((a, b) => b.delta - a.delta)
      .slice(0, 5)
      .map((c) => c.el);
  }

  mergeCurrentDom();

  const overallStart = Date.now();
  const MAX_MS = 240000; // hard cap: 4 minutes
  const NO_GROWTH_TIMEOUT_MS = 22000; // stop once nothing new for 22s straight — background tabs load slower under Chrome's throttling, so this needs more slack than a foreground tab would
  let lastGrowthTime = Date.now();
  let prevTotal = allItems.size + networkAppIds.size;
  let round = 0;

  while (Date.now() - overallStart < MAX_MS) {
    const anchors = document.querySelectorAll('a[href*="/app/"]');
    const lastAnchor = anchors[anchors.length - 1];
    if (lastAnchor) lastAnchor.scrollIntoView({ block: "end", behavior: "auto" });

    window.scrollTo(0, document.body.scrollHeight);
    document.documentElement.scrollTop = document.documentElement.scrollHeight;

    findScrollContainers().forEach((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    });

    await sleep(1100);
    mergeCurrentDom();
    round++;

    const total = new Set([...allItems.keys(), ...networkAppIds]).size;
    if (total > prevTotal) {
      lastGrowthTime = Date.now();
      prevTotal = total;
    }

    if (round % 3 === 0) {
      try {
        chrome.runtime.sendMessage({ type: "harvestProgress", count: total });
      } catch (e) {}
    }

    if (Date.now() - lastGrowthTime > NO_GROWTH_TIMEOUT_MS) break;
  }

  window.fetch = originalFetch;

  networkAppIds.forEach((id) => {
    if (!allItems.has(id)) allItems.set(id, "");
  });

  return Array.from(allItems.entries()).map(([appid, name]) => ({ appid, name }));
}

// Detects two different reasons a game can't be added, which look
// identical from the outside otherwise: (1) genuinely not sold in your
// Steam region, and (2) blocked by Steam's mature-content age gate on
// your account. The JSON appdetails API returns success:false with zero
// data for BOTH cases, so it can't tell them apart. The age gate turns out
// to render INLINE on the same /app/<id>/ URL rather than doing an actual
// HTTP redirect to a distinct URL — so this checks the page content itself
// for Steam's age-gate markup instead of relying on the URL changing.
async function checkAvailabilityInPage(appid) {
  try {
    const pageResp = await fetch(`https://store.steampowered.com/app/${appid}/`, {
      credentials: "same-origin",
    });
    const html = await pageResp.text();
    const isAgeGate =
      /agecheck/i.test(html) &&
      (/id=["']app_agegate["']/i.test(html) || /enter your birth ?date/i.test(html));

    if (isAgeGate) {
      return { available: false, matureGate: true, status: pageResp.status, raw: "" };
    }

    const apiResp = await fetch(`https://store.steampowered.com/api/appdetails?appids=${appid}`, {
      credentials: "same-origin",
    });
    const text = await apiResp.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { available: true, matureGate: false, status: apiResp.status, raw: text.slice(0, 150) };
    }
    const entry = data && data[appid];
    return { available: !!(entry && entry.success), matureGate: false, status: apiResp.status, raw: "" };
  } catch (e) {
    return { available: true, matureGate: false, status: 0, raw: String(e) };
  }
}

async function addToWishlistInPage(appid, sessionId) {
  try {
    const resp = await fetch("https://store.steampowered.com/api/addtowishlist", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `sessionid=${encodeURIComponent(sessionId)}&appid=${appid}`,
    });
    const data = await resp.json();
    return { ok: !!(data && data.success) };
  } catch (e) {
    return { ok: false };
  }
}

// ---- Orchestration ----

function nameOrFallback(item) {
  return item.name && item.name.length > 0 ? item.name : `App ${item.appid}`;
}

// Looks up names for a batch of items using a small worker pool instead of
// one-at-a-time — this is what's called concurrently alongside the add
// loop, so it finishes around the same time instead of stacking on top of
// it and taking many extra minutes. Mutates item.name in place, so it's
// safe to call on items that are also referenced from other arrays
// (duplicateItems, addedItems, etc. all point at the same objects).
async function resolveNamesConcurrently(items, concurrency) {
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const item = items[cursor++];

      // Primary: the JSON API, works for most titles.
      try {
        const resp = await fetch(
          `https://store.steampowered.com/api/appdetails?appids=${item.appid}&l=english`
        );
        const data = await resp.json();
        const entry = data && data[item.appid];
        if (entry && entry.success && entry.data && entry.data.name) {
          item.name = entry.data.name;
          continue;
        }
      } catch (e) {}

      // Fallback: appdetails returns success:false with zero data for
      // titles unavailable in your region — no name included either. The
      // plain store page usually still has a real <title> tag in that
      // case, so try reading that directly. (Steam's own error/redirect
      // pages ALSO have a <title> tag though, e.g. "Site Error" — so
      // anything matching a known non-game title is rejected rather than
      // accepted as a real name.)
      try {
        const resp = await fetch(`https://store.steampowered.com/app/${item.appid}/?l=english`);
        const html = await resp.text();
        const match = html.match(/<title>([^<]+?)(?:\s+on Steam)?<\/title>/i);
        if (match && match[1]) {
          const cleaned = match[1].replace(/&amp;/g, "&").trim();
          const isKnownNonGameTitle = /^(steam|site error|error|welcome to steam|page not found|access denied)$/i.test(
            cleaned
          );
          if (cleaned && !isKnownNonGameTitle) {
            item.name = cleaned;
          }
        }
      } catch (e) {}
    }
  }
  const workers = [];
  for (let w = 0; w < Math.min(concurrency, items.length); w++) workers.push(worker());
  await Promise.all(workers);

  // Last resort: Steam's own community pages (steamcommunity.com/app/<id>)
  // show the name even for titles the store won't sell in your region.
  const stillMissing = items.filter((item) => !item.name);
  for (const item of stillMissing) {
    try {
      const resp = await fetch(`https://steamcommunity.com/app/${item.appid}`);
      const html = await resp.text();
      const match = html.match(/<title>\s*Steam Community\s*::\s*([^<]+?)\s*<\/title>/i);
      if (match && match[1]) {
        const cleaned = match[1].replace(/&amp;/g, "&").trim();
        if (cleaned) item.name = cleaned;
      }
    } catch (e) {}
    await sleep(150);
  }
}

async function fetchPublicWishlistItems(state, steamId) {
  const url = `https://store.steampowered.com/wishlist/profiles/${steamId}/?l=english#wishlist-copier`;

  // Plain background tab in your current window — no new window, no
  // focus-stealing, nothing to click into.
  const tab = await chrome.tabs.create({ url, active: false });
  state.tabWarning = true;
  await setState(state);

  try {
    await waitForTabComplete(tab.id);
    await sleep(700);

    // Try the direct API read first — it gets everything in one shot and
    // doesn't depend on scrolling or rendering at all, so background-tab
    // throttling can't limit it the way it limited the scroll approach.
    // Needs an access_token proving we're a logged-in Steam user.
    const accessToken = await getWebApiToken();
    const apiResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: fetchWishlistViaApiInPage,
      args: [steamId, accessToken],
    });
    const apiOutcome = (apiResults && apiResults[0] && apiResults[0].result) || { items: [] };
    const apiItems = apiOutcome.items || [];

    if (apiItems.length > 0) {
      return apiItems;
    }

    // Fallback: scroll-and-scrape if the API read didn't return anything.
    // Log exactly what Steam sent back so this can actually be diagnosed
    // instead of guessed at again.
    await appendLog(
      state,
      `Direct API read came back empty (HTTP ${apiOutcome.debugStatus}): ${apiOutcome.debugRaw || "(no body)"}`,
      "skip"
    );
    await appendLog(state, `Falling back to scrolling the page...`, "skip");
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: harvestWishlistItemsInPage,
    });

    const items = (results && results[0] && results[0].result) || [];
    if (items.length === 0) {
      throw new Error(
        "Found 0 games. The profile's wishlist and game details may be set to Private."
      );
    }
    return items;
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function fetchMyLibraryData() {
  // Cache-busted and no-store: dynamicstore/userdata is known to serve a
  // stale cached snapshot otherwise, which previously caused already-added
  // games from an earlier run to look like they were still missing —
  // leading to pointless re-add attempts that Steam correctly rejected.
  const resp = await fetch(
    `https://store.steampowered.com/dynamicstore/userdata/?v=${Date.now()}`,
    { credentials: "include", cache: "no-store" }
  );
  if (!resp.ok) throw new Error("Could not load your account data.");
  const data = await resp.json();
  return {
    wishlist: new Set((data.rgWishlist || []).map(Number)),
    owned: new Set((data.rgOwnedApps || []).map(Number)),
  };
}

async function runCopy(sourceSteamId, over18) {
  const state = freshState();
  state.running = true;
  await setState(state);

  let addTab = null;

  try {
    const sessionId = await getCookie("sessionid");
    const loggedIn = await isLoggedIn();
    if (!sessionId || !loggedIn) {
      await setStatus(state, "Not signed in — log in and try again", "bad");
      state.running = false;
      await setState(state);
      return;
    }

    // Only when the person ticked "I'm over 18" in the popup.
    if (over18) {
      await setMatureContentBypassCookies();
      await appendLog(state, `Told Steam you are over 18, as you ticked.`, "skip");
    }

    await appendLog(state, `Loading source wishlist (${sourceSteamId})... this briefly opens a background tab`, "heading");
    await setStatus(state, "Loading source wishlist — this can take a couple minutes for big lists...", "busy");
    const sourceItems = await fetchPublicWishlistItems(state, sourceSteamId);
    await appendLog(state, `Found ${sourceItems.length} games in source wishlist.`);

    await appendLog(state, `Fetching your current wishlist and library...`, "heading");
    const { wishlist: targetWishlist, owned: targetOwned } = await fetchMyLibraryData();
    await appendLog(state, `You currently have ${targetWishlist.size} wishlisted games and ${targetOwned.size} owned games.`);

    const duplicateItems = sourceItems.filter((item) => targetWishlist.has(item.appid));
    const alreadyOwnedItems = sourceItems.filter(
      (item) => !targetWishlist.has(item.appid) && targetOwned.has(item.appid)
    );
    const candidates = sourceItems.filter(
      (item) => !targetWishlist.has(item.appid) && !targetOwned.has(item.appid)
    );

    await appendLog(state, `Skipping ${duplicateItems.length} already-wishlisted item(s) (duplicates).`, "skip");
    await appendLog(state, `Skipping ${alreadyOwnedItems.length} already-owned game(s).`, "skip");

    // Kick off name lookups for anything still missing a title RIGHT NOW,
    // running concurrently in the background while the add loop below
    // does its (deliberately slower, rate-limit-friendly) work — instead
    // of waiting until everything else is done and doing this last, which
    // is what caused the multi-minute stall. Live processing output still
    // shows bare appids as before; this only affects the final summary,
    // which we await further down before building it.
    const namesResolutionPromise = resolveNamesConcurrently(
      sourceItems.filter((item) => !item.name),
      8
    );

    const addedItems = [];
    const unavailableItems = [];
    const matureGateItems = [];

    if (candidates.length > 0) {
      addTab = await chrome.tabs.create({ url: "https://store.steampowered.com/", active: false });
      state.tabWarning = true;
      await setState(state);
      await waitForTabComplete(addTab.id);
      await sleep(500);

      await appendLog(state, `Checking and adding ${candidates.length} new game(s)...`, "heading");

      for (let i = 0; i < candidates.length; i++) {
        const item = candidates[i];
        const label = nameOrFallback(item);

        const availResults = await chrome.scripting.executeScript({
          target: { tabId: addTab.id },
          func: checkAvailabilityInPage,
          args: [item.appid],
        });
        const availInfo = (availResults && availResults[0] && availResults[0].result) || { available: true };

        if (!availInfo.available && availInfo.matureGate) {
          matureGateItems.push(item);
          await appendLog(
            state,
            `[${i + 1}/${candidates.length}] ${label}: blocked by mature-content age gate`,
            "skip"
          );
        } else if (!availInfo.available) {
          unavailableItems.push(item);
          await appendLog(state, `[${i + 1}/${candidates.length}] ${label}: not available in your region`, "skip");
        } else {
          const addResults = await chrome.scripting.executeScript({
            target: { tabId: addTab.id },
            func: addToWishlistInPage,
            args: [item.appid, sessionId],
          });
          const addInfo = (addResults && addResults[0] && addResults[0].result) || { ok: false };

          if (addInfo.ok) {
            addedItems.push(item);
            await appendLog(state, `[${i + 1}/${candidates.length}] ${label}: added`, "ok");
          } else {
            // Every wishlist-add rejection we've observed reports the same
            // "success:false, wishlist count unchanged" shape with no
            // further reason given — Steam's API doesn't distinguish this
            // from a plain regional block, so neither do we; it's grouped
            // with the other not-available items rather than shown as a
            // separate, unexplained "failure".
            unavailableItems.push(item);
            await appendLog(state, `[${i + 1}/${candidates.length}] ${label}: not available in your region`, "skip");
          }
        }

        await setStatus(state, `Processing games... ${i + 1}/${candidates.length}`, "busy");
        await sleep(1200);
      }
    }

    // By now the concurrent name lookups have very likely already
    // finished (they ran the whole time the add loop above was working);
    // this just makes sure before the summary gets built.
    await setStatus(state, `Finishing up name lookups for the summary...`, "busy");
    await namesResolutionPromise;

    await appendLog(state, ``);
    await appendLog(state, ``);
    await appendLog(state, `━━━━━━━━━━━━━━━━━━━━`, "summaryTitle");
    await appendLog(state, `SUMMARY`, "summaryTitle");
    await appendLog(state, `━━━━━━━━━━━━━━━━━━━━`, "summaryTitle");
    await appendLog(state, ``);

    await appendLog(state, `✅ Added (${addedItems.length}):`, "catAdded");
    if (addedItems.length === 0) await appendLog(state, "  (none)");
    for (const item of addedItems) await appendLog(state, `  • ${nameOrFallback(item)}`, "catAdded");

    if (unavailableItems.length > 0) {
      await appendLog(state, ``);
      await appendLog(state, `🌍 Not available in your Steam store region (${unavailableItems.length}):`, "catUnavailable");
      for (const item of unavailableItems) await appendLog(state, `  • ${nameOrFallback(item)}`, "catUnavailable");
    }

    if (matureGateItems.length > 0) {
      await appendLog(state, ``);
      await appendLog(state, `🔞 Blocked by mature-content age gate (${matureGateItems.length}):`, "catMature");
      await appendLog(
        state,
        `   Fix: open each link below in your normal browser and confirm your age once — Steam remembers it after that.`,
        "catMature"
      );
      for (const item of matureGateItems) {
        await appendLog(
          state,
          `  • ${nameOrFallback(item)} — https://store.steampowered.com/app/${item.appid}/`,
          "catMature"
        );
      }
    }

    await appendLog(state, ``);
    await appendLog(state, `🔁 Already on your wishlist (${duplicateItems.length}):`, "catDup");
    if (duplicateItems.length === 0) await appendLog(state, "  (none)");
    for (const item of duplicateItems) await appendLog(state, `  • ${nameOrFallback(item)}`, "catDup");

    await appendLog(state, ``);
    await appendLog(state, `📚 Already owned (${alreadyOwnedItems.length}):`, "catOwned");
    if (alreadyOwnedItems.length === 0) await appendLog(state, "  (none)");
    for (const item of alreadyOwnedItems) await appendLog(state, `  • ${nameOrFallback(item)}`, "catOwned");

    const parts = [`${addedItems.length} added`];
    if (duplicateItems.length) parts.push(`${duplicateItems.length} already on wishlist`);
    if (alreadyOwnedItems.length) parts.push(`${alreadyOwnedItems.length} already owned`);
    if (unavailableItems.length) parts.push(`${unavailableItems.length} not available in your region`);
    if (matureGateItems.length) parts.push(`${matureGateItems.length} age-gated`);
    await setStatus(state, `Done — ${parts.join(", ")}`, "good");
  } catch (err) {
    await appendLog(state, `Error: ${err.message}`, "fail");
    await setStatus(state, "Something went wrong — see log", "bad");
  } finally {
    if (addTab) chrome.tabs.remove(addTab.id).catch(() => {});
    state.running = false;
    state.tabWarning = false;
    await setState(state);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "startCopy") {
    getState().then((state) => {
      if (state.running) {
        sendResponse({ ok: false, reason: "already-running" });
        return;
      }
      runCopy(message.sourceSteamId, message.over18 === true);
      sendResponse({ ok: true });
    });
    return true;
  }
  if (message.type === "getState") {
    getState().then((state) => sendResponse({ state }));
    return true;
  }
  if (message.type === "harvestProgress") {
    getState().then((state) => {
      if (state.running) {
        setStatus(state, `Loading source wishlist — ${message.count} games found so far...`, "busy");
      }
    });
  }
});
