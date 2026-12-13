import QRCode from "qrcode";
import { participantEmailUrl } from "./email.js";
import "./style.css";

const config = {
  ...window.BIRD_WALK_CONFIG,
  ...(import.meta.env.DEV && import.meta.env.VITE_API_URL ? { apiUrl: import.meta.env.VITE_API_URL } : {}),
  ...(import.meta.env.DEV && import.meta.env.VITE_TURNSTILE_SITE_KEY ? { turnstileSiteKey: import.meta.env.VITE_TURNSTILE_SITE_KEY } : {})
};
const notice = document.querySelector("#notice");
const sections = ["create", "manage", "join", "thanks"];
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const storageKey = "bird-walk-organizer-sessions";
let widgetId;
let joinToken;
let installPrompt;
let attendeeUrl;
let responsesBusy = false;
let checkingResponses = false;
let walkExpiresAt;
let refreshTimer;
let refreshFrame;
const refreshInterval = 10_000;

const themeToggle = document.querySelector("#theme-toggle");
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const themeKey = "bird-walk-theme";
try {
  const savedTheme = localStorage.getItem(themeKey);
  if (savedTheme === "light" || savedTheme === "dark") document.documentElement.dataset.theme = savedTheme;
} catch {
  console.error("Your theme preference could not be loaded from this browser.");
}

function updateThemeToggle() {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : systemDark.matches;
  document.querySelector("#theme-sun").toggleAttribute("hidden", !dark);
  document.querySelector("#theme-moon").toggleAttribute("hidden", dark);
  themeToggle.setAttribute("aria-label", `Switch to ${dark ? "light" : "dark"} theme`);
}

themeToggle.addEventListener("click", () => {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : systemDark.matches;
  const theme = dark ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  updateThemeToggle();
  try {
    localStorage.setItem(themeKey, theme);
  } catch {
    error("Your theme preference could not be saved in this browser.");
  }
});
systemDark.addEventListener("change", updateThemeToggle);
updateThemeToggle();

function show(section) {
  for (const id of sections) document.getElementById(id).hidden = id !== section;
}

function error(message) {
  notice.textContent = message;
}

async function request(path, options = {}) {
  const response = await fetch(`${config.apiUrl.replace(/\/$/, "")}${path}`, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || "Something went wrong. Please try again.");
  }
  return response;
}

function linkFor(kind, token) {
  const url = new URL(location.href);
  url.search = "";
  url.hash = `${kind}=${token}`;
  return url.href;
}

function defaultWalkName(date) {
  const month = date.toLocaleString("en-US", { month: "short" });
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours() % 12 || 12).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  const period = date.getHours() < 12 ? "AM" : "PM";
  return `${month} ${day} ${date.getFullYear()}, ${hour}:${minute} ${period}`;
}

function savedWalks() {
  const walks = JSON.parse(localStorage.getItem(storageKey) || "[]");
  if (!Array.isArray(walks) || walks.some((walk) =>
    !walk || typeof walk.name !== "string" || typeof walk.token !== "string" || !tokenPattern.test(walk.token) ||
    !Number.isFinite(walk.expiresAt))) {
    throw new Error("Saved walks could not be read. Your browser data may be unavailable or damaged.");
  }
  return walks.filter((walk) => walk.expiresAt > Date.now());
}

function saveWalk(token, name, expiresAt) {
  try {
    const walks = savedWalks().filter((walk) => walk.token !== token);
    walks.unshift({ token, name, expiresAt });
    localStorage.setItem(storageKey, JSON.stringify(walks));
  } catch {
    error("This walk could not be saved in your browser. Copy and save this page's address.");
  }
}

