// Makes everything a new version of Kyanite needs. `npm run installer`.
//
// It ends up in src-tauri/target/release/publish, and all of it goes in the release on GitHub:
// - Kyanite_x64-setup.exe: what people download. Never rename it: the download button in the README
//   goes to the file of this name in the newest release
// - Kyanite_<version>_update.exe: the same without speech-to-text, which Kyanite updates itself with
// - latest.json: tells every Kyanite out there which version is the newest
//
// The release must be tagged v<version>. The key that updates are signed with is not in this
// folder and must never be: see KEY below.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = (command, args, env) => {
  const done = spawnSync(command, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  if (done.status !== 0) process.exit(done.status ?? 1);
};

const { version, plugins } = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
const KEY = process.env.KYANITE_UPDATE_KEY ?? join(homedir(), ".kyanite-release", "update.key");
const from = plugins.updater.endpoints[0];
if (!from) stop("src-tauri/tauri.conf.json does not say where updates are (plugins.updater.endpoints), so this version could never update itself.");
if (!existsSync(KEY)) stop(`The key to sign updates with is not at ${KEY}. Put it back from your copy. A new key would not be accepted by any Kyanite already out there.`);
for (const [file, found] of [["package.json", JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version], ["src-tauri/Cargo.toml", readFileSync(join(root, "src-tauri/Cargo.toml"), "utf8").match(/^version = "(.+)"/m)[1]]])
  if (found !== version) stop(`${file} says version ${found}, and tauri.conf.json says ${version}. They have to be the same.`);

run(process.execPath, ["scripts/parts.mjs", ...process.argv.slice(2)]);
// Rust writes where its sources were into the program, and with that the name of whoever built it.
const flags = [root, homedir()].map((folder, n) => `--remap-path-prefix=${folder}=${["kyanite", "~"][n]}`);
// Later ones win, so the narrower one goes last.
// Microsoft's compiler does the same for the parts in C, and has an option of its own against it.
const cargo = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
const trim = [cargo, join(dirname(cargo), "CARGO~1")].map((folder) => (folder.includes(" ") ? `"/d1trimfile:${folder}\\\\"` : `/d1trimfile:${folder}\\`)).join(" ");
const env = { CARGO_ENCODED_RUSTFLAGS: flags.reverse().join("\x1f"), CL: trim };
// It is not built again by itself when only that option is new.
run("cargo", ["clean", "--release", "--manifest-path", "src-tauri/Cargo.toml", "-p", "aws-lc-sys"], env);
run(process.execPath, ["node_modules/@tauri-apps/cli/tauri.js", "build", "--bundles", "nsis"], env);

const exe = readFileSync(join(root, "src-tauri/target/release/kyanite.exe"));
const name = userInfo().username;
if ([`\\${name}\\`, `/${name}/`].some((n) => exe.includes(n) || exe.includes(Buffer.from(n, "utf16le")))) {
  stop("The name of your Windows account is in the program. Do not publish this one.");
}

const release = join(root, "src-tauri/target/release");
const made = join(release, "bundle/nsis", `Kyanite_${version}_x64-setup.exe`);
const publish = join(release, "publish");
rmSync(publish, { recursive: true, force: true });
mkdirSync(publish, { recursive: true });
const setup = join(publish, "Kyanite_x64-setup.exe");
copyFileSync(made, setup);
// The same program packed again, without what does not change.
const tauri = "node_modules/@tauri-apps/cli/tauri.js";
run(process.execPath, [tauri, "bundle", "--bundles", "nsis", "--config", JSON.stringify({ bundle: { windows: { nsis: { installerHooks: "installer/update.nsh" } } } })], env);
const small = join(publish, `Kyanite_${version}_update.exe`);
copyFileSync(made, small);
copyFileSync(setup, made);
run(process.execPath, [tauri, "signer", "sign", "--private-key-path", KEY, "--password", process.env.KYANITE_UPDATE_KEY_PASSWORD ?? "", "--app-version", version, small]);
const url = from.replace("/latest/download/latest.json", `/download/v${version}/Kyanite_${version}_update.exe`);
const signature = readFileSync(`${small}.sig`, "utf8");
rmSync(`${small}.sig`);
writeFileSync(join(publish, "latest.json"), JSON.stringify({ version, pub_date: new Date().toISOString(), platforms: { "windows-x86_64": { signature, url } } }, null, 2));
console.log(`Ready to publish as v${version}: ${publish}`);
