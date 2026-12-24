import { strFromU8, unzipSync } from "fflate";
import type { Attachment } from "./api";

// Turns any file into something a model can take: words, a picture or sound. All of it is done here, in the window.

/** Words beyond this are left off. It is already far more than most models can remember. */
const MOST = 2_000_000;
const PAGES_AS_PICTURES = 6;

const words = (name: string, text: string): Attachment => ({
  name,
  kind: "text",
  data: text.length > MOST ? text.slice(0, MOST) : text,
  ...(text.length > MOST ? { note: "only the first part" } : {}),
});

const url = (blob: Blob) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as string);
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });

/** Draws something as a picture no larger than a model makes use of. */
function shrink(source: CanvasImageSource, width: number, height: number): string {
  const scale = Math.min(1, 1536 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d")!;
  // JPEG has no see-through: without this, clear parts of a picture turn black.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.9);
}

/** The words in some bytes, or null when they are not words at all. */
function decode(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  // Text has no zero bytes; nearly everything else has some early on.
  if (bytes.subarray(0, 65536).includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    const odd = bytes.subarray(0, 65536).filter((b) => b < 32 && b !== 9 && b !== 10 && b !== 13 && b !== 12 && b !== 27).length;
    return odd > 8 ? null : new TextDecoder("windows-1252").decode(bytes);
  }
}

async function pdf(name: string, bytes: Uint8Array): Promise<Attachment[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  const task = pdfjs.getDocument({ data: bytes });
  const book = await task.promise;
  try {
    const pages: string[] = [];
    for (let n = 1; n <= book.numPages; n++) {
      const content = await (await book.getPage(n)).getTextContent();
      pages.push(content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("").trim());
    }
    if (pages.join("").length > 20 * Math.min(pages.length, 3)) {
      return [{ ...words(name, pages.map((page, n) => `[Page ${n + 1}]\n${page}`).join("\n\n")), pages: pages.length }];
    }
    // Scanned: there are no words in it, only pictures of them.
    const shots: Attachment[] = [];
    for (let n = 1; n <= Math.min(book.numPages, PAGES_AS_PICTURES); n++) {
      const page = await book.getPage(n);
      const viewport = page.getViewport({ scale: 1.6 });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport }).promise;
      shots.push({ name: `${name}, page ${n}`, kind: "image", data: shrink(canvas, canvas.width, canvas.height), ...(book.numPages > PAGES_AS_PICTURES ? { note: `first ${PAGES_AS_PICTURES} pages only` } : {}) });
    }
    return shots;
  } finally {
    task.destroy();
  }
}

const some = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
function owner(of: Element, name: string): Element | null {
  let at = of.parentElement;
  while (at && at.localName !== name) at = at.parentElement;
  return at;
}
const number = (path: string) => Number(/(\d+)\.\w+$/.exec(path)?.[1] ?? 0);
const parse = (bytes: Uint8Array, type: DOMParserSupportedType = "application/xml") => new DOMParser().parseFromString(strFromU8(bytes), type);
const all = (from: Document | Element, name: string) => [...from.getElementsByTagNameNS("*", name)];