function renderSavedWalks() {
  const list = document.querySelector("#saved-walk-list");
  const container = document.querySelector("#saved-walks");
  list.replaceChildren();
  try {
    const walks = savedWalks();
    localStorage.setItem(storageKey, JSON.stringify(walks));
    container.hidden = walks.length === 0;
    for (const walk of walks) {
      const item = document.createElement("li");
      const description = document.createElement("div");
      const link = document.createElement("a");
      link.href = linkFor("manage", walk.token);
      link.textContent = walk.name;
      const expires = document.createElement("small");
      expires.textContent = `Expires ${new Date(walk.expiresAt).toLocaleString()}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${walk.name} from this device`);
      remove.addEventListener("click", () => {
        try {
          localStorage.setItem(storageKey, JSON.stringify(savedWalks().filter((entry) => entry.token !== walk.token)));
          renderSavedWalks();
        } catch {
          error("Could not remove the saved walk from this browser.");
        }
      });
      description.append(link, expires);
      item.append(description, remove);
      list.append(item);
    }
  } catch {
    container.hidden = true;
    error("Saved walks could not be read. Your browser data may be unavailable or damaged.");
  }
}

function renderResponses(responses, removedResponses) {
  function renderList(selector, entries, removed) {
    const list = document.querySelector(selector);
    list.replaceChildren();
    for (const response of entries) {
      const item = document.createElement("li");
      const identifier = document.createElement("span");
      identifier.textContent = response.identifier;
      const button = document.createElement("button");
      button.type = "button";
      button.className = removed ? "secondary" : "danger";
      button.textContent = removed ? "Restore" : "Remove";
      button.setAttribute("aria-label", `${button.textContent} ${response.identifier}`);
      button.addEventListener("click", () => updateResponse(response.id, !removed));
      item.append(identifier, button);
      list.append(item);
    }
  }
  renderList("#response-list", responses, false);
  renderList("#removed-response-list", removedResponses, true);
  document.querySelector("#email-participants").href = participantEmailUrl(
    document.querySelector("#managed-walk-name").textContent,
    responses.map((response) => response.identifier)
  );
  document.querySelector("#response-status").textContent = responses.length
    ? `${responses.length} ${responses.length === 1 ? "response" : "responses"}.`
    : "No responses yet.";
  document.querySelector("#removed-count").textContent = removedResponses.length;
  document.querySelector("#empty-removed").hidden = removedResponses.length !== 0;
  if (responsesBusy) setResponsesBusy(true);
}

async function renderManage(token, participantToken, name, expiresAt, responses, removedResponses) {
  show("manage");
  walkExpiresAt = expiresAt;
  document.querySelector("#managed-walk-name").textContent = name;
  attendeeUrl = linkFor("join", participantToken);
  document.querySelector("#attendee-url-fallback").hidden = true;
  document.querySelector("#attendee-url-fallback").textContent = "";
  document.querySelector("#expires").textContent = `Responses expire ${new Date(expiresAt).toLocaleString()}.`;
  renderResponses(responses, removedResponses);
  saveWalk(token, name, expiresAt);
  scheduleRefresh();
  await QRCode.toCanvas(document.querySelector("#qr"), attendeeUrl, { width: 240, margin: 2 });
}

async function getWalk(token, signal) {
  const response = await request("/walk", { headers: { Authorization: `Bearer ${token}` }, signal });
  const walk = await response.json();
  const validEntry = (entry) => entry && Number.isSafeInteger(entry.id) && typeof entry.identifier === "string";
  if (!walk || !Array.isArray(walk.responses) || !Array.isArray(walk.removedResponses) ||
      !walk.responses.every(validEntry) || !walk.removedResponses.every(validEntry)) {
    throw new Error("The server returned incompatible response data. Check that the database migration and Worker are up to date.");
  }
  return walk;
}

async function loadManage(token) {
  const walk = await getWalk(token);
  if (new URLSearchParams(location.hash.slice(1)).get("manage") === token) {
    await renderManage(token, walk.participantToken, walk.name, walk.expiresAt, walk.responses, walk.removedResponses);
  }
}

