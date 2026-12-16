// Runs before the stylesheet, without waiting for the application module or its requests.
(() => {
  try {
    const stored = localStorage.getItem("orp-meos-theme")?.trim();
    if (stored === "dark" || stored === "light") document.documentElement.dataset.meosTheme = stored;
  } catch {
    // The HTML default also works with browser storage disabled.
  }

  function showError() {
    const message = document.getElementById("meosBootMessage");
    if (message) message.textContent = "MEOS kon niet worden geladen. Probeer het opnieuw.";
  }
  const timer = setTimeout(showError, 15000);
  document.addEventListener("meos:failed", () => {
    clearTimeout(timer);
    showError();
  }, { once: true });
  document.addEventListener("meos:ready", () => {
    clearTimeout(timer);
    document.querySelector(".meos-app").hidden = false;
    document.getElementById("meosBoot").remove();
  }, { once: true });
})();
