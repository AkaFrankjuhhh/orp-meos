import { $, escapeHtml as esc } from "../core.js";
import { apiJson } from "../api.js";

const saves = new WeakMap();
const roles = ["Verdachte", "Getuige", "Slachtoffer", "Aangever", "Medeverbalisant"];

function party(row = {}, locked = false) {
  const disabled = locked ? "disabled" : "";
  return `<div class="desk-party">
    <select aria-label="Rol" ${disabled}>${roles.map(role => `<option ${role === row.role ? "selected" : ""}>${role}</option>`).join("")}</select>
    <input aria-label="Volledige naam" placeholder="Volledige naam" value="${esc(row.name || "")}" maxlength="160" ${disabled}>
    ${locked ? "" : '<button type="button" class="meos-secondary" data-party-remove>Verwijderen</button>'}
  </div>`;
}

export function partyFields(draft, locked) {
  return `<div class="wide desk-parties">
    ${draft.participants.map(row => party(row, locked)).join("")}
    ${locked ? "" : '<button type="button" class="meos-secondary" data-party-add>Betrokkene of verbalisant toevoegen</button>'}
    <small data-auto-state role="status">${locked ? "" : "Concepten worden automatisch opgeslagen."}</small>
  </div>`;
}

export function parties(form) {
  return Array.from(form.querySelectorAll(".desk-party"), row => ({
    role: $("select", row).value, name: $("input", row).value.trim()
  })).filter(row => row.name);
}

export function signature(row) {
  if (!row?.signature) return "";
  return row.signatureValid
    ? "Digitaal vastgelegd door " + row.createdBy.name + " · " + new Date(row.finalizedAt).toLocaleString("nl-NL") + "\nSHA-256 · " + row.signature
    : "Let op, controle van de documentcode is mislukt.";
}

export function awaitAutosave(form) {
  const state = saves.get(form);
  clearTimeout(state?.timer);
  return state?.pending;
}

export function enableDrafts(build, changed, preview) {
  function schedule(form) {
    const status = $("[data-auto-state]", form);
    if (!status || !form.querySelector("[data-save-process-verbal]")) return;
    const state = saves.get(form) || { version: 0 };
    saves.set(form, state);
    clearTimeout(state.timer);
    const version = ++state.version;
    status.textContent = "Wijzigingen nog niet opgeslagen…";
    // Capture before the form can be replaced during navigation.
    const body = build(form, "concept");
    state.timer = setTimeout(() => {
      state.pending = Promise.resolve(state.pending).then(async () => {
        if (version !== state.version) return;
        const id = form.dataset.processVerbalId;
        const { processVerbal } = await apiJson(id ? "/api/meos/process-verbals/" + encodeURIComponent(id) : "/api/meos/process-verbals", {
          method: id ? "PUT" : "POST", body
        });
        form.dataset.processVerbalId = processVerbal.id;
        changed(processVerbal, form);
        if (version === state.version) status.textContent = "Concept opgeslagen om " + new Date().toLocaleTimeString("nl-NL");
      }).catch(error => { status.textContent = "Niet opgeslagen. " + error.message; });
    }, 1400);
  }
  document.addEventListener("input", event => {
    const form = event.target.closest("[data-process-verbal-form]");
    if (form) schedule(form);
  });
  document.addEventListener("click", event => {
    const form = event.target.closest("[data-process-verbal-form]");
    if (!form) return;
    const add = event.target.closest("[data-party-add]");
    if (add) {
      if (form.querySelectorAll(".desk-party").length >= 20) return;
      add.insertAdjacentHTML("beforebegin", party());
      add.previousElementSibling.querySelector("input").focus();
      return;
    }
    if (event.target.closest("[data-party-remove]")) event.target.closest(".desk-party").remove();
    else if (!event.target.closest("[data-pv-person-select]")) return;
    preview(form);
    schedule(form);
  });
}
