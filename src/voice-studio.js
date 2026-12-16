// AI Voice Studio module for auditing and selecting Gemini Live voice profiles.
export function createVoiceStudio(root, api, currentVoice, onVoiceSelected) {
  const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
  const btn = (text, onclick, className = "") => el("button", { type: "button", textContent: text, onclick, className });

  const VOICES = [
    { id: "Kore", name: "Soft & Gentle (Kore)", desc: "Warm, calming, and tender tone suited for quiet intimacy." },
    { id: "Puck", name: "Natural & Friendly (Puck)", desc: "Bright, approachable, and conversational voice." },
    { id: "Fenrir", name: "Elegant & Mature (Fenrir)", desc: "Deep, poised, and sophisticated delivery." },
    { id: "Aoede", name: "Sweet & Playful (Aoede)", desc: "Lighter, melodic, and cheerful expression." },
    { id: "Charon", name: "Deep & Gentle (Charon)", desc: "Low-pitched, reassuring, and steady resonance." },
    { id: "Zephyr", name: "Warm & Expressive (Zephyr)", desc: "Dynamic, passionate, and emotive narration." }
  ];

  let selected = currentVoice || "Kore";
  let auditioning = null;
  let synthUtterance = null;
  const status = el("p", { role: "status", style: "margin: 8px 0; font-weight: 600;" });

  function stopAudio() {
    if (synthUtterance) {
      window.speechSynthesis?.cancel();
      synthUtterance = null;
    }
  }

  function render() {
    const list = el("div", { style: "display: grid; gap: 12px; margin: 16px 0;" });
    for (const v of VOICES) {
      const isSelected = selected === v.id;
      const isAuditioning = auditioning === v.id;
      const card = el("div", {
        style: `background: var(--white); padding: 14px 16px; border-radius: 12px; border: 2px solid ${isSelected ? "var(--gold)" : "var(--soft)"}; display: flex; flex-direction: column; gap: 8px;`
      },
        el("div", { style: "display: flex; justify-content: space-between; align-items: center;" },
          el("strong", { textContent: v.name, style: "font-size: 1.05rem; color: var(--plum);" }),
          isSelected ? el("span", { textContent: "Active Voice", style: "font-size: 0.75rem; background: var(--gold); color: var(--plum); padding: 2px 8px; border-radius: 10px; font-weight: 700;" }) : null
        ),
        el("p", { textContent: v.desc, style: "margin: 0; font-size: 0.9rem; color: #555;" }),
        el("div", { className: "row", style: "gap: 8px; margin-top: 4px;" },
          btn(isAuditioning ? "Stop Sample" : "Play Sample", () => {
            if (isAuditioning) {
              stopAudio();
              auditioning = null;
              render();
              status.textContent = "";
            } else {
              stopAudio();
              auditioning = v.id;
              render();
              status.textContent = `Auditioning ${v.name}…`;
              const synth = window.speechSynthesis;
              if (synth) {
                const sampleText = "Hello, Habibti. I'm happy you're here. Let's take a little moment together.";
                const u = new SpeechSynthesisUtterance(sampleText);
                u.rate = 0.92;
                u.onend = () => { if (auditioning === v.id) { auditioning = null; status.textContent = ""; render(); } };
                u.onerror = () => { if (auditioning === v.id) { auditioning = null; status.textContent = ""; render(); } };
                synthUtterance = u;
                synth.speak(u);
              } else {
                status.textContent = "Speech synthesis not supported on this browser.";
                auditioning = null;
                render();
              }
            }
          }),
          btn(isSelected ? "Selected" : "Confirm Selection", () => {
            selected = v.id;
            stopAudio();
            auditioning = null;
            onVoiceSelected(selected);
            render();
            status.textContent = `Confirmed voice profile: ${v.name}. Save changes to apply across your experience.`;
          }, isSelected ? "" : "gold")
        )
      );
      list.append(card);
    }

    root.replaceChildren(
      el("h1", { textContent: "AI Voice Studio" }),
      el("p", { textContent: "Audition and select the AI voice profile for Gemini Live and your conversation experience. Your existing published experiences are never changed automatically." }),
      status,
      list
    );
  }

  render();

  return {
    destroy() { stopAudio(); root.textContent = ""; }
  };
}
