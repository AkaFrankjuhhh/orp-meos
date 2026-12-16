import { $, escapeHtml as esc } from "../core.js";
import { apiJson } from "../api.js";

const stamp = value => new Date(value).toLocaleString("nl-NL", { dateStyle: "medium", timeStyle: "short" });
const empty = text => `<p class="desk-muted">${esc(text)}</p>`;
const entry = (title, subtitle, attr) => `<button type="button" class="desk-item" ${attr}><strong>${esc(title)}</strong><small>${esc(subtitle)}</small></button>`;
const action = (name, title, id = "") => `<button type="button" class="meos-secondary" data-desk="${name}" data-id="${esc(id)}">${esc(title)}</button>`;
let current, api, revision = 0;
const report = message => {
  const box = $("#deskStatus");
  box.textContent = message;
  box.hidden = false;
  clearTimeout(report.timer);
  report.timer = setTimeout(() => { box.hidden = true; }, 4000);
};

function renderDesk(data) {
  current = data;
  $("#deskOpened").innerHTML = data.opened.map(row => entry(row.name, row.id, `data-open-profile="${esc(row.id)}"`)).join("") || empty("Geopende profielen verschijnen hier tijdens je dienst.");
  $("#deskSearches").innerHTML = data.searches.map((row,i) => action("search", row.q, String(i))).join("") || empty("Je laatste tien zoekopdrachten verschijnen hier.");
  if (api.searchOnly) return;
  for (const result of document.querySelectorAll(".meos-person-row[data-open-profile]")) {
    const labels = data.signals.filter(row => row.personId === result.dataset.openProfile).map(row => row.type);
    result.classList.toggle("wanted", Boolean(labels.length));
    result.querySelectorAll("[data-alert]").forEach(node => node.remove());
    result.querySelector(".meos-result-meta")?.insertAdjacentHTML("afterbegin", labels.map(label =>
      `<span class="meos-chip" data-alert>${esc(label)}</span>`).join(""));
  }
  const warrants = data.signals.filter(row => row.type === "Actief arrestatiebevel");
  $("#dashboardWarrantCount").textContent = warrants.length;
  $("#deskSignals").textContent = data.signals.length;
  $("#deskDraftCount").textContent = data.draftCount;
  $("#deskStatusText").textContent = data.status;
  $("#warrantCount").textContent = warrants.length + " actief";
  $("#warrantOverview").innerHTML = warrants.map(row => entry(row.name, row.message + " · " + stamp(row.at), `data-open-profile="${esc(row.personId)}"`)).join("") || empty("Geen actieve arrestatiebevelen in MEOS.");
  $("#deskDrafts").innerHTML = data.drafts.map(row => entry(row.title, stamp(row.updatedAt), `data-desk="draft" data-id="${esc(row.id)}"`)).join("") || empty("Je hebt geen openstaande concepten.");
  $("#deskAlerts").innerHTML = data.signals.map(row => entry(row.name, row.type, `data-open-profile="${esc(row.personId)}"`)).join("") || empty("Geen actieve signaleringen.");
  $("#deskMessages").innerHTML = data.announcements.map(row => `<div class="desk-post"><p>${esc(row.message)}</p><small>${esc(row.actor)} · ${stamp(row.at)}</small>
    ${api.manager() ? action("unpublish","Intrekken",row.id) : ""}</div>`).join("") || empty("Nog geen mededelingen.");
  if (!data.events) $("#deskLog").replaceChildren();
  else $("#deskLog").innerHTML = `<details class="meos-panel"><summary>Activiteit in de pilot</summary>${history(data.events)}</details>`;
}

export async function refreshDesk() {
  const request = ++revision;
  try {
    const { desk } = await apiJson("/api/meos/desk", { cache: "no-store", headers: { "X-MEOS-Background": "1" } });
    if (revision === request) renderDesk(desk);
  } catch { report("Werkoverzicht kon niet worden bijgewerkt."); }
}

function history(rows) {
  return rows.map(row => `<p class="desk-post">${esc(row.action)} · ${esc(row.actor)} · ${stamp(row.at)} ${row.personId ? action("visit", row.personId, row.personId) : ""}</p>`).join("") || empty("Geen activiteit.");
}

export function banners(person) {
  return (person.signals || []).map(row => `<div class="desk-alert"><strong>${esc(row.type)}</strong>
    <p>${esc(row.message)}</p><small>${esc(row.actor)} · ${stamp(row.at)}${row.until ? " · tot " + stamp(row.until) : ""}</small>
    ${api.manager() ? action("close", "Intrekken", row.id) : ""}</div>`).join("");
}

