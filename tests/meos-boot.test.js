const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const asset = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

function boot(stored) {
  const app = { hidden: true };
  const message = { textContent: "" };
  const events = {};
  const dataset = { meosTheme: "dark" };
  let timer;
  const document = {
    documentElement: { dataset },
    addEventListener(name, callback) { events[name] = callback; },
    getElementById(id) { return id === "meosBoot" ? { remove() { app.removed = true; } } : message; },
    querySelector(selector) { assert.equal(selector, ".meos-app"); return app; }
  };
  vm.runInNewContext(asset("meos/boot.js"), {
    document, localStorage: { getItem(key) {
      if (stored instanceof Error) throw stored;
      return key === "orp-meos-theme" ? stored : null;
    } },
    setTimeout(callback) { timer = callback; }, clearTimeout() { timer = null; }
  });
  return { app, message, dataset, events, timeout() { timer?.(); } };
}

test("MEOS sets theme before CSS and hides the legacy dashboard through initialization", () => {
  const html = asset("meos.html");
  assert.match(html, /<script src="\/meos\/boot\.js[^]*<link rel="stylesheet"/);
  assert.match(html, /<div class="meos-app" hidden>/);
  assert.match(html, /href="" id="meosRetry"/);
  assert.match(asset("meos.css"), /\.meos-app\[hidden\] \{ display: none/);
  assert.doesNotMatch(asset("lspd.html"), /meos\/boot\.js/);
  const init = asset("meos/app.js").split("async function init()")[1];
  assert.match(init, /await loadMeosSession\(\)[^]*await loadMeosData\(\)[^]*applyRouteFromLocation\(\);\s*document.dispatchEvent\(new Event\("meos:ready"\)/);
  assert.match(init, /else document.dispatchEvent\(new Event\("meos:failed"\)/);
  const { app, dataset, events } = boot("light");
  assert.equal(dataset.meosTheme, "light");
  assert.equal(app.hidden, true);
  events["meos:ready"]();
  assert.equal(app.hidden, false);
  assert.equal(app.removed, true);
});

test("MEOS errors and slow requests keep the dashboard hidden and allow retry", () => {
  for (const value of [null, "invalid", new Error("blocked storage")]) {
    const state = boot(value);
    assert.equal(state.dataset.meosTheme, "dark");
    state.events["meos:failed"]();
    assert.match(state.message.textContent, /opnieuw/);
    assert.equal(state.app.hidden, true);
  }
  const slow = boot("dark");
  slow.timeout();
  assert.match(slow.message.textContent, /opnieuw/);
  assert.equal(slow.app.hidden, true);
  slow.events["meos:ready"]();
  assert.equal(slow.app.hidden, false);
});
