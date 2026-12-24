// Gathers what the installer brings along into src-tauri/installer/parts: the part that turns
// speech into text, Microsoft's runtime files, and the licences of everything in Kyanite.
//
//   node scripts/parts.mjs [a folder with `runner` and `model` in it]
//
// Without a folder it looks in ~/.kyanite-core/speech. Where the files come from:
//   runner  the .dll files in lib of sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-no-tts.tar.bz2
//   model   sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2
// both from https://github.com/k2-fsa/sherpa-onnx/releases. Files that differ are refused.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const parts = join(root, "src-tauri/installer/parts");
const from = process.argv[2] ?? join(homedir(), ".kyanite-core/speech");

const SPEECH = {
  "runner/onnxruntime.dll": "7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25",
  "runner/onnxruntime_providers_shared.dll": "551d0e1fe4c227d8542314ba718d52f4379e0c7bfe729a37c59833a884e27b4d",
  "runner/sherpa-onnx-c-api.dll": "7040c4df0b2ef8aceed05e63e5ed97fc23377122b84a6b86798695f879dac57e",
  "model/decoder.int8.onnx": "0be9702c2f427a2b6bb241d298e0d3836a558de1f5b9fd3018f1cce6e2b3fa98",
  "model/encoder.int8.onnx": "7d932213491ad355c6e5576705dc3494731a52af87d7a1b954559340147909d8",
  "model/joiner.int8.onnx": "a35eac38a22ebceb04d230ed7afe0d68f446ba6914a036b97f14fece95967e23",
  "model/README.md": "ad40d7ecc09840a3c4a58d5c57db02e07b1bc30ccc3d8c982ef39072049daeeb",
  "model/tokens.txt": "dc0b4584ab2e4ddbf888425c076c61b736e7356a015250db7d307e6f1a8188ff",
};

const sum = (path) =>
  new Promise((done, fail) => {
    const hash = createHash("sha256");
    createReadStream(path).on("data", (d) => hash.update(d)).on("end", () => done(hash.digest("hex"))).on("error", fail);
  });

/** Microsoft's own copies, from the Visual Studio build tools that building Kyanite needs anyway. */
function runtime() {
  const base = join(process.env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)", "Microsoft Visual Studio/Installer/vswhere.exe");
  const studio = execFileSync(base, ["-latest", "-products", "*", "-property", "installationPath"], { encoding: "utf8" }).trim();
  const redist = join(studio, "VC/Redist/MSVC");
  const newest = readdirSync(redist).filter((v) => /^\d/.test(v)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  const crt = readdirSync(join(redist, newest, "x64")).find((f) => /^Microsoft\.VC\d+\.CRT$/.test(f));
  return ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"].map((f) => join(redist, newest, "x64", crt, f));
}

/** Every crate and package that ends up in the app, with the licence it came with. */
function thirdParty() {
  const meta = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc"], { cwd: join(root, "src-tauri"), encoding: "utf8", maxBuffer: 1 << 28 }));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const used = new Set();
  const visit = (id) => {
    if (used.has(id)) return;
    used.add(id);
    nodes.get(id).deps.filter((d) => d.dep_kinds.some((k) => k.kind === null)).forEach((d) => visit(d.pkg));
  };
  visit(meta.resolve.root);
  const all = meta.packages.filter((p) => used.has(p.id) && p.id !== meta.resolve.root).map((p) => ({ name: p.name, version: p.version, licence: p.license, link: p.repository, folder: dirname(p.manifest_path) }));
  for (const name of ["react", "react-dom", "scheduler", "fflate", "pdfjs-dist", "@tauri-apps/api"]) {
    const folder = join(root, "node_modules", name);
    const p = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    all.push({ name, version: p.version, licence: p.license, link: p.homepage, folder });
  }
  // Many share the very same words, which are then written once.
  const texts = new Map();
  for (const p of all) {
    const files = readdirSync(p.folder, { withFileTypes: true }).filter((f) => f.isFile() && /^(licen[cs]e|copying|notice|copyright)/i.test(f.name));
    for (const f of files) {
      const text = readFileSync(join(p.folder, f.name), "utf8").replace(/\r\n/g, "\n").trim();
      texts.set(text, [...(texts.get(text) ?? []), `${p.name} ${p.version}`]);
    }
  }
  const list = all.sort((a, b) => a.name.localeCompare(b.name)).map((p) => `${p.name} ${p.version}: ${p.licence}${p.link ? `, ${p.link}` : ""}`);
  const line = "=".repeat(80);
  return `Kyanite is made with the work of others. Thank you.\n\n${list.join("\n")}\n\n${[...texts].map(([text, names]) => `${line}\n${names.join(", ")}\n${line}\n\n${text}\n`).join("\n")}`;
}

rmSync(parts, { recursive: true, force: true });
for (const folder of ["speech/runner", "speech/model", "runtime", "licences"]) mkdirSync(join(parts, folder), { recursive: true });
for (const [file, wanted] of Object.entries(SPEECH)) {
  const path = join(from, file);
  if (!existsSync(path)) throw new Error(`${path} is missing. The top of this script says where it comes from.`);
  if ((await sum(path)) !== wanted) throw new Error(`${path} is not the file it should be.`);
  cpSync(path, join(parts, "speech", file));
}
for (const path of runtime()) cpSync(path, join(parts, "runtime", path.split(/[\\/]/).pop()));
cpSync(join(root, "src-tauri/installer/licences"), join(parts, "licences"), { recursive: true });
cpSync(join(root, "LICENSE"), join(parts, "licences/kyanite.txt"));
writeFileSync(join(parts, "licences/third-party.txt"), thirdParty());
console.log(`The installer's parts are in ${parts}`);