export function profileDesk(person, writable) {
  return `<article class="meos-panel">
    <h2>Snel handelen</h2>
    <div class="desk-actions">
      ${writable ? `<button type="button" class="meos-secondary" data-quick-note>Notitie</button>
      <button type="button" class="meos-secondary" data-quick-record>Strafblad</button>
      ${action("signal", "Signalering", person.id)}${action("warrant", "Arrestatiebevel", person.id)}` : ""}
      ${action("copy", "Kopieer BSN", person.bsn)}
      ${person.fingerprint ? action("copy", "Kopieer vingerafdruk", person.fingerprint) : ""}
    </div>
    <p class="desk-muted">Alle registraties blijven in de pilot. Voertuigen, woningen en rijbewijzen zijn niet gekoppeld.</p>
    <small data-check-time>ORP-profiel opgehaald om ${new Date().toLocaleTimeString("nl-NL")}</small>
  </article>
  ${person.history ? `<details class="meos-panel"><summary>Historie en herstel</summary>
    ${person.removed.map(row => `<p class="desk-post">${esc(row.label)} · ${stamp(row.at)} ${action("restore", "Herstellen", row.id)}</p>`).join("")}
    ${history(person.history)}</details>
    <details class="meos-panel"><summary>Gearchiveerde strafbladen (${person.archived.length})</summary>
    ${person.archived.map(row => `<div class="desk-post"><strong>${esc(row.date)} · ${esc(row.verbalist)}</strong><p>${esc(row.note)}</p>${action("record", "Print / PDF", row.id)}</div>`).join("") || empty("Archief is leeg.")}</details>` : ""}`;
}

function edit(command, id) {
  const publish = command === "publish";
  const dialog = $("#deskDialog");
  const title = publish ? "Mededeling publiceren" : "Signalering plaatsen";
  dialog.innerHTML = `<form class="desk-form">
    <h2>${title}</h2>
    ${publish ? "" : `<p>${esc(api.person()?.name)} · ${esc(id)}</p>
      <label>Soort<select name="type">${current.types.map(type => `<option ${command === "warrant" && type === "Actief arrestatiebevel" ? "selected" : ""}>${esc(type)}</option>`).join("")}</select></label>
      <label>Geldig tot (optioneel)<input type="datetime-local" name="until"></label>`}
    <label>${publish ? "Bericht" : "Reden"}<textarea name="message" maxlength="1000" rows="5" required></textarea></label>
    <p role="alert"></p>
    <div class="desk-actions"><button type="submit" class="meos-primary">${title}</button>${action("cancel", "Annuleren")}</div>
  </form>`;
  dialog.querySelector("form").onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const body = Object.fromEntries(new FormData(form));
    form.querySelector("[type=submit]").disabled = true;
    try {
      if (body.until) body.until = new Date(body.until).toISOString();
      await save({ ...body, command: publish ? "publish" : "signal", personId: id });
      dialog.close();
    } catch (error) { form.querySelector("[role=alert]").textContent = error.message; }
    finally { form.querySelector("[type=submit]").disabled = false; }
  };
  dialog.showModal();
}

async function save(body) {
  const { desk } = await apiJson("/api/meos/desk", { method: "POST", body });
  revision++;
  renderDesk(desk);
  report("Wijziging opgeslagen in MEOS.");
  if (api.page() === "profile") await api.open(api.person().id, false);
}

function preview() {
  // A separate local sheet with no stored data, request hooks or citizen lookup.
  const dialog = $("#deskDialog");
  dialog.classList.add("presenting");
  dialog.innerHTML = `<div class="desk-form">
    <h2>Presentatie · leeg dossier</h2>
    <p>Geen persoonsgegevens. Wijzigingen verdwijnen bij sluiten.</p>
    <div class="desk-actions">${["Voertuig", "Woning", "Boete", "Strafblad", "Proces-verbaal"].map(label => action("example", label, label)).join("")}</div>
    <div data-preview-fields></div><div>${action("cancel","Sluiten")}</div></div>`;
  dialog.showModal();
  dialog.querySelector("[data-desk=example]").click();
}

async function handle(button) {
  const { desk, id } = button.dataset;
  if (desk === "cancel") return $("#deskDialog").close();
  if (desk === "preview") return preview();
  if (desk === "example") {
    const fields = { Voertuig: ["Kenteken","Model","Kleur","Status"], Woning: ["Locatie","Pand","Status"],
      Boete: ["Reden","Bedrag"], Strafblad: ["Artikel","Sanctie","Notitie"], "Proces-verbaal": ["Soort","Locatie","Bevindingen"] };
    $("#deskDialog [data-preview-fields]").innerHTML = `<h3>${esc(id)}</h3>` + fields[id].map(name => `<label>${name}<input autocomplete="off"></label>`).join("");
    return;
  }
  if (desk === "visit") return api.open(id);
  if (desk === "draft") return api.draft(id);
  if (desk === "copy") {
    await navigator.clipboard.writeText(id);
    return report("Gekopieerd naar het klembord.");
  }
  if (desk === "record") {
    const person = api.person();
    const row = [...person.records, ...(person.archived || [])].find(item => item.id === id);
    if (row) await printDocument("Strafblad", [person.name, person.bsn, row.date, row.verbalist, row.sanction, row.note, row.processVerbalId].filter(Boolean).join("\n"), api.organization());
    return;
  }
  if (!current) await refreshDesk();
  if (!current) return;
  if (desk === "search") {
    const row = current.searches[Number(id)];
    $("#personSearch").value = row.q;
    $("#personSearchField").value = row.field;
    return api.search();
  }
  if (["publish","signal","warrant"].includes(desk)) return edit(desk, id);
  if (window.confirm(desk === "restore" ? "Registratie herstellen?" : "Deze registratie intrekken?")) await save({ command: desk, id });
}

