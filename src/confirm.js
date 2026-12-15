// Accessible modal confirmation using <dialog>, avoiding native window.confirm() blocks.
export function askConfirm(message, confirmLabel = "Confirm") {
  if (typeof HTMLDialogElement === "undefined") {
    try { return Promise.resolve(window.confirm(message)); } catch { return Promise.resolve(false); }
  }
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "lc-confirm";
    const p = document.createElement("p");
    p.textContent = message;
    const row = document.createElement("div");
    row.className = "row";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "gold";
    ok.textContent = confirmLabel;
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      resolve(result);
    };
    cancel.onclick = () => done(false);
    ok.onclick = () => done(true);
    dialog.oncancel = () => done(false);
    row.append(ok, cancel);
    dialog.append(p, row);
    document.body.append(dialog);
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.remove();
      try { resolve(window.confirm(message)); } catch { resolve(false); }
    }
  });
}
