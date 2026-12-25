import type { Download, Found, Room, Version } from "./api";

/** The models picked by hand. `maker` is whose picture it gets: whoever made the model, not who packed it. */
export interface Pick {
  id: string;
  maker: string;
  name: string;
  about: string;
}

/** Smallest first. Changed by hand, with a new version of the app. */
export const PICKS: Pick[] = [
  { id: "unsloth/gemma-4-E2B-it-GGUF", maker: "google", name: "Gemma 4 E2B", about: "Tiny. For laptops, and PCs without a big graphics card." },
  { id: "unsloth/Qwen3.5-9B-GGUF", maker: "Qwen", name: "Qwen3.5 9B", about: "A solid all-rounder that also works well in folders." },
  { id: "unsloth/gemma-4-12B-it-qat-GGUF", maker: "google", name: "Gemma 4 12B", about: "Good at writing and everyday questions. Fits an 8 to 12 GB card." },
  { id: "ornith-ai/Ornith-1.5-9B-GGUF", maker: "ornith-ai", name: "Ornith 1.5 9B", about: "Made for coding and agents, and small enough for most cards." },
  { id: "prism-ml/Ternary-Bonsai-2.5-27B-GGUF", maker: "prism-ml", name: "Ternary Bonsai 2.5 27B", about: "A big model squeezed very small, so it fits where others its size don't." },
  { id: "unsloth/Inkling-2-Mini-GGUF", maker: "thinkingmachines", name: "Inkling 2 Mini", about: "Bigger, but only uses a part of itself at a time, so it stays quick." },
  { id: "unsloth/Muse-Glimmer-1.5-30B-GGUF", maker: "meta-models", name: "Muse Glimmer 1.5 30B", about: "Strong at coding and agents. For a 24 GB card." },
  { id: "unsloth/Qwen4-35B-A3B-GGUF", maker: "Qwen", name: "Qwen4 35B A3B", about: "The most downloaded one. Needs a lot of ordinary memory." },
];

/** How well a model would run: all on the graphics card, shared with ordinary memory, or not at all. */
export type Fit = "fast" | "fine" | "slow" | "no";

/** Models that use only some of their parts for each word (`A3B`) lose little when they do not fit on the card. */
const sparse = (m: Found) => m.sparse || /(^|[-_ ])(A\d+(\.\d+)?B|\d+x\d+B)([-_ .]|$)/i.test(m.name);

/** An estimate, for the memory this PC has. null when that is not known. */
export function fitOf(size: number, m: Found, room: Room | null): Fit | null {
  if (!room?.memory || !size) return null;
  // Room for the chat, and for what Windows and other programs keep.
  const need = size * 1.04 + 1.2e9;
  const card = Math.max(0, room.card - 0.7e9);
  if (need <= card) return "fast";
  if (need > card + room.memory * 0.8) return "no";
  if (!room.card || room.card < 3e9) return need < 4e9 ? "fine" : "slow";
  return sparse(m) ? "fine" : "slow";
}

export const FITS: Record<Fit, { name: string; about: string }> = {
  fast: { name: "Runs fast", about: "All of it fits on your graphics card, so it will be fast." },
  fine: { name: "Runs well", about: "Not all of it fits on your graphics card, so ordinary memory helps out. It should still run well." },
  slow: { name: "Runs slowly", about: "Not all of it fits on your graphics card, so ordinary memory has to help. It will work, but slowly." },
  no: { name: "Too big", about: "This needs more memory than your PC has." },
};

export const whole = (v: Version, eyes: boolean) => v.size + (eyes && v.eyes ? v.eyes.size : 0);

/** The version to begin with: the best one that is still fast, or else a good middle one that at least runs. */
export function best(all: Version[], m: Found, room: Room | null): Version | undefined {
  const some = (from: Version[], keep: (v: Version) => boolean) => (from.some(keep) ? from.filter(keep) : from);
  // One with a helper built in (`-mtp`) is bigger, and not every engine makes use of that.
  const versions = some(some(all, (v) => v.runs !== false), (v) => !/[-_.]mtp\b/i.test(v.name));
  const fits = (v: Version) => fitOf(whole(v, true), m, room);
  const near = (bits: number) => (a: Version, b: Version) => Math.abs((a.bits || 4) - bits) - Math.abs((b.bits || 4) - bits) || b.size - a.size;
  // More than 6 bits is a much bigger download for a difference hardly anybody can tell.
  const good = versions.filter((v) => (v.bits || 4) >= 4 && (v.bits || 4) <= 6);
  const fast = good.filter((v) => fits(v) === "fast").sort((a, b) => b.size - a.size)[0];
  if (fast) return fast;
  const running = (some: Version[]) => some.filter((v) => fits(v) !== "no");
  return running(good).sort(near(4))[0] ?? running(versions.filter((v) => (v.bits || 4) < 4)).sort((a, b) => b.size - a.size)[0] ?? running(versions).sort(near(6))[0] ?? [...good].sort(near(4))[0] ?? versions.at(-1);
}

/** About how big a model is at the usual 4 bits, for the list, where the files are not known yet. */
export function guess(m: Found): number | null {
  // The name says 70B and Hugging Face counted far less: it only looked at a part.
  const said = Number(/(?:^|[-_ ])(\d+(?:\.\d+)?)B(?:[-_ .]|$)/i.exec(m.name)?.[1] ?? 0) * 1e9;
  const usual = (m.weights && m.weights > said * 0.5 ? m.weights : said) * 0.6;
  // Some are squeezed much further than that, and have no other version.
  return (m.file && usual ? Math.min(m.file, usual) : usual) || null;
}

export const count = (n: number) => (n < 1000 ? String(n) : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}K` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`);

export function ago(when: string): string {
  const days = Math.floor((Date.now() - Date.parse(when)) / 86_400_000);
  if (!(days >= 0)) return "";
  if (days === 0) return "today";
  if (days < 45) return days === 1 ? "yesterday" : `${days} days ago`;
  return days < 700 ? `${Math.round(days / 30.4)} months ago` : `${Math.round(days / 365)} years ago`;
}

/** `4.1B` out of how many numbers a model is made of. */
export const weights = (n: number) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)}T` : n >= 1e10 ? `${Math.round(n / 1e9)}B` : n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : `${Math.round(n / 1e6)}M`);

/** A name as a person would write it. */
export const nice = (name: string) => name.replace(/[-_.]GGUF$/i, "").replace(/[-_]+/g, " ");

/** `maker/name` out of a link to a model, or typed like that. */
export const linked = (text: string) => /^(?:https?:\/\/)?(?:www\.)?(?:huggingface\.co|hf\.co)\/([\w.-]+\/[\w.-]+)/i.exec(text.trim())?.[1] ?? null;

export const active = (d: Download) => d.stage === "fetching" || d.stage === "checking" || d.stage === "waiting";

export function left(d: Download): string {
  if (!d.speed) return "";
  const minutes = (d.total - d.done) / d.speed / 60;
  return minutes < 1 ? "under a minute left" : minutes < 60 ? `${Math.round(minutes)} min left` : `${Math.floor(minutes / 60)} h ${Math.round(minutes % 60)} min left`;
}