function mountTurnstile(section) {
  const container = document.querySelector(`#${section} .turnstile`);
  const start = () => {
    if (!window.turnstile) {
      error("The verification service could not be loaded. Please check your connection and refresh.");
      return;
    }
    widgetId = window.turnstile.render(container, { sitekey: config.turnstileSiteKey });
  };
  if (window.turnstile || document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}

function challenge() {
  const token = window.turnstile?.getResponse(widgetId);
  if (!token) throw new Error("Please complete the verification first.");
  return token;
}

function resetChallenge() {
  if (widgetId !== undefined) window.turnstile?.reset(widgetId);
}

async function submitForm(event, action) {
  event.preventDefault();
  notice.textContent = "";
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try {
    await action();
  } catch (err) {
    error(err.message);
    resetChallenge();
  } finally {
    button.disabled = false;
  }
}

document.querySelector("#create-form").addEventListener("submit", (event) => submitForm(event, async () => {
  const response = await request("/walk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: document.querySelector("#walk-name").value.trim() || defaultWalkName(new Date()),
      walkType: document.querySelector('input[name="walk-type"]:checked').value,
      challenge: challenge()
    })
  });
  const walk = await response.json();
  history.replaceState(null, "", linkFor("manage", walk.organizerToken));
  await renderManage(walk.organizerToken, walk.participantToken, walk.name, walk.expiresAt, [], []);
}));

document.querySelector("#join-form").addEventListener("submit", (event) => submitForm(event, async () => {
  const response = await request("/response", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: joinToken, identifier: document.querySelector("#identifier").value, challenge: challenge() })
  });
  const result = await response.json();
  document.querySelector("#identifier").value = "";
  document.querySelector("#donation").hidden = result.walkType !== "birds-georgia";
  show("thanks");
  if (result.walkType !== "birds-georgia" && result.walkType !== "unaffiliated") {
    error("Your response was sent, but the server returned an incompatible walk type. Please tell your organizer.");
  }
}));

document.querySelector("#copy-attendee").addEventListener("click", async () => {
  const fallback = document.querySelector("#attendee-url-fallback");
  fallback.hidden = true;
  fallback.textContent = "";
  try {
    await navigator.clipboard.writeText(attendeeUrl);
    notice.textContent = "Attendee URL copied.";
  } catch {
    fallback.textContent = attendeeUrl;
    fallback.hidden = false;
    error("Could not copy the attendee URL. Please copy it below.");
  }
});

const installSection = document.querySelector("#install-section");
const installStatus = document.querySelector("#install-status");
if (window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches || navigator.standalone) {
  installSection.hidden = true;
}

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
});

window.addEventListener("appinstalled", () => {
  installPrompt = undefined;
  installSection.hidden = true;
});

document.querySelector("#install-app").addEventListener("click", async () => {
  if (!installPrompt) {
    installStatus.textContent = "Couldn't install automatically. On iOS, use Share, then Add to Home Screen. Otherwise, use your browser's menu to install the app or add it to your home screen.";
    return;
  }
  const prompt = installPrompt;
  installPrompt = undefined;
  try {
    const result = await prompt.prompt();
    installStatus.textContent = result.outcome === "accepted"
      ? "Follow your browser's prompt to finish installing."
      : "Installation cancelled. You can also use your browser's menu to install the app.";
  } catch {
    installStatus.textContent = "Could not open the install prompt. Please use your browser's menu to install the app.";
  }
});

document.querySelector("#download").addEventListener("click", async () => {
  notice.textContent = "";
  try {
    const token = new URLSearchParams(location.hash.slice(1)).get("manage");
    const response = await request("/export.txt", { headers: { Authorization: `Bearer ${token}` } });
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "bird-walk-responses.txt";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    error(err.message);
  }
});

function currentOrganizerToken() {
  return new URLSearchParams(location.hash.slice(1)).get("manage");
}

function setResponsesBusy(busy) {
  responsesBusy = busy;
  document.querySelectorAll("#responses button").forEach((button) => { button.disabled = busy; });
}

async function refreshResponses(token, signal) {
  const walk = await getWalk(token, signal);
  if (currentOrganizerToken() === token) renderResponses(walk.responses, walk.removedResponses);
}

