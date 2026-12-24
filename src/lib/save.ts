import { api, type Attachment } from "./api";

// Getting things out of a chat: saved as a file, or copied.

const ENDINGS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg", "image/bmp": "bmp", "audio/wav": "wav", "audio/mpeg": "mp3" };
/** Of these only the words are in the chat, so without the original it is not one of them any more. */
const WORDS_ONLY = /\.(pdf|docx?|pptx?|xlsx?|od[tsp]|epub|zip)$/i;

/** What a picture or a sound in a chat is called as a file of its own. */
export function named(name: string, data: string): string {
  const kind = /^data:([^;,]+)/.exec(data)?.[1] ?? "";
  const ending = ENDINGS[kind] ?? (/^\w+\/([a-z0-9]{1,5})$/.exec(kind)?.[1] || "bin");
  return `${name.replace(/\.\w{1,5}$/, "") || "file"}.${ending}`;
}

/** Saves a file in a chat: the original if there is one, or what the chat has of it. False if you thought better of it. */
export async function saveFile(file: Attachment): Promise<boolean> {
  const { name, kind, data, original } = file;
  // A page out of a scanned document is a picture of its own.
  if (original && (kind !== "image" || original.name === name)) {
    const kept = await api.kept(original.id).then(() => true, () => false);
    if (kept) return (await api.save(original.name, { file: original.id })).saved;
  }
  if (kind !== "text") return (await api.save(named(name, data), { data })).saved;
  return (await api.save(WORDS_ONLY.test(name) || !/\.\w{1,8}$/.test(name) ? `${name}.txt` : name, { text: data })).saved;
}

/** Copies a picture, so it can be pasted anywhere. Windows only takes PNG for that. */
export async function copyPicture(src: string): Promise<void> {
  const png = async () => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext("2d")!.drawImage(image, 0, 0);
    return new Promise<Blob>((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("The picture could not be copied."))), "image/png"));
  };
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]);
}

const LANGUAGES: Record<string, string> = { python: "py", javascript: "js", typescript: "ts", csharp: "cs", "c#": "cs", "c++": "cpp", rust: "rs", ruby: "rb", kotlin: "kt", markdown: "md", shell: "sh", bash: "sh", zsh: "sh", powershell: "ps1", batch: "bat", yaml: "yml", latex: "tex", luau: "luau", golang: "go", perl: "pl", swift: "swift", svelte: "svelte" };
/** What a block of code is called as a file. */
export const codeName = (language: string) => {
  const said = language.toLowerCase();
  return `code.${LANGUAGES[said] ?? (/^[a-z0-9]{1,4}$/.test(said) && said !== "text" ? said : "txt")}`;
};
