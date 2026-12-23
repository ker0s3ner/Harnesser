// The microphone button: records, then has the local Whisper model write it down.
import { listen } from "@tauri-apps/api/event";
import { invoke } from "./api";
import { confirmBox } from "./menu";
import { state } from "./state";

type Recording = { stop(): Promise<string> };

/** Samples at 16 kHz, which is what the model hears. */
async function record(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const context = new AudioContext({ sampleRate: 16000 });
  await context.resume();
  const source = context.createMediaStreamSource(stream), node = context.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let length = 0;
  node.onaudioprocess = (e) => {
    if (length > 16000 * 600) return; // ten minutes is plenty
    const c = new Float32Array(e.inputBuffer.getChannelData(0));
    chunks.push(c);
    length += c.length;
  };
  source.connect(node);
  node.connect(context.destination);
  return {
    async stop() {
      node.disconnect(); source.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      await context.close();
      const bytes = new Uint8Array(length * 4);
      let at = 0;
      for (const c of chunks) { bytes.set(new Uint8Array(c.buffer), at); at += c.byteLength; }
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(binary);
    },
  };
}

/** "Um, so, uh, we ship" -> "So, we ship". */
export const tidy = (text: string) => text.replace(/(^|[\s,])(?:um+|uh+|erm+|hmm+)(?=[\s,.?!]|$)[,.]?/gi, "$1").replace(/\s{2,}/g, " ").replace(/^[\s,]+/, "")
  .replace(/^./, (c) => c.toUpperCase());

export async function download(progress: (done: number) => void): Promise<void> {
  const off = await listen<number>("voice-download", (e) => progress(e.payload));
  try { await invoke("voice_download"); } finally { off(); }
}

let current: { rec: Recording; button: HTMLElement } | null = null, busy = false;

/** First press starts listening, the next one writes what was said. `say` shows what is going on. */
export async function dictate(button: HTMLElement, insert: (text: string) => void, say: (note: string) => void) {
  if (busy) return;
  busy = true;
  try {
    if (current) {
      const { rec, button: b } = current;
      current = null;
      b.classList.remove("recording");
      b.classList.add("thinking-mic");
      say("Writing it down…");
      try {
        const text = await invoke<string>("voice_transcribe", { audio: await rec.stop(), language: state.settings.voiceLang, words: state.settings.voiceWords });
        const clean = state.settings.voiceTidy ? tidy(text) : text;
        if (clean) insert(clean);
        say(clean ? "" : "Didn't catch anything.");
      } finally { b.classList.remove("thinking-mic"); }
      return;
    }
    if (!(await invoke<boolean>("voice_ready"))) {
      if (!(await confirmBox("Download the speech model?", "Dictation runs on this computer with Whisper large-v3-turbo. It is a 574 MB download from Hugging Face, needed once. Your voice is never sent anywhere.", "Download"))) return;
      say("Downloading the speech model…");
      await download((done) => say(`Downloading the speech model… ${Math.round(done * 100)}%`));
      say("Ready. Press the microphone and speak.");
      return;
    }
    current = { rec: await record(), button };
    button.classList.add("recording");
    say("Listening… press the microphone again when you're done.");
  } catch (e) {
    current = null;
    button.classList.remove("recording", "thinking-mic");
    say(/NotAllowed|Permission/i.test(String(e)) ? "Harnesser isn't allowed to use the microphone. Allow it in your system's privacy settings." : String(e));
  } finally { busy = false; }
}