async function updateResponse(id, removed) {
  if (responsesBusy) return;
  const status = document.querySelector("#response-status");
  const token = currentOrganizerToken();
  let updated = false;
  setResponsesBusy(true);
  showRefreshChecking("Updating responses...");
  status.textContent = removed ? "Removing response..." : "Restoring response...";
  try {
    await request("/response/state", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id, removed })
    });
    updated = true;
    await refreshResponses(token);
  } catch (err) {
    if (currentOrganizerToken() === token) {
      status.textContent = updated
        ? `Response updated, but the list could not be refreshed: ${err.message}`
        : `Could not update response: ${err.message}`;
    }
  } finally {
    setResponsesBusy(false);
    scheduleRefresh();
  }
}

function stopRefreshTimer() {
  clearTimeout(refreshTimer);
  cancelAnimationFrame(refreshFrame);
  const progress = document.querySelector("#refresh-progress");
  progress.classList.remove("is-waiting", "is-checking");
  progress.style.removeProperty("animation-duration");
}

function showRefreshChecking(message) {
  stopRefreshTimer();
  if (document.hidden || document.querySelector("#manage").hidden || !currentOrganizerToken()) return;
  document.querySelector("#refresh-progress").classList.add("is-checking");
  document.querySelector("#refresh-label").textContent = message;
}

function scheduleRefresh() {
  stopRefreshTimer();
  if (document.querySelector("#manage").hidden || !currentOrganizerToken()) return;
  const label = document.querySelector("#refresh-label");
  if (document.hidden) {
    label.textContent = "Refresh paused";
    return;
  }
  if (responsesBusy) return;
  if (Date.now() >= walkExpiresAt) {
    document.querySelector("#response-status").textContent = "This walk has expired.";
    label.textContent = "Refresh stopped";
    return;
  }
  label.textContent = "Refreshes every 10 seconds";
  const progress = document.querySelector("#refresh-progress");
  refreshFrame = requestAnimationFrame(() => {
    refreshFrame = requestAnimationFrame(() => {
      progress.style.animationDuration = `${refreshInterval}ms`;
      progress.classList.add("is-waiting");
      refreshTimer = setTimeout(autoRefreshResponses, refreshInterval);
    });
  });
}

async function autoRefreshResponses() {
  stopRefreshTimer();
  if (document.hidden || document.querySelector("#manage").hidden || responsesBusy) return;
  const token = currentOrganizerToken();
  if (!token) return;
  if (Date.now() >= walkExpiresAt) {
    document.querySelector("#response-status").textContent = "This walk has expired.";
    document.querySelector("#refresh-label").textContent = "Refresh stopped";
    return;
  }
  setResponsesBusy(true);
  checkingResponses = true;
  showRefreshChecking("Checking for responses...");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    await refreshResponses(token, controller.signal);
  } catch (err) {
    if (currentOrganizerToken() === token) {
      document.querySelector("#response-status").textContent = `Could not refresh responses: ${err.message}`;
    }
  } finally {
    clearTimeout(timeout);
    checkingResponses = false;
    setResponsesBusy(false);
    scheduleRefresh();
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) scheduleRefresh();
  else if (responsesBusy) showRefreshChecking(checkingResponses ? "Checking for responses..." : "Updating responses...");
  else autoRefreshResponses();
});

function navigate() {
  stopRefreshTimer();
  if (widgetId !== undefined) window.turnstile?.remove(widgetId);
  widgetId = undefined;
  notice.textContent = "";
  const params = new URLSearchParams(location.hash.slice(1));
  joinToken = params.get("join");
  const manageToken = params.get("manage");
  if (!config?.apiUrl || !config?.turnstileSiteKey) {
    show(null);
    error("This site needs to be configured before it can create or join walks.");
  } else if (joinToken && tokenPattern.test(joinToken)) {
    show("join");
    mountTurnstile("join");
  } else if (manageToken && tokenPattern.test(manageToken)) {
    show(null);
    loadManage(manageToken).catch((err) => {
      if (new URLSearchParams(location.hash.slice(1)).get("manage") === manageToken) error(err.message);
    });
  } else if (location.hash) {
    show(null);
    error("This walk link is invalid. Please ask the organizer for a new link.");
  } else {
    show("create");
    renderSavedWalks();
    mountTurnstile("create");
  }
}

window.addEventListener("hashchange", navigate);
navigate();