export function setupDesk(callbacks) {
  api = callbacks;
  const dashboard = $('[data-page="dashboard"]');
  dashboard.classList.add("desk");
  const main = $(".meos-welcome-panel");
  main.querySelector("label").textContent = "Mijn dienstnotitie";
  main.querySelectorAll(":scope > p, :scope > small, .meos-feed").forEach(el => { el.hidden = true; });
  $("#dashboardWarrantCount").remove();
  $("#generalNote").placeholder = "Privénotitie voor je dienst";
  const panel = (name, id, control = "") => `<article class="meos-panel"><div class="meos-card-title"><h2>${name}</h2>${control}</div><div id="${id}" class="desk-list"></div></article>`;
  const metric = (label,id,section) => `<button type="button" class="desk-metric" data-section-shortcut="${section}"><span>${label}</span><strong id="${id}">—</strong></button>`;
  const grid = $(".meos-dashboard-grid");
  grid.insertAdjacentHTML("beforebegin", `<div class="desk-heading"><div><small>${api.searchOnly ? "ORP · BURGERREGISTER" : "ORP · MEOS PILOT"}</small><div data-title></div></div>
    <div class="desk-actions">${action("preview","Presentatiemodus")}${action("reload","Vernieuwen")}</div></div>
    ${api.searchOnly ? "" : `<div class="desk-metrics">
      ${metric("Arrestatiebevelen","dashboardWarrantCount","arrestatiebevelen")}
      <a href="#deskAlerts" class="desk-metric"><span>Signaleringen</span><strong id="deskSignals">—</strong></a>
      ${metric("Mijn concepten","deskDraftCount","proces-verbaal")}
      <div class="desk-metric"><span>ORP-burgerregister</span><strong id="deskStatusText">—</strong></div>
    </div>`}`);
  $("[data-title]").append($("#dashboardTitle"));
  grid.prepend($(".meos-search-panel"));
  $(".desk-heading .desk-actions").insertAdjacentHTML("afterbegin", '<button type="button" class="meos-primary" data-section-shortcut="aangifte">Aangifte</button>');
  $(".meos-search-panel").insertAdjacentHTML("beforeend", '<div id="deskSearches" class="desk-actions"></div>');
  grid.insertAdjacentHTML("beforeend", panel("Recent geopend","deskOpened"));
  if (api.searchOnly) {
    $(".meos-search-panel").insertAdjacentHTML("beforeend", '<small class="desk-muted">Zoekopdrachten en recent geopende profielen horen bij jouw huidige sessie.</small>');
  } else {
    grid.insertAdjacentHTML("beforeend", panel("Mijn concepten","deskDrafts") +
      panel("Signaleringen","deskAlerts") + panel("Mededelingen","deskMessages",api.manager() ? action("publish","Publiceren") : ""));
    $('[data-page="auditlog"]').insertAdjacentHTML("beforeend", '<div id="deskLog"></div>');
  }
  document.body.insertAdjacentHTML("beforeend", '<dialog id="deskDialog"></dialog><div role="status" id="deskStatus" hidden></div>');
  $("#deskDialog").addEventListener("close", () => {
    if (!$("#deskDialog").open) {
      $("#deskDialog").classList.remove("presenting");
      $("#deskDialog").replaceChildren();
    }
  });
  document.addEventListener("meos-search", refreshDesk);
  document.addEventListener("click", event => {
    const button = event.target.closest("[data-desk]");
    if (!button) return;
    if (button.dataset.desk === "reload") return refreshDesk();
    handle(button).catch(error => report(error.message || "Actie mislukt."));
  });
  refreshDesk();
}

export async function printDocument(title, text, service) {
  const logo = service === "lspd" ? "lspd-logo" : service === "defensie" ? "defensielogo-transparent" : "politie-logo";
  if ($("#meosPrint")) return;
  const sheet = document.createElement("article");
  sheet.id = "meosPrint";
  sheet.innerHTML = `<header><img src="/assets/${logo}.png" alt=""><div><small>${service === "lspd" ? "LSPD" : "ORP MEOS"} · FiveM Roleplay</small><h1>${esc(title)}</h1></div></header><pre>${esc(text)}</pre>`;
  document.body.append(sheet);
  await sheet.querySelector("img").decode().catch(() => sheet.querySelector("img").remove());
  try { window.print(); } finally { sheet.remove(); }
}
