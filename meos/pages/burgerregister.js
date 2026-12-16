import { apiJson } from "../api.js";
import { $, escapeHtml } from "../core.js";

const searches = new WeakMap();
const choices = new WeakMap();
const hint = "Typ minimaal 3 letters of een volledig BSN of vingerafdruknummer.";
const numberHint = "Vul de 8 cijfers in, eventueel met ORP-BSN- of ORP-V-.";

export function configureCitizenSearch(source) {
  $("#peopleTitle + p").textContent = "Zoek op naam, BSN of vingerafdruk. Per zoekopdracht verschijnen maximaal 10 personen.";
  $("#personSearchField option[value=birthDate]")?.remove();
  for (const input of [$("#personSearch"), $("#dashboardQuickSearch")]) {
    input.placeholder = "Naam, BSN of vingerafdruk";
    input.autocomplete = "off";
    input.maxLength = 160;
  }
  $("#dashboardWelcomeLine + p").textContent = "Testomgeving. Notities, boetes en processen-verbaal blijven binnen deze pilot.";
  $("#dashboardSyncLine").textContent = source.configured
    ? "ORP-burgerregister · Personen worden op aanvraag opgehaald."
    : "Het ORP-burgerregister is nog niet ingesteld.";

  $("#vehicleSearch").closest(".meos-search-row").remove();
  $("#vehicleTitle + p").textContent = "Het burgerregister levert geen kentekens of eigenaren.";
  $("#vehicleCount").textContent = "Geen bron";
  $("#vehicleResults").innerHTML = '<div class="meos-empty">De ORP-burgerkoppeling levert geen voertuigen. Bezit is onbekend.</div>';
  if (source.searchOnly) {
    $("#warrantCount").textContent = "Geen bron";
    $("#warrantOverview").innerHTML = '<div class="meos-empty">Arrestatiebevelen zijn niet beschikbaar via het burgerregister.</div>';
    return;
  }
  $("#warrantCount").textContent = "Laden…";
  $("#warrantOverview").innerHTML = '<div class="meos-empty">Arrestatiebevelen uit MEOS laden…</div>';
}

function guidance(q, field) {
  if (!q) return hint;
  if (field === "bsn" || field === "fingerprint" || /^orp(?:-|$)/i.test(q) || /\d/.test(q)) {
    const prefix = field === "bsn" ? "ORP-BSN" : field === "fingerprint" ? "ORP-V" : "ORP-(?:BSN|V)";
    return field !== "name" && new RegExp("^(?:" + prefix + "-)?[0-9]{8}$", "i").test(q) ? "" : numberHint;
  }
  return q.length >= 3 && /^[\p{L}\p{M} .'\u2019-]+$/u.test(q) ? "" : hint;
}

function resultButton(person, pv) {
  const button = document.createElement("button");
  button.type = "button";
  button.disabled = !person.id;
  const details = [person.bsn || "Geen BSN · koppelen niet mogelijk", person.fingerprint, person.birthDate].filter(Boolean);
  if (person.suggestion) details.unshift("Mogelijke overeenkomst");
  details.unshift(...(person.alerts || []));
  if (pv) {
    button.dataset.pvPersonSelect = person.id;
    choices.set(button, person);
    button.innerHTML = "<strong>" + escapeHtml(person.name) + "</strong><span>" + escapeHtml(details.join(" · ")) + "</span>";
  } else {
    button.className = "meos-result-card meos-person-row";
    if (person.alerts?.length) button.classList.add("wanted");
    if (person.id) button.dataset.openProfile = person.id;
    const chips = details.map((value,i) => '<span class="meos-chip" ' +
      (i < (person.alerts?.length || 0) ? "data-alert" : "") + ">" + escapeHtml(value) + "</span>").join("");
    button.innerHTML = "<span><strong>" + escapeHtml(person.name) + '</strong><span class="meos-result-meta">' + chips + "</span></span>";
  }
  return button;
}

export function chosenCitizen(button) {
  return choices.get(button);
}

// A form, the dashboard and the people page can each have an independent query.
export function searchCitizens({ input, target, field = "all", count, pv = false, configured }) {
  const previous = searches.get(target);
  clearTimeout(previous?.timer);
  previous?.controller.abort();
  const job = { controller: new AbortController() };
  searches.set(target, job);
  const q = input.value.trim().normalize("NFC");
  const message = text => {
    target.innerHTML = '<div class="meos-empty">' + escapeHtml(text) + "</div>";
    target.hidden = pv && !text;
  };
  if (count) count.textContent = "ORP";
  if (pv && (!q || input.name === "subjectBirthDate")) return message("");
  if (!configured) return message("De API-sleutel voor het burgerregister ontbreekt op de server.");
  const help = guidance(q, field);
  if (help) return message(pv ? "" : help);
  message("Burgerregister doorzoeken…");
  const current = () => target.isConnected && searches.get(target) === job;
  job.timer = setTimeout(async () => {
    if (!current()) return;
    try {
      const params = new URLSearchParams({ q, field, limit: "10" });
      const { people } = await apiJson("/api/meos/people?" + params, { signal: job.controller.signal, cache: "no-store" });
      if (!current()) return;
      if (count) count.textContent = people.length + (people.length === 1 ? " resultaat" : " resultaten");
      if (!people.length) message("Geen personen gevonden.");
      else target.replaceChildren(...people.map(person => resultButton(person, pv)));
      if (!pv) target.dispatchEvent(new Event("meos-search", { bubbles: true }));
    } catch (error) {
      if (current()) message(error.message || "Het burgerregister is tijdelijk niet bereikbaar.");
    }
  }, 280);
}
