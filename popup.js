// VIBE CODED: an AI (Claude) wrote this code from the owner's ideas. MIT License.
const sourceInput = document.getElementById("sourceInput");
const startBtn = document.getElementById("startBtn");
const statusEl = document.getElementById("status");
const statusDot = document.getElementById("statusDot");
const logEl = document.getElementById("log");
const infoToggle = document.getElementById("infoToggle");
const instructions = document.getElementById("instructions");
const tabWarning = document.getElementById("tabWarning");
const copyBtn = document.getElementById("copyBtn");
const logActions = document.getElementById("logActions");

document.getElementById("version").textContent = "Version " + chrome.runtime.getManifest().version;

let currentLogLines = [];

infoToggle.addEventListener("click", () => {
  infoToggle.classList.toggle("open");
  instructions.classList.toggle("open");
});

function renderLog(lines) {
  currentLogLines = lines || [];
  logEl.innerHTML = "";
  const hasContent = currentLogLines.length > 0;
  logEl.classList.toggle("visible", hasContent);
  logActions.classList.toggle("visible", hasContent);
  currentLogLines.forEach(({ msg, cls }) => {
    const line = document.createElement("div");
    if (cls) line.className = cls;
    line.textContent = msg;
    logEl.appendChild(line);
  });
  logEl.scrollTop = logEl.scrollHeight;
}

copyBtn.addEventListener("click", () => {
  const text = currentLogLines.map((l) => l.msg).join("\n");
  navigator.clipboard.writeText(text).then(() => {
    copyBtn.textContent = "✅ Copied";
    copyBtn.classList.add("copied");
    setTimeout(() => {
      copyBtn.textContent = "📋 Copy output";
      copyBtn.classList.remove("copied");
    }, 1500);
  });
});

function setStatus(msg, state) {
  statusEl.textContent = msg;
  statusDot.className = "dot" + (state ? " " + state : "");
}

function showTabWarning(show) {
  tabWarning.classList.toggle("visible", !!show);
}

function extractSteamId(input) {
  const trimmed = input.trim();
  const match = trimmed.match(/profiles\/(\d{17})/);
  if (match) return match[1];
  if (/^\d{17}$/.test(trimmed)) return trimmed;
  return null;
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

async function checkLoginStatus() {
  const loginCookie = await getCookie("steamLoginSecure");
  if (!loginCookie) {
    setStatus("Not signed in to Steam in this browser", "bad");
    startBtn.disabled = true;
    return;
  }
  const ok = await isLoggedIn();
  if (ok) {
    setStatus("Signed in — ready", "good");
    startBtn.disabled = false;
  } else {
    setStatus("Couldn't confirm login — open store.steampowered.com and sign in, then reopen this popup", "bad");
    startBtn.disabled = true;
  }
}

function applyState(state) {
  renderLog(state.log || []);
  if (state.statusMsg) setStatus(state.statusMsg, state.statusState || "");
  showTabWarning(state.tabWarning);
  startBtn.disabled = !!state.running;
}

// Live updates from the background worker while this popup is open.
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "stateUpdate") {
    applyState(message.state);
  }
});

startBtn.addEventListener("click", () => {
  const sourceSteamId = extractSteamId(sourceInput.value);
  if (!sourceSteamId) {
    setStatus("Enter a valid wishlist URL or SteamID64", "bad");
    return;
  }
  startBtn.disabled = true;
  setStatus("Starting...", "busy");
  chrome.runtime.sendMessage({ type: "startCopy", sourceSteamId, over18: document.getElementById("over18").checked }, (resp) => {
    if (!resp || !resp.ok) {
      setStatus("A copy is already running — check back shortly", "bad");
    }
  });
});

// On open: check login, then pick up whatever state the background worker
// already has — this is what lets you safely close the popup mid-run and
// reopen it later to see live or completed progress instead of losing it.
// If no run has ever produced output, we keep showing the sign-in status
// instead of overwriting it with a generic idle message.
(async function init() {
  await checkLoginStatus();
  chrome.runtime.sendMessage({ type: "getState" }, (resp) => {
    if (!resp || !resp.state) return;
    const state = resp.state;
    const hasRunOutput = state.running || (state.log && state.log.length > 0);
    if (hasRunOutput) {
      applyState(state);
    } else {
      renderLog(state.log || []);
      showTabWarning(state.tabWarning);
      startBtn.disabled = !!state.running;
    }
  });
})();