/** Word, PowerPoint, Excel, OpenDocument and e-books are all zip files with XML in them. Anything else zipped is read file by file. */
function zipped(name: string, bytes: Uint8Array): Attachment[] {
  let left = 80_000_000;
  const files = unzipSync(bytes, {
    // Room for the words, not the pictures, and never more than a sensible amount in all.
    filter: (file) => !/\.(png|jpe?g|gif|emf|wmf|bin|ttf|otf|mp4|mp3|wav|exe|dll)$/i.test(file.name) && file.originalSize < 40_000_000 && (left -= file.originalSize) > 0,
  });
  const paths = Object.keys(files);
  const paragraphs = (doc: Document, block: string) =>
    all(doc, block)
      // A text box is a paragraph inside a paragraph: its words belong to the inner one only.
      .map((p) => all(p, "t").filter((t) => owner(t, block) === p).map((t) => t.textContent).join(""))
      .join("\n");

  if (files["word/document.xml"]) return [words(name, paragraphs(parse(files["word/document.xml"]), "p"))];
  const slides = paths.filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a, b) => number(a) - number(b));
  if (slides.length) return [words(name, slides.map((p, n) => `[Slide ${n + 1}]\n${paragraphs(parse(files[p]), "p")}`).join("\n\n"))];
  if (files["xl/workbook.xml"]) {
    const shared = files["xl/sharedStrings.xml"] ? all(parse(files["xl/sharedStrings.xml"]), "si").map((si) => all(si, "t").map((t) => t.textContent).join("")) : [];
    const names = all(parse(files["xl/workbook.xml"]), "sheet").map((sheet) => sheet.getAttribute("name"));
    const sheets = paths.filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p)).sort((a, b) => number(a) - number(b));
    const column = (ref: string) => [...ref.replace(/\d/g, "")].reduce((sum, c) => sum * 26 + c.charCodeAt(0) - 64, 0) - 1;
    const table = (path: string) =>
      all(parse(files[path]), "row")
        .map((row) => {
          const cells: string[] = [];
          for (const cell of all(row, "c")) {
            const raw = all(cell, "v")[0]?.textContent ?? "";
            const value = cell.getAttribute("t") === "s" ? (shared[Number(raw)] ?? "") : raw || all(cell, "t").map((t) => t.textContent).join("");
            // Empty cells are left out of the file: this keeps the others in their own columns.
            cells[Math.min(column(cell.getAttribute("r") ?? "A1"), 500)] = /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
          }
          return Array.from(cells, (c) => c ?? "").join(",");
        })
        .join("\n");
    return [words(name, sheets.map((p, n) => `[Sheet ${names[n] ?? n + 1}]\n${table(p)}`).join("\n\n"))];
  }
  if (files["content.xml"] && files["mimetype"]) {
    return [words(name, [...parse(files["content.xml"]).getElementsByTagName("*")].filter((e) => ["p", "h"].includes(e.localName)).map((e) => e.textContent).join("\n"))];
  }
  const chapters = paths.filter((p) => /\.x?html?$/i.test(p));
  if (files["META-INF/container.xml"] && chapters.length) return [words(name, chapters.map((p) => parse(files[p], "text/html").body.textContent?.trim()).join("\n\n"))];

  const readable = paths.flatMap((path) => {
    const text = path.endsWith("/") ? null : decode(files[path]);
    return text ? [`--- ${path}\n${text}`] : [];
  });
  if (!readable.length) throw new Error(`There is nothing in ${name} that can be read as words.`);
  return [{ ...words(name, readable.join("\n\n")), note: `${some(readable.length, "file")} inside` }];
}

/** Sound as the plain kind every model that hears can take. */
async function sound(name: string, file: File): Promise<Attachment> {
  const context = new OfflineAudioContext(1, 1, 16000);
  const heard = await context.decodeAudioData(await file.arrayBuffer());
  const wave = new DataView(new ArrayBuffer(44 + heard.length * 2));
  const put = (at: number, text: string) => [...text].forEach((c, i) => wave.setUint8(at + i, c.charCodeAt(0)));
  put(0, "RIFF");
  wave.setUint32(4, 36 + heard.length * 2, true);
  put(8, "WAVEfmt ");
  wave.setUint32(16, 16, true);
  wave.setUint16(20, 1, true);
  wave.setUint16(22, 1, true);
  wave.setUint32(24, 16000, true);
  wave.setUint32(28, 32000, true);
  wave.setUint16(32, 2, true);
  wave.setUint16(34, 16, true);
  put(36, "data");
  wave.setUint32(40, heard.length * 2, true);
  const channels = Array.from({ length: heard.numberOfChannels }, (_, c) => heard.getChannelData(c));
  for (let i = 0; i < heard.length; i++) {
    const level = channels.reduce((sum, c) => sum + c[i], 0) / channels.length;
    wave.setInt16(44 + i * 2, Math.max(-1, Math.min(1, level)) * 32767, true);
  }
  return { name, kind: "audio", data: await url(new Blob([wave.buffer], { type: "audio/wav" })), note: some(Math.max(1, Math.round(heard.duration)), "second") };
}

export async function read(file: File): Promise<Attachment[]> {
  const name = file.name || "Pasted";
  if (file.size > 200_000_000) throw new Error(`${name} is too large to put in a chat.`);
  if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
    const image = await createImageBitmap(file).catch(() => {
      throw new Error(`${name} is a kind of picture that cannot be opened here.`);
    });
    return [{ name, kind: "image", data: shrink(image, image.width, image.height) }];
  }
  if (file.type.startsWith("audio/")) {
    return [await sound(name, file).catch(() => {
      throw new Error(`${name} is a kind of sound that cannot be opened here.`);
    })];
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const starts = strFromU8(bytes.subarray(0, 5), true);
  if (starts.startsWith("%PDF")) {
    return pdf(name, bytes).catch((why) => {
      throw new Error(why?.name === "PasswordException" ? `${name} is locked with a password.` : `${name} could not be read.`);
    });
  }
  if (starts.startsWith("PK\u0003\u0004")) return zipped(name, bytes);
  const text = decode(bytes);
  if (text === null) throw new Error(`${name} is not a kind of file with words, a picture or sound in it that can be read.`);
  if (!text.trim()) throw new Error(`${name} is empty.`);
  return [words(name, text)];
}
