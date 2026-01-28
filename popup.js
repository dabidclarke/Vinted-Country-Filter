async function load() {
  const { mode = "ALL" } = await browser.storage.local.get("mode");
  const el = document.querySelector(`input[name="mode"][value="${mode}"]`);
  if (el) el.checked = true;
}

document.getElementById("apply").addEventListener("click", async () => {
  const mode = document.querySelector("input[name='mode']:checked")?.value || "ALL";
  await browser.storage.local.set({ mode });
});

load();
