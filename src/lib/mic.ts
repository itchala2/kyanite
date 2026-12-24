import { api } from "./api";
import { pref } from "./prefs";

/** What the speech model listens at. The browser turns the microphone's own rate into it. */
const RATE = 16_000;
const EVERY_MS = 200;
/** How much sound one measure of loudness is about. */
const MEASURE = (RATE * 50) / 1000;
/** A microphone left on by mistake is turned off after this long without a new word. */
const FORGOTTEN_MS = 120_000;
const SILENT_MS = 5000;

const WHY: Record<string, string> = {
  NotAllowedError: "The microphone is blocked. Windows has it under Settings > Privacy & security > Microphone, for desktop apps.",
  NotFoundError: "No microphone was found.",
  NotReadableError: "The microphone could not be opened. Another app may be holding on to it.",
};

export interface Recording {
  /** Stops listening, and gives all that was said once the last of it is written out. */
  stop: () => Promise<string>;
  /** Stops listening and forgets it. */
  drop: () => void;
}

export async function record(on: { text: (all: string) => void; /** How loud it was, 0 to 1, about 20 times a second. */ level: (loud: number) => void; silent: () => void; ended: (why?: string) => void }): Promise<Recording> {
  const wanted = pref("mic");
  const open = (deviceId?: ConstrainDOMString) => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, autoGainControl: true, echoCancellation: false, ...(deviceId ? { deviceId } : {}) } });
  let sound: MediaStream;
  try {
    // One chosen before and since unplugged is no reason not to listen.
    sound = await open(wanted ? { exact: wanted } : undefined).catch((why) => (wanted && ["OverconstrainedError", "NotFoundError"].includes(why.name) ? open() : Promise.reject(why)));
  } catch (why) {
    throw new Error(WHY[(why as Error).name] ?? `The microphone could not be used: ${(why as Error).message}`);
  }

  const context = new AudioContext({ sampleRate: RATE });
  let kept: Float32Array[] = [];
  let loudest = 0;
  let measured = 0;
  let heardAny = false;
  let over = false;
  let timer = 0;
  const off = () => {
    over = true;
    clearTimeout(timer);
    sound.getTracks().forEach((track) => track.stop());
    void context.close().catch(() => {});
  };
  const take = () => {
    const all = new Float32Array(kept.reduce((sum, bit) => sum + bit.length, 0));
    let at = 0;
    for (const bit of kept) {
      all.set(bit, at);
      at += bit.length;
    }
    kept = [];
    return all;
  };

  try {
    await context.audioWorklet.addModule("/mic.js");
    const node = new AudioWorkletNode(context, "mic", { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (over) return;
      kept.push(data);
      for (const sample of data) loudest = Math.max(loudest, Math.abs(sample));
      measured += data.length;
      if (measured < MEASURE) return;
      measured = 0;
      heardAny ||= loudest > 0.004;
      on.level(loudest);
      loudest = 0;
    };
    context.createMediaStreamSource(sound).connect(node);
    if (context.state === "suspended") await context.resume();
    // What is said while the model is still loading waits its turn and is not lost.
    const { recording } = await api.beginSpeech();

    const began = performance.now();
    let words = "";
    let changed = began;
    // One at a time, so that the bits arrive in order.
    let passing: Promise<unknown> = Promise.resolve();
    const pass = async () => {
      const all = await api.hear(recording, take(), false);
      if (over) return;
      const now = performance.now();
      if (all !== words) {
        changed = now;
        words = all;
        on.text(all);
      }
      if (!heardAny && now - began > SILENT_MS) on.silent();
      if (now - changed > FORGOTTEN_MS) on.ended();
    };
    const next = () => {
      timer = window.setTimeout(() => {
        passing = pass().then(
          () => over || next(),
          (why: Error) => {
            if (over) return;
            off();
            on.ended(why.message);
          },
        );
      }, EVERY_MS);
    };
    next();
    sound.getTracks()[0].addEventListener("ended", () => over || on.ended("The microphone was unplugged or turned off."));
    return {
      stop: async () => {
        off();
        await passing;
        return api.hear(recording, take(), true);
      },
      drop: () => {
        off();
        void passing.then(() => api.hear(recording, new Float32Array(), true)).catch(() => {});
      },
    };
  } catch (why) {
    off();
    throw why;
  }
}
