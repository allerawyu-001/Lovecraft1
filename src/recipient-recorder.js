// Recipient Personal Memory Recording modal, consent, MediaRecorder, review player and secure upload.
import { uploadRecipientRecording } from "./access.js";

export function createRecipientRecorder({ getStream, onSubmitted, onDeclined }) {
  let dialog = null;
  let mediaRecorder = null;
  let audioChunks = [];
  let recordedBlob = null;
  let recordedUrl = null;
  let timerInterval = null;
  let seconds = 0;
  let isPaused = false;

  function createDialog() {
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.className = "lc-confirm recipient-recorder-dialog";
    dialog.setAttribute("aria-label", "Personal Memory Recording");
    document.body.append(dialog);
    return dialog;
  }

  function renderContent(htmlContent, setupHandlers) {
    const d = createDialog();
    d.innerHTML = htmlContent;
    setupHandlers(d);
    if (!d.open) d.showModal();
  }

  function closeModal() {
    if (dialog && dialog.open) {
      dialog.close();
    }
    stopTimer();
    cleanupRecorder();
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
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64String = reader.result.split(",")[1];
        resolve(base64String);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  // 1. Consent Prompt Stage
  function showConsent(errorNote = "") {
    renderContent(`
      <div style="font-family: inherit; color: var(--plum);">
        <h2 style="margin-top: 0; font-family: 'Playfair Display', Georgia, serif; color: var(--onion); font-size: 1.35rem;">Tunanin Ki na Musamman... ❤️</h2>
        <p style="font-size: 0.95rem; line-height: 1.55; color: #333;">
          To, akwai wani abu kuma da yake so in tambaye ki. Ya gaya mini cewa kun yi wasu lokuta na musamman tare. Amma yanzu yana so in ji daga gare ki: akwai wasu lokuta da kuka yi tare da shi waɗanda har yanzu suke da muhimmanci a gare ki?
        </p>
        <p style="font-size: 0.92rem; line-height: 1.5; color: #444; font-style: italic;">
          "Ina so ki ba ni labarinsu a madadin sa, ko da ƙananan abubuwa ne. Ki faɗi abin da yake zuciyarki kawai. Idan kin yarda, zan yi recording na abin da za ki faɗa, sannan in aika masa da muryarki domin shi ma ya ji."
        </p>
        ${errorNote ? `<p role="alert" style="font-size:0.86rem;color:#9c1f19;background:#fff4f4;border-radius:8px;padding:8px 10px;margin:8px 0;">${errorNote}</p>` : ""}
        <p style="font-size: 0.88rem; font-weight: 600; color: var(--onion); margin: 12px 0 16px;">
          Kina so mu fara recording? (Your voice will be recorded on his behalf and shared with him.)
        </p>
        <div style="display: flex; gap: 10px; flex-wrap: wrap; justify-content: flex-end;">
          <button type="button" id="declineBtn" style="padding: 10px 18px; border-radius: 20px; border: 1px solid var(--soft); background: transparent; color: var(--plum); font-weight: 600; cursor: pointer;">A'a, na gode</button>
          <button type="button" id="agreeBtn" class="gold" style="padding: 10px 20px; border-radius: 20px; border: none; font-weight: 700; cursor: pointer;">Eh, ina so in yi recording</button>
        </div>
      </div>
    `, (d) => {
      d.querySelector("#declineBtn").onclick = () => {
        closeModal();
        onDeclined();
      };
      d.querySelector("#agreeBtn").onclick = () => {
        startRecordingStage();
      };
    });
  }

  // 2. Recording Stage
  async function startRecordingStage() {
    audioChunks = [];
    seconds = 0;
    isPaused = false;

    let stream;
    try {
      stream = typeof getStream === "function" ? getStream() : null;
      if (!stream || !stream.active) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    } catch {
      showConsent("Microphone access is needed to record your message. Allow microphone permission in your browser, then try again.");
      return;
    }

    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find(t => MediaRecorder.isTypeSupported(t)) || "";
    try {
      mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    } catch (e) {
      mediaRecorder = new MediaRecorder(stream);
    }

    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) audioChunks.push(e.data);
    };

    mediaRecorder.onstop = () => {
      stopTimer();
      recordedBlob = new Blob(audioChunks, { type: mediaRecorder.mimeType || "audio/webm" });
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
      recordedUrl = URL.createObjectURL(recordedBlob);
      showReviewStage();
    };

    mediaRecorder.start(250);

    renderContent(`
      <div style="text-align: center; color: var(--plum);">
        <div style="display: inline-flex; align-items: center; gap: 8px; background: rgba(179,0,0,0.1); color: #b30000; padding: 6px 14px; border-radius: 20px; font-weight: 700; font-size: 0.9rem; margin-bottom: 12px;">
          <span style="width: 10px; height: 10px; background: #b30000; border-radius: 50%; display: inline-block; animation: pulse 1s infinite;"></span>
          Recording Your Memory (<span id="recTimer">0:00</span>)
        </div>
        <p style="font-size: 0.92rem; color: #444; margin: 0 0 16px;">
          Speak freely about your special moments. You can pause, resume, or stop whenever you are ready.
        </p>
        <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
          <button type="button" id="pauseResumeBtn" style="padding: 10px 18px; border-radius: 20px; border: 1px solid var(--onion); background: transparent; color: var(--onion); font-weight: 600; cursor: pointer;">Pause</button>
          <button type="button" id="stopRecBtn" class="gold" style="padding: 10px 22px; border-radius: 20px; border: none; font-weight: 700; cursor: pointer;">Finish Recording</button>
        </div>
      </div>
      <style>
        @keyframes pulse { 0% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(1.2); } 100% { opacity: 1; transform: scale(1); } }
      </style>
    `, (d) => {
      const timerEl = d.querySelector("#recTimer");
      stopTimer();
      timerInterval = setInterval(() => {
        if (!isPaused) {
          seconds++;
          const mins = Math.floor(seconds / 60);
          const secs = seconds % 60;
          timerEl.textContent = `${mins}:${secs < 10 ? "0" : ""}${secs}`;
          if (seconds >= 180) {
            // Max 3 minutes
            stopRecordingStage();
          }
        }
      }, 1000);

      const pauseBtn = d.querySelector("#pauseResumeBtn");
      pauseBtn.onclick = () => {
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

      d.querySelector("#stopRecBtn").onclick = () => {
        stopRecordingStage();
      };
    });
  }

  function stopRecordingStage() {
    stopTimer();
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    }
  }

  // 3. Review & Playback Stage
  function showReviewStage() {
    renderContent(`
      <div style="text-align: center; color: var(--plum);">
        <h2 style="margin-top: 0; font-family: 'Playfair Display', Georgia, serif; color: var(--onion); font-size: 1.3rem;">Listen to Your Recording</h2>
        <p style="font-size: 0.9rem; color: #444; margin-bottom: 12px;">
          Duration: ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}. You can listen, re-record, or send it to him.
        </p>
        <audio controls src="${recordedUrl}" style="width: 100%; margin: 8px 0 16px; border-radius: 8px;"></audio>
        <div style="display: flex; gap: 8px; justify-content: center; flex-wrap: wrap;">
          <button type="button" id="rerecordBtn" style="padding: 9px 16px; border-radius: 20px; border: 1px solid var(--soft); background: transparent; color: var(--plum); font-weight: 600; cursor: pointer;">Re-record</button>
          <button type="button" id="submitRecBtn" class="gold" style="padding: 9px 20px; border-radius: 20px; border: none; font-weight: 700; cursor: pointer;">Send to Him ❤️</button>
        </div>
      </div>
    `, (d) => {
      d.querySelector("#rerecordBtn").onclick = () => {
        startRecordingStage();
      };
      d.querySelector("#submitRecBtn").onclick = async () => {
        await uploadStage(d);
      };
    });
  }

  // 4. Upload Stage with Failure Recovery
  async function uploadStage(d) {
    d.innerHTML = `
      <div style="text-align: center; color: var(--plum); padding: 12px;">
        <div style="display: inline-block; width: 28px; height: 28px; border: 3px solid var(--gold); border-top-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; margin-bottom: 10px;"></div>
        <h3 style="margin: 0 0 6px; font-family: 'Playfair Display', Georgia, serif;">Sending your memories…</h3>
        <p style="font-size: 0.88rem; color: #555;">Please wait while your voice message is securely delivered.</p>
      </div>
      <style>@keyframes spin { to { transform: rotate(360deg); } }</style>
    `;

    try {
      const base64Audio = await blobToBase64(recordedBlob);
      await uploadRecipientRecording(base64Audio, seconds, recordedBlob.type || "audio/webm");

      d.innerHTML = `
        <div style="text-align: center; color: var(--plum); padding: 12px;">
          <h2 style="margin-top: 0; font-family: 'Playfair Display', Georgia, serif; color: var(--onion);">An karɓa da kyau! ❤️</h2>
          <p style="font-size: 0.95rem; line-height: 1.5; color: #333; margin: 12px 0;">
            Na gode da kika raba waɗannan tunanin da ni. Na san akwai abubuwan da suke da muhimmanci a zuciyarki. Zan tabbatar an isar masa da saƙonki.
          </p>
          <button type="button" id="doneBtn" class="gold" style="padding: 10px 24px; border-radius: 20px; border: none; font-weight: 700; cursor: pointer; margin-top: 8px;">Ci gaba</button>
        </div>
      `;
      d.querySelector("#doneBtn").onclick = () => {
        closeModal();
        onSubmitted();
      };
      setTimeout(() => {
        closeModal();
        onSubmitted();
      }, 4000);
    } catch (err) {
      d.innerHTML = `
        <div style="text-align: center; color: var(--plum); padding: 12px;">
          <h3 style="margin-top: 0; color: #9c1f19; font-family: 'Playfair Display', Georgia, serif;">Could not send right now</h3>
          <p style="font-size: 0.9rem; color: #555; margin: 8px 0 16px;">
            Your recording is safely kept here, but we couldn't reach the server. Check your internet connection and try again.
          </p>
          <div style="display: flex; gap: 10px; justify-content: center;">
            <button type="button" id="retryUploadBtn" class="gold" style="padding: 9px 20px; border-radius: 20px; border: none; font-weight: 700; cursor: pointer;">Try Again</button>
            <button type="button" id="cancelUploadBtn" style="padding: 9px 16px; border-radius: 20px; border: 1px solid var(--soft); background: transparent; color: var(--plum); font-weight: 600; cursor: pointer;">Cancel</button>
          </div>
        </div>
      `;
      d.querySelector("#retryUploadBtn").onclick = () => uploadStage(d);
      d.querySelector("#cancelUploadBtn").onclick = () => showReviewStage();
    }
  }

  return {
    prompt() {
      showConsent();
    },
    destroy() {
      closeModal();
      if (dialog) {
        dialog.remove();
        dialog = null;
      }
    }
  };
}
