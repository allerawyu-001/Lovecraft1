// Memory-scoped Response Collection Pop-up (written response + optional voice recording).
// Appears ONLY after the AI has finished speaking. Never auto-submits or saves incomplete drafts.
import { submitMemoryResponse, declineMemoryResponse } from "./access.js";

const MEMORY_TITLES = {
  memory_1: "Memory 1 — Entering 2026 Together",
  memory_2: "Memory 2 — The Visit and the Conversation",
  memory_3: "Memory 3 — The Night of the Stolen Phone",
  open_memories: "Open Memories — Anything Else You Remember"
};

const DEFAULT_PROMPTS = {
  memory_1: "Is there anything else you remember about entering 2026 together — a word, a topic you talked about, or a small detail?",
  memory_2: "Is there anything else you remember about that visit or your conversation?",
  memory_3: "Is there anything else you remember or would like to share about that night? Only share whatever feels comfortable.",
  open_memories: "Are there any other special moments or words you'd like to share and save for him?"
};

export function createRecipientRecorder({ getStream, onSubmitted = () => {}, onDeclined = () => {} }) {
  let dialog = null;
  let mediaRecorder = null;
  let ownedMicStream = null;
  let audioChunks = [];
  let recordedBlob = null;
  let recordedUrl = null;
  let timerInterval = null;
  let seconds = 0;
  let isPaused = false;
  let activeMemoryId = "open_memories";
  let activePrompt = "";
  let draftText = "";

  const escapeHtml = (str) =>
    String(str || "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

  function createDialog() {
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.className = "lc-confirm memory-response-dialog";
    dialog.setAttribute("aria-label", "Share Your Memory");
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      handleDiscardAndClose();
    });
    document.body.append(dialog);
    return dialog;
  }

  function renderContent(html, setup) {
    const d = createDialog();
    d.innerHTML = html;
    setup(d);
    if (!d.open) d.showModal();
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function cleanupRecorder() {
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      try { mediaRecorder.stop(); } catch {}
    }
    mediaRecorder = null;
    if (ownedMicStream) {
      ownedMicStream.getTracks().forEach((t) => t.stop());
      ownedMicStream = null;
    }
  }

  function revokeRecordingUrl() {
    if (recordedUrl) {
      try { URL.revokeObjectURL(recordedUrl); } catch {}
      recordedUrl = null;
    }
  }

  function resetDraft() {
    draftText = "";
    recordedBlob = null;
    seconds = 0;
    isPaused = false;
    audioChunks = [];
    revokeRecordingUrl();
  }

  function closeModal() {
    stopTimer();
    cleanupRecorder();
    if (dialog && dialog.open) dialog.close();
  }

  function handleDiscardAndClose() {
    const memId = activeMemoryId;
    resetDraft();
    closeModal();
    declineMemoryResponse(memId).catch(() => {});
    onDeclined(memId);
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || "");
        const idx = res.indexOf(",");
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  // Step 1: Write and/or optionally attach a voice recording
  function showComposer(errorNote = "") {
    const title = MEMORY_TITLES[activeMemoryId] || MEMORY_TITLES.open_memories;
    const prompt = activePrompt || DEFAULT_PROMPTS[activeMemoryId] || DEFAULT_PROMPTS.open_memories;
    const hasAudio = Boolean(recordedBlob && recordedUrl);

    renderContent(`
      <div class="mr-sheet">
        <p class="mr-kicker">${escapeHtml(title)}</p>
        <h2 class="mr-title">Share what you remember</h2>
        <p class="mr-prompt">${escapeHtml(prompt)}</p>
        ${errorNote ? `<p role="alert" class="mr-error">${escapeHtml(errorNote)}</p>` : ""}

        <label class="mr-label" for="mrTextarea">Write your memory (optional if you record voice)</label>
        <textarea id="mrTextarea" class="mr-textarea" rows="4" maxlength="3000" placeholder="Write anything you remember — even a word or a small feeling…">${escapeHtml(draftText)}</textarea>
        <div class="mr-char-row"><span id="mrCharCount">${draftText.length}</span> / 3000</div>

        <div class="mr-audio-box">
          ${hasAudio
            ? `<div class="mr-audio-attached">
                 <span class="mr-audio-tag">Voice note attached (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")})</span>
                 <audio controls src="${recordedUrl}" class="mr-audio-player"></audio>
                 <div class="mr-row-sm">
                   <button type="button" id="mrReRecordBtn" class="quiet mr-btn-sm">Re-record</button>
                   <button type="button" id="mrRemoveAudioBtn" class="quiet mr-btn-sm">Remove voice</button>
                 </div>
               </div>`
            : `<button type="button" id="mrStartRecBtn" class="quiet mr-btn-rec">🎙 Record an optional voice note</button>
               <small class="mr-consent-note">Recording starts only if you tap the button above. Nothing is saved until you click Submit.</small>`}
        </div>

        <div class="mr-actions">
          <button type="button" id="mrSkipBtn" class="quiet mr-btn">Nothing to add</button>
          <button type="button" id="mrReviewBtn" class="gold mr-btn">Review &amp; Submit</button>
        </div>
      </div>
    `, (d) => {
      const textarea = d.querySelector("#mrTextarea");
      const counter = d.querySelector("#mrCharCount");
      textarea.oninput = () => {
        draftText = textarea.value;
        counter.textContent = String(draftText.length);
      };

      const startRecBtn = d.querySelector("#mrStartRecBtn");
      if (startRecBtn) {
        startRecBtn.onclick = () => {
          draftText = textarea.value;
          startRecordingStage();
        };
      }
      const reRecBtn = d.querySelector("#mrReRecordBtn");
      if (reRecBtn) {
        reRecBtn.onclick = () => {
          draftText = textarea.value;
          startRecordingStage();
        };
      }
      const removeAudioBtn = d.querySelector("#mrRemoveAudioBtn");
      if (removeAudioBtn) {
        removeAudioBtn.onclick = () => {
          draftText = textarea.value;
          recordedBlob = null;
          seconds = 0;
          revokeRecordingUrl();
          showComposer();
        };
      }

      d.querySelector("#mrSkipBtn").onclick = () => handleDiscardAndClose();
      d.querySelector("#mrReviewBtn").onclick = () => {
        draftText = textarea.value;
        if (!draftText.trim() && !recordedBlob) {
          showComposer("Write a few words or record a voice note first — or tap “Nothing to add” to continue.");
          return;
        }
        showReviewStage();
      };
    });
  }

  // Step 2: Optional Voice Recording
  async function startRecordingStage() {
    audioChunks = [];
    seconds = 0;
    isPaused = false;
    cleanupRecorder();

    let stream = null;
    try {
      const liveStream = typeof getStream === "function" ? getStream() : null;
      if (liveStream && liveStream.active && liveStream.getAudioTracks().some((t) => t.readyState === "live")) {
        stream = liveStream;
      } else {
        ownedMicStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream = ownedMicStream;
      }
    } catch {
      showComposer("Microphone permission is needed to record voice. You can allow it or just write your response instead.");
      return;
    }

    if (typeof MediaRecorder === "undefined") {
      showComposer("Voice recording isn’t supported in this browser. You can still write your response.");
      return;
    }

    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) =>
      MediaRecorder.isTypeSupported?.(t)
    ) || "";
    try {
      mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    } catch {
      mediaRecorder = new MediaRecorder(stream);
    }

    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) audioChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      stopTimer();
      const recordedType = mediaRecorder?.mimeType || mimeType || "audio/webm";
      if (ownedMicStream) {
        ownedMicStream.getTracks().forEach((t) => t.stop());
        ownedMicStream = null;
      }
      if (audioChunks.length && seconds >= 1) {
        recordedBlob = new Blob(audioChunks, { type: recordedType });
        revokeRecordingUrl();
        recordedUrl = URL.createObjectURL(recordedBlob);
      } else if (audioChunks.length) {
        recordedBlob = new Blob(audioChunks, { type: recordedType });
        seconds = 1;
        revokeRecordingUrl();
        recordedUrl = URL.createObjectURL(recordedBlob);
      }
      showComposer();
    };

    mediaRecorder.start(250);

    renderContent(`
      <div class="mr-sheet mr-center">
        <div class="mr-rec-pill">
          <span class="mr-rec-dot"></span>
          Recording (<span id="mrRecTimer">0:00</span>)
        </div>
        <p class="mr-prompt">Speak freely. You can pause, resume, or finish whenever you’re ready. Nothing is sent until you review and click Submit.</p>
        <div class="mr-actions mr-actions-center">
          <button type="button" id="mrPauseBtn" class="quiet mr-btn">Pause</button>
          <button type="button" id="mrStopRecBtn" class="gold mr-btn">Finish Recording</button>
        </div>
      </div>
    `, (d) => {
      const timerEl = d.querySelector("#mrRecTimer");
      stopTimer();
      timerInterval = setInterval(() => {
        if (!isPaused) {
          seconds++;
          timerEl.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
          if (seconds >= 180) stopRecording();
        }
      }, 1000);

      const pauseBtn = d.querySelector("#mrPauseBtn");
      pauseBtn.onclick = () => {
        if (!mediaRecorder) return;
        if (isPaused) {
          isPaused = false;
          mediaRecorder.resume();
          pauseBtn.textContent = "Pause";
        } else {
          isPaused = true;
          mediaRecorder.pause();
          pauseBtn.textContent = "Resume";
        }
      };

      d.querySelector("#mrStopRecBtn").onclick = () => stopRecording();
    });
  }

  function stopRecording() {
    stopTimer();
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    } else {
      showComposer();
    }
  }

  // Step 3: Review before explicit submission (edit, discard, or submit)
  function showReviewStage() {
    const title = MEMORY_TITLES[activeMemoryId] || MEMORY_TITLES.open_memories;
    const trimmed = draftText.trim();
    const hasAudio = Boolean(recordedBlob && recordedUrl);

    renderContent(`
      <div class="mr-sheet">
        <p class="mr-kicker">${escapeHtml(title)}</p>
        <h2 class="mr-title">Review before submitting</h2>
        ${trimmed ? `<blockquote class="mr-review-text">${escapeHtml(trimmed)}</blockquote>` : ""}
        ${hasAudio ? `<div class="mr-audio-attached"><span class="mr-audio-tag">Voice note (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")})</span><audio controls src="${recordedUrl}" class="mr-audio-player"></audio></div>` : ""}
        <p class="mr-consent-note">This will be saved for the creator under <strong>${escapeHtml(title)}</strong>. Nothing is submitted until you press Submit.</p>
        <div class="mr-actions">
          <button type="button" id="mrDiscardBtn" class="quiet mr-btn">Discard</button>
          <button type="button" id="mrEditBtn" class="quiet mr-btn">Edit</button>
          <button type="button" id="mrSubmitBtn" class="gold mr-btn">Submit Response</button>
        </div>
      </div>
    `, (d) => {
      d.querySelector("#mrEditBtn").onclick = () => showComposer();
      d.querySelector("#mrDiscardBtn").onclick = () => handleDiscardAndClose();
      d.querySelector("#mrSubmitBtn").onclick = () => submitStage();
    });
  }

  // Step 4: Submit with retry recovery (preserves draft on network failure)
  async function submitStage() {
    const memId = activeMemoryId;
    const trimmed = draftText.trim();
    const hasAudio = Boolean(recordedBlob);

    renderContent(`
      <div class="mr-sheet mr-center">
        <div class="mr-spinner" aria-hidden="true"></div>
        <h3 class="mr-title">Saving your memory…</h3>
        <p class="mr-prompt">Please wait while your response is securely saved.</p>
      </div>
    `, () => {});

    try {
      let audioData = "";
      let mimeType = "";
      if (hasAudio) {
        audioData = await blobToBase64(recordedBlob);
        mimeType = recordedBlob.type || "audio/webm";
      }
      await submitMemoryResponse({
        memoryId: memId,
        text: trimmed,
        audioData,
        duration: hasAudio ? Math.max(1, seconds) : 0,
        mimeType
      });

      resetDraft();
      renderContent(`
        <div class="mr-sheet mr-center">
          <h2 class="mr-title">An karɓa da kyau! ❤️</h2>
          <p class="mr-prompt">Your memory has been saved for him. Thank you for sharing that moment.</p>
          <button type="button" id="mrDoneBtn" class="gold mr-btn">Continue</button>
        </div>
      `, (d) => {
        const done = () => {
          closeModal();
          onSubmitted(memId, { hasText: Boolean(trimmed), hasAudio });
        };
        d.querySelector("#mrDoneBtn").onclick = done;
        setTimeout(() => {
          if (dialog?.open) done();
        }, 3200);
      });
    } catch (err) {
      renderContent(`
        <div class="mr-sheet mr-center">
          <h3 class="mr-title mr-err-title">Could not save right now</h3>
          <p class="mr-prompt">${escapeHtml(err?.message || "Your draft is still safe here. Check your internet and try again.")}</p>
          <div class="mr-actions mr-actions-center">
            <button type="button" id="mrBackReviewBtn" class="quiet mr-btn">Back to Review</button>
            <button type="button" id="mrRetryBtn" class="gold mr-btn">Try Again</button>
          </div>
        </div>
      `, (d) => {
        d.querySelector("#mrBackReviewBtn").onclick = () => showReviewStage();
        d.querySelector("#mrRetryBtn").onclick = () => submitStage();
      });
    }
  }

  return {
    prompt(opts = {}) {
      activeMemoryId = MEMORY_TITLES[opts?.memoryId] ? opts.memoryId : "open_memories";
      activePrompt = typeof opts?.prompt === "string" ? opts.prompt.trim() : "";
      resetDraft();
      showComposer();
    },
    isOpen: () => Boolean(dialog && dialog.open),
    destroy() {
      resetDraft();
      closeModal();
      if (dialog) {
        dialog.remove();
        dialog = null;
      }
    }
  };
}
