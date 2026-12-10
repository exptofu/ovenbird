import QRCode from "qrcode";
import "./style.css";

const config = window.BIRD_WALK_CONFIG;
const notice = document.querySelector("#notice");
const sections = ["create", "manage", "join", "thanks"];
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const storageKey = "bird-walk-organizer-sessions";
let widgetId;
let joinToken;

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
    error("This walk could not be saved in your browser. Copy and save the private organizer link.");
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
      remove.className = "secondary";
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

function renderResponses(responses) {
  const list = document.querySelector("#response-list");
  list.replaceChildren();
  for (const response of responses) {
    const item = document.createElement("li");
    const identifier = document.createElement("span");
    identifier.textContent = response.identifier;
    const time = document.createElement("time");
    time.dateTime = new Date(response.submittedAt).toISOString();
    time.textContent = new Date(response.submittedAt).toLocaleString();
    item.append(identifier, time);
    list.append(item);
  }
  document.querySelector("#response-status").textContent = responses.length
    ? `${responses.length} ${responses.length === 1 ? "response" : "responses"}.`
    : "No responses yet.";
}

async function renderManage(token, participantToken, name, expiresAt, responses) {
  show("manage");
  document.querySelector("#managed-walk-name").textContent = name;
  document.querySelector("#organizer-link").value = linkFor("manage", token);
  const participantLink = linkFor("join", participantToken);
  document.querySelector("#participant-link").value = participantLink;
  document.querySelector("#expires").textContent = `Responses expire ${new Date(expiresAt).toLocaleString()}.`;
  renderResponses(responses);
  saveWalk(token, name, expiresAt);
  await QRCode.toCanvas(document.querySelector("#qr"), participantLink, { width: 240, margin: 2 });
}

async function loadManage(token) {
  const response = await request("/walk", { headers: { Authorization: `Bearer ${token}` } });
  const walk = await response.json();
  if (new URLSearchParams(location.hash.slice(1)).get("manage") === token) {
    await renderManage(token, walk.participantToken, walk.name, walk.expiresAt, walk.responses);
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
    body: JSON.stringify({ name: document.querySelector("#walk-name").value, challenge: challenge() })
  });
  const walk = await response.json();
  history.replaceState(null, "", linkFor("manage", walk.organizerToken));
  await renderManage(walk.organizerToken, walk.participantToken, walk.name, walk.expiresAt, []);
}));

document.querySelector("#join-form").addEventListener("submit", (event) => submitForm(event, async () => {
  await request("/response", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: joinToken, identifier: document.querySelector("#identifier").value, challenge: challenge() })
  });
  document.querySelector("#identifier").value = "";
  show("thanks");
}));

for (const kind of ["participant", "organizer"]) {
  document.querySelector(`#copy-${kind}`).addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector(`#${kind}-link`).value);
      notice.textContent = `${kind === "organizer" ? "Private organizer" : "Participant"} link copied.`;
    } catch {
      error("Could not copy the link. Please select and copy it manually.");
    }
  });
}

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

document.querySelector("#refresh-responses").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const status = document.querySelector("#response-status");
  const token = new URLSearchParams(location.hash.slice(1)).get("manage");
  button.disabled = true;
  status.textContent = "Refreshing responses...";
  try {
    const response = await request("/walk", { headers: { Authorization: `Bearer ${token}` } });
    const walk = await response.json();
    if (new URLSearchParams(location.hash.slice(1)).get("manage") === token) renderResponses(walk.responses);
  } catch (err) {
    if (new URLSearchParams(location.hash.slice(1)).get("manage") === token) {
      status.textContent = `Could not refresh responses: ${err.message}`;
    }
  } finally {
    button.disabled = false;
  }
});

function navigate() {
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
