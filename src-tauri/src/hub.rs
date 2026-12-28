//! Looks for models on Hugging Face, and works out which files make up each version of one.
//! Nothing here is asked before somebody opens Explore, and nothing about this PC is sent along.

use crate::{engine, fetch};
use futures_util::future::join_all;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashMap}, path::PathBuf, sync::Mutex};

/// Where models are looked for. A copy that is being developed can be pointed at a stand-in.
pub fn hub() -> String {
    #[cfg(debug_assertions)]
    if let Ok(other) = std::env::var("KYANITE_HUB") {
        return other;
    }
    "https://huggingface.co".into()
}

/// What is asked about each model, or it says little more than its name.
const FACTS: [&str; 10] = ["gguf", "downloads", "likes", "lastModified", "gated", "pipeline_tag", "cardData", "tags", "siblings", "sha"];

/// The kinds that chat. The rest makes pictures or sound, listens, or only compares texts.
const CHATS: [&str; 3] = ["text-generation", "image-text-to-text", "any-to-any"];

/// `maker/name`, and nothing that could be another address or another folder.
pub fn named(id: &str) -> Result<(&str, &str), String> {
    let good = |s: &str| !s.is_empty() && s.len() <= 120 && !s.starts_with('.') && !s.ends_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    id.split_once('/').filter(|(maker, name)| good(maker) && good(name)).ok_or_else(|| "That is not the name of a model on Hugging Face.".into())
}

pub const NO_SUCH: &str = "Hugging Face has no such model, or keeps it for people with an account.";

async fn ask(http: &Client, url: Url) -> Result<reqwest::Response, String> {
    let answer = http.get(url).send().await.map_err(|e| format!("Hugging Face could not be asked: {}.", fetch::plainly(e)))?;
    match answer.status().as_u16() {
        200..=299 => Ok(answer),
        401 | 403 | 404 => Err(NO_SUCH.into()),
        429 => Err("Hugging Face asks to wait a few minutes before looking for more.".into()),
        code => Err(format!("Hugging Face is having trouble right now ({code}).")),
    }
}

async fn read(answer: reqwest::Response) -> Result<Value, String> {
    answer.json().await.map_err(|_| "Hugging Face gave an answer that could not be read.".into())
}

fn address(path: &str, with: &[(&str, &str)]) -> Result<Url, String> {
    let facts = FACTS.map(|f| ("expand[]", f));
    Url::parse_with_params(&format!("{}/api/{path}", hub()), with.iter().chain(&facts)).map_err(|e| e.to_string())
}

/// Whether a file of the engine here has this among its names. None when that cannot be told, as with an
/// engine put together some other way, which lacks even `sure`.
fn knows(file: &'static str, word: &str, sure: &str) -> Option<bool> {
    type Kept = HashMap<&'static str, (PathBuf, Vec<u8>, HashMap<String, Option<bool>>)>;
    static KEPT: Mutex<Option<Kept>> = Mutex::new(None);
    if word.is_empty() {
        return None;
    }
    let path = engine::find()?.with_file_name(file);
    let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    let kept = kept.get_or_insert_default();
    if kept.get(file).is_none_or(|(of, ..)| *of != path) {
        let bytes = std::fs::read(&path).ok()?;
        kept.insert(file, (path, bytes, HashMap::new()));
    }
    let (_, bytes, known) = kept.get_mut(file)?;
    let holds = |name: &str| {
        let whole = [b"\0", name.as_bytes(), b"\0"].concat();
        bytes.windows(whole.len()).any(|at| at == whole)
    };
    *known.entry(word.to_owned()).or_insert_with(|| holds(sure).then(|| holds(word)))
}

/// Whether the engine here knows models made like this.
fn runs(family: &str) -> Option<bool> {
    knows("llama.dll", family, "llama")
}

/// Whether it can read numbers squeezed like this. Only kinds called exactly what the engine calls them
/// (`Q8_0`) can be asked about; ones like `Q4_K_M` are mixtures, and old enough to be known.
fn reads(kind: &str) -> Option<bool> {
    let kind = kind.trim_start_matches("UD-").to_lowercase();
    let (_, end) = kind.split_once('_')?;
    if end.len() == 1 && end.bytes().all(|b| b.is_ascii_digit()) { knows("ggml-base.dll", &kind, "q8_0") } else { None }
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// Words in the name of a model that only say how its numbers are kept, or that somebody turned it into this format.
const PACKING: [&str; 26] = ["gguf", "ud", "i1", "imatrix", "imat", "gsq", "rco", "qat", "ptq", "gptq", "mtp", "dynamic", "quantized", "quants", "quant", "unquantized", "0", "k", "xs", "s", "m", "l", "xl", "xxs", "bit", "hf"];

/// Who made a model, when whoever put it there only turned it into this format. None: they made it themselves,
/// or changed it. Hugging Face calls many a changed model "quantized" too, so its name may add nothing but how it is kept.
fn made_by(id: &str, tags: &Value) -> Option<String> {
    let mut from = tags.as_array()?.iter().filter_map(|t| t.as_str()?.strip_prefix("base_model:quantized:"));
    let (base, None) = (from.next()?, from.next()) else { return None };
    let ((packer, name), (maker, whole)) = (id.split_once('/')?, base.split_once('/')?);
    let words = |s: &str| s.to_lowercase().split(['-', '_', '.', ' ']).filter(|w| !w.is_empty()).map(str::to_owned).collect::<Vec<_>>();
    let known = [words(whole), words(maker)].concat();
    // Converted from what was itself converted: who began it is not said.
    if packer.eq_ignore_ascii_case(maker) || known.iter().any(|w| w == "gguf") {
        return None;
    }
    let plain = |w: &String| known.contains(w) || PACKING.contains(&w.as_str()) || squeezed(w).1 > 0;
    words(name).iter().all(plain).then(|| maker.to_owned())
}

/// What the window shows of a model, out of what Hugging Face says.
fn facts(m: &Value) -> Value {
    let id = text(&m["id"]);
    let gguf = &m["gguf"];
    let template = text(&gguf["chat_template"]);
    let files: Vec<&str> = m["siblings"].as_array().into_iter().flatten().map(|f| text(&f["rfilename"])).collect();
    let split = files.iter().any(|f| f.contains("-00001-of-"));
    // Of a split model Hugging Face may have counted the first file alone.
    let weights = gguf["total"].as_u64().filter(|n| !split || *n > 3_000_000_000);
    let card = &m["cardData"];
    let license = text(&card["license"]);
    json!({
        "id": id,
        "maker": id.split_once('/').map_or("", |(maker, _)| maker),
        "name": id.split_once('/').map_or(id, |(_, name)| name),
        "by": made_by(id, &m["tags"]),
        "downloads": m["downloads"],
        "likes": m["likes"],
        "updated": m["lastModified"],
        // Only for people with an account who said yes to something.
        "gated": !matches!(m["gated"], Value::Bool(false) | Value::Null),
        "license": if license == "other" { card["license_name"].as_str().unwrap_or(license) } else { license },
        "family": gguf["architecture"],
        "weights": weights,
        // With only a few files they are all squeezed alike, so the size of one says more than its numbers do.
        "file": gguf["totalFileSize"].as_u64().filter(|_| !split && files.iter().filter(|f| f.ends_with(".gguf")).count() <= 10),
        // It uses only some of its parts for each word.
        "sparse": m["tags"].as_array().is_some_and(|tags| tags.iter().any(|t| t == "moe")),
        "context": gguf["context_length"],
        "sees": files.iter().any(|f| f.to_lowercase().contains("mmproj")),
        "tools": template.contains("tools"),
        "reasons": template.contains("think") || template.contains("reasoning"),
        "runs": runs(text(&gguf["architecture"])),
    })
}

/// Models with these words, or the ones people like now when there are none. `next` is where an earlier answer left off.
pub async fn search(find: &str, sort: &str, next: &str) -> Result<Value, String> {
    let http = fetch::client()?;
    let sort = if ["downloads", "likes", "lastModified"].contains(&sort) { sort } else { "trendingScore" };
    let url = if next.is_empty() {
        let mut with = vec![("filter", "gguf"), ("sort", sort), ("direction", "-1"), ("limit", "40")];
        if !find.trim().is_empty() {
            with.push(("search", find.trim()));
        }
        address("models", &with)?
    } else if next.starts_with(&format!("{}/api/models?", hub())) {
        Url::parse(next).map_err(|e| e.to_string())?
    } else {
        return Err("There is nothing more.".into());
    };
    let answer = ask(&http, url).await?;
    let next = answer.headers().get("link").and_then(|l| l.to_str().ok()).and_then(following);
    let found = read(answer).await?;
    let chats = |m: &&Value| m["pipeline_tag"].as_str().is_none_or(|kind| CHATS.contains(&kind)) && m["gguf"].is_object();
    let found = tokio::task::spawn_blocking(move || found.as_array().into_iter().flatten().filter(chats).map(facts).collect::<Vec<_>>()).await.map_err(|e| e.to_string())?;
    Ok(json!({ "models": found, "next": next }))
}

/// `<https://…>; rel="next"` → the address.
fn following(link: &str) -> Option<String> {
    link.split(',').find(|l| l.contains("rel=\"next\"")).and_then(|l| Some(l.split_once('<')?.1.split_once('>')?.0.to_owned()))
}

/// These models, leaving out any that are not there any more.
pub async fn some(ids: &[String]) -> Result<Value, String> {
    let http = &fetch::client()?;
    let asks = ids.iter().take(40).filter(|id| named(id).is_ok()).map(|id| async move {
        read(ask(http, address(&format!("models/{id}"), &[])?).await?).await
    });
    let said = join_all(asks).await;
    if let Some(Err(why)) = said.first().filter(|_| said.iter().all(|s| s.is_err())) {
        return Err(why.clone());
    }
    let models = tokio::task::spawn_blocking(move || said.iter().flatten().map(facts).collect::<Vec<_>>()).await.map_err(|e| e.to_string())?;
    Ok(json!({ "models": models }))
}

/// A file as Hugging Face has it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Piece {
    pub path: String,
    pub size: u64,
    pub sum: String,
}

impl Piece {
    /// What it is called, without the folders before it.
    pub fn name(&self) -> &str {
        self.path.rsplit('/').next().unwrap_or(&self.path)
    }

    fn folder(&self) -> &str {
        self.path.rsplit_once('/').map_or("", |(folder, _)| folder)
    }
}

/// The same model, more or less squeezed.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Version {
    /// Its files' name, without what numbers the parts.
    pub name: String,
    /// How it is squeezed: `Q4_K_M`.
    pub kind: String,
    /// About how many bits it keeps of each number. 0: its name does not say.
    pub bits: u8,
    pub size: u64,
    pub pieces: Vec<Piece>,
    /// What lets it see pictures.
    pub eyes: Option<Piece>,
}

/// Whether a file with this path can be put on this PC under its own name.
fn safe(path: &str) -> bool {
    let part = |p: &str| {
        let stem = p.split('.').next().unwrap_or_default().to_ascii_uppercase();
        let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")));
        !p.is_empty() && !device && !p.starts_with('.') && !p.ends_with(['.', ' ']) && !p.chars().any(|c| c.is_control() || r#"\:*?"<>|"#.contains(c))
    };
    path.len() < 200 && path.split('/').all(part)
}

/// `Model-UD-Q4_K_M` → (`UD-Q4_K_M`, 4).
pub fn squeezed(stem: &str) -> (String, u8) {
    let parts: Vec<&str> = stem.split(['-', '.']).collect();
    for (n, part) in parts.iter().enumerate().rev() {
        let up = part.to_uppercase();
        let bits = match up.as_str() {
            "F32" => 32,
            "F16" | "BF16" | "FP16" => 16,
            _ => {
                let rest = ["IQ", "TQ", "PTQ", "PQ", "NVFP", "INT", "MXFP", "Q"].iter().find_map(|start| up.strip_prefix(start)).unwrap_or_default();
                rest.chars().next().and_then(|c| c.to_digit(10)).filter(|d| (1..=8).contains(d) && !rest[1..].starts_with(|c: char| c.is_ascii_digit())).unwrap_or(0) as u8
            }
        };
        if bits > 0 {
            let start = if n > 0 && parts[n - 1].eq_ignore_ascii_case("UD") { "UD-" } else { "" };
            return (format!("{start}{up}"), bits);
        }
    }
    (String::new(), 0)
}

/// Files that help a model along or were used to make it, and are no model by themselves.
fn helper(path: &str) -> bool {
    const HELPERS: [&str; 7] = ["dflash", "mtp", "dspark", "draft", "eagle", "imatrix", "engram"];
    let path = path.to_lowercase();
    let mut parts: Vec<&str> = path.split('/').collect();
    let name = parts.pop().unwrap_or_default();
    parts.iter().any(|p| HELPERS.contains(p)) || HELPERS.iter().any(|h| name.strip_prefix(h).is_some_and(|rest| rest.starts_with(['-', '_', '.'])))
}

fn pieces(tree: &Value) -> impl Iterator<Item = Piece> + '_ {
    tree.as_array().into_iter().flatten().filter_map(|f| {
        let path = f["path"].as_str().filter(|p| p.to_lowercase().ends_with(".gguf") && safe(p))?;
        Some(Piece { path: path.into(), size: f["size"].as_u64()?, sum: f["lfs"]["oid"].as_str().filter(|s| s.len() == 64)?.into() })
    })
}

/// Puts the files of a model together into the versions there are of it.
pub fn versions(tree: &Value) -> Vec<Version> {
    let (eyes, pieces): (Vec<_>, Vec<_>) = pieces(tree).filter(|p| !helper(&p.path)).partition(|p| p.name().to_lowercase().contains("mmproj"));
    let sight = |folder: &str| {
        // The exact one is small already, and squeezed ones see worse for next to no room saved.
        let rank = |p: &&Piece| {
            let name = p.name().to_uppercase();
            if name.contains("BF16") { 1 } else if name.contains("F16") { 0 } else if name.contains("Q8") { 2 } else if name.contains("F32") { 4 } else { 3 }
        };
        let of = |folder: &str| eyes.iter().filter(|p| p.folder() == folder).min_by_key(rank).cloned();
        of(folder).or_else(|| of(""))
    };
    // By folder and name, so the parts of one come together, in order.
    let mut all: BTreeMap<(String, String, u32), Vec<(u32, Piece)>> = BTreeMap::new();
    for piece in pieces {
        let stem = piece.name()[..piece.name().len() - 5].to_owned();
        let (name, number, of) = match crate::models::part(&stem) {
            Some((name, number, of)) => (name.to_owned(), number, of),
            None => (stem.clone(), 1, 1),
        };
        all.entry((piece.folder().into(), name, of)).or_default().push((number, piece));
    }
    let mut out: Vec<Version> = all
        .into_iter()
        .filter_map(|((folder, name, of), mut parts)| {
            parts.sort_by_key(|(number, _)| *number);
            // With a part missing it would never load.
            if !parts.iter().map(|(number, _)| *number).eq(1..=of) {
                return None;
            }
            let (kind, bits) = squeezed(&name);
            Some(Version { kind, bits, size: parts.iter().map(|(_, p)| p.size).sum(), pieces: parts.into_iter().map(|(_, p)| p).collect(), eyes: sight(&folder), name })
        })
        .collect();
    out.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.name.cmp(&b.name)));
    out
}

/// All the files of a model as they were at `rev`, however many there are.
async fn tree(http: &Client, id: &str, rev: &str) -> Result<Value, String> {
    let start = format!("{}/api/models/{id}/tree/", hub());
    let mut url = Url::parse(&format!("{start}{rev}?recursive=true")).map_err(|e| e.to_string())?;
    let mut all = vec![];
    for _ in 0..10 {
        let answer = ask(http, url).await?;
        let next = answer.headers().get("link").and_then(|l| l.to_str().ok()).and_then(following).filter(|n| n.starts_with(&start));
        all.extend(read(answer).await?.as_array_mut().map(std::mem::take).unwrap_or_default());
        match next {
            Some(next) => url = Url::parse(&next).map_err(|e| e.to_string())?,
            None => break,
        }
    }
    Ok(Value::Array(all))
}

/// What there is to download of a model, and which state of it that is.
pub async fn files(id: &str) -> Result<(String, Vec<Version>), String> {
    named(id)?;
    let http = fetch::client()?;
    let about = read(ask(&http, address(&format!("models/{id}"), &[])?).await?).await?;
    let rev = fixed(&about)?;
    let tree = tree(&http, id, &rev).await?;
    Ok((rev, versions(&tree)))
}

/// The small file on this page that guesses ahead for a model called `name`, and the state of the page it is in.
pub async fn guesser(id: &str, name: &str) -> Result<Option<(String, Piece)>, String> {
    named(id)?;
    let http = fetch::client()?;
    let about = read(ask(&http, address(&format!("models/{id}"), &[])?).await?).await?;
    let rev = fixed(&about)?;
    let tree = tree(&http, id, &rev).await?;
    Ok(best_guesser(&tree, name).map(|piece| (rev, piece)))
}

fn best_guesser(tree: &Value, name: &str) -> Option<Piece> {
    let low = name.to_lowercase();
    let rank = |p: &Piece| {
        let of = p.name().to_lowercase();
        let way = crate::models::GUESSERS.iter().position(|start| of.starts_with(start));
        // Exact enough, and small. The one laid out at the front is its maker's choice.
        (way, !p.folder().is_empty(), !of.contains("q8"), p.size)
    };
    pieces(tree)
        .filter(|p| crate::models::guesses_for(p.name()[..p.name().len() - 5].as_ref()).is_some_and(|of| crate::models::is_of(&low, &of)))
        .min_by_key(rank)
}

/// The state of a model now, by its number, so what is fetched later is what was looked at.
fn fixed(about: &Value) -> Result<String, String> {
    about["sha"].as_str().filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())).map(str::to_owned).ok_or_else(|| "Hugging Face did not say which version of the model it has.".into())
}

/// Tables smaller than this the engine keeps in memory after all.
const LAZY: u64 = 4 << 30;

/// How big the table of word groups is in a file that begins like this. Some new models have one, of many gigabytes,
/// and the engine leaves it on the drive. None: there is none, or the beginning given is too short to tell.
fn table_in(start: &[u8], size: u64) -> Option<u64> {
    let mut left = start;
    let mut take = |n: usize| -> Option<&[u8]> {
        let (now, rest) = left.split_at_checked(n)?;
        left = rest;
        Some(now)
    };
    fn long(b: &[u8]) -> Option<u64> {
        Some(u64::from_le_bytes(b.try_into().ok()?))
    }
    fn short(b: &[u8]) -> Option<u32> {
        Some(u32::from_le_bytes(b.try_into().ok()?))
    }
    if take(4)? != b"GGUF" {
        return None;
    }
    take(4)?;
    let (tensors, facts) = (long(take(8)?)?, long(take(8)?)?);
    for _ in 0..facts {
        let name = long(take(8)?)? as usize;
        take(name)?;
        // Of a file that is only a part, these are a few numbers and names. Lists are for the first part.
        let value = match short(take(4)?)? {
            0 | 1 | 7 => 1,
            2 | 3 => 2,
            4..=6 => 4,
            10..=12 => 8,
            8 => long(take(8)?)? as usize,
            _ => return None,
        };
        take(value)?;
    }
    let mut starts = vec![];
    let mut table = None;
    for _ in 0..tensors {
        let length = long(take(8)?)? as usize;
        let is_table = take(length)? == b"per_layer_token_embd.weight";
        let sides = short(take(4)?)? as usize;
        take(sides.checked_mul(8)?.checked_add(4)?)?;
        let at = long(take(8)?)?;
        starts.push(at);
        if is_table {
            table = Some(at);
        }
    }
    let (at, header) = (table?, (start.len() - left.len()) as u64);
    let end = starts.into_iter().filter(|s| *s > at).min().unwrap_or(size.saturating_sub(header));
    end.checked_sub(at).filter(|bytes| *bytes > LAZY)
}

/// The same for a version there, of which only the first bit of its last part is fetched: that is where the table goes.
async fn table(http: &Client, id: &str, rev: &str, version: &Version) -> Option<u64> {
    let last = version.pieces.last().filter(|p| version.pieces.len() > 1 && p.size > LAZY)?;
    let mut url = Url::parse(&hub()).ok()?;
    url.path_segments_mut().ok()?.extend(id.split('/')).extend(["resolve", rev]).extend(last.path.split('/'));
    let mut answer = http.get(url).header("range", "bytes=0-65535").send().await.ok()?.error_for_status().ok()?;
    let mut start = vec![];
    // Asked for a piece, some places send the whole of it.
    while let Some(more) = answer.chunk().await.ok()?.filter(|_| start.len() < 65_536) {
        start.extend_from_slice(&more);
    }
    table_in(&start, last.size)
}

/// Everything there is to show of one model.
pub async fn model(id: &str) -> Result<Value, String> {
    named(id)?;
    let http = fetch::client()?;
    let about = read(ask(&http, address(&format!("models/{id}"), &[])?).await?).await?;
    let rev = fixed(&about)?;
    let words = async {
        let url = Url::parse(&format!("{}/{id}/resolve/{rev}/README.md", hub())).map_err(|e| e.to_string())?;
        ask(&http, url).await?.text().await.map_err(|e| e.to_string())
    };
    let (tree, words) = tokio::join!(tree(&http, id, &rev), words);
    let mut words = words.unwrap_or_default();
    if words.len() > 200_000 {
        words.truncate((0..=200_000).rev().find(|n| words.is_char_boundary(*n)).unwrap_or(0));
    }
    let versions = versions(&tree?);
    let tables = async { join_all(versions.iter().map(|v| table(&http, id, &rev, v))).await };
    let tables = tokio::time::timeout(std::time::Duration::from_secs(6), tables).await.unwrap_or_default();
    let raw = about["siblings"].as_array().is_some_and(|all| all.iter().any(|f| text(&f["rfilename"]).ends_with(".safetensors")));
    let mut all = tokio::task::spawn_blocking(move || facts(&about)).await.map_err(|e| e.to_string())?;
    all["versions"] = tokio::task::spawn_blocking(move || {
        versions.iter().enumerate().map(|(n, v)| {
            let mut told = json!(v);
            told["table"] = json!(tables.get(n).copied().flatten());
            told["runs"] = json!(reads(&v.kind));
            told
        }).collect::<Value>()
    })
    .await
    .map_err(|e| e.to_string())?;
    all["words"] = json!(words);
    all["raw"] = json!(raw);
    Ok(all)
}

/// The picture of who made a model. Kept while the app is open.
pub async fn face(maker: &str) -> Option<Vec<u8>> {
    static KEPT: Mutex<Option<HashMap<String, Option<Vec<u8>>>>> = Mutex::new(None);
    named(&format!("{maker}/x")).ok()?;
    if let Some(known) = KEPT.lock().unwrap().get_or_insert_default().get(maker) {
        return known.clone();
    }
    let http = fetch::client().ok()?;
    let mut picture = None;
    for kind in ["organizations", "users"] {
        let Ok(answer) = http.get(format!("{}/api/{kind}/{maker}/avatar", hub())).send().await else { return None };
        let Ok(said) = answer.json::<Value>().await else { continue };
        let Some(url) = said["avatarUrl"].as_str().and_then(|u| Url::parse(u).ok()) else { continue };
        if url.scheme() == "https" && url.host_str().is_some_and(|h| h.ends_with(".huggingface.co")) {
            let bytes = http.get(url).send().await.ok()?.error_for_status().ok()?.bytes().await.ok()?;
            picture = (bytes.len() < 4_000_000).then(|| bytes.to_vec());
        }
        break;
    }
    KEPT.lock().unwrap().get_or_insert_default().insert(maker.into(), picture.clone());
    picture
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree_of(files: &[(&str, u64)]) -> Value {
        files.iter().map(|(path, size)| json!({ "type": "file", "path": path, "size": size, "lfs": { "oid": "a".repeat(64) } })).collect()
    }

    #[test]
    fn the_right_helper_is_picked() {
        let page = tree_of(&[("Big-7B-Q4_0.gguf", 25), ("MTP/mtp-Big-7B-Q8_0.gguf", 2), ("MTP/mtp-Big-7B-F16.gguf", 4), ("MTP/dflash-Big-7B-Q8_0.gguf", 1), ("mtp-Big-70B-Q8_0.gguf", 9), ("imatrix.gguf", 1)]);
        assert_eq!(best_guesser(&page, "Big-7B-Q4_0").map(|p| p.path), Some("MTP/mtp-Big-7B-Q8_0.gguf".into()));
        assert_eq!(best_guesser(&page, "Small-1B-Q4_0"), None);
    }

    #[test]
    fn files_become_versions() {
        let found = versions(&tree_of(&[
            ("big-BF16/Big-7B-BF16-00001-of-00002.gguf", 60),
            ("big-BF16/Big-7B-BF16-00002-of-00002.gguf", 40),
            ("Big-7B-UD-Q4_K_XL.gguf", 25),
            ("half/Big-7B-Q8_0-00001-of-00002.gguf", 30),
            ("dflash-Big-7B-Q4_K_M.gguf", 2),
            ("MTP/mtp-Big-7B-Q8_0.gguf", 3),
            ("mmproj-F32.gguf", 9),
            ("mmproj-Big-7B-BF16.gguf", 5),
            ("mmproj-F16.gguf", 5),
            ("imatrix.gguf", 1),
            ("../out-Q4_0.gguf", 1),
            ("README.md", 1),
        ]));
        let seen: Vec<_> = found.iter().map(|v| (v.name.as_str(), v.kind.as_str(), v.bits, v.size, v.pieces.len())).collect();
        assert_eq!(seen, [("Big-7B-BF16", "BF16", 16, 100, 2), ("Big-7B-UD-Q4_K_XL", "UD-Q4_K_XL", 4, 25, 1)]);
        assert!(found.iter().all(|v| v.eyes.as_ref().is_some_and(|e| e.path == "mmproj-F16.gguf")));
    }

    #[test]
    fn how_it_is_squeezed_is_read_from_the_name() {
        for (name, kind, bits) in [("Qwen3.5-9B-Q4_K_M", "Q4_K_M", 4), ("Muse-30B-INT4-Q4_K", "Q4_K", 4), ("a.IQ2_XXS", "IQ2_XXS", 2), ("Qwen3.8-27B", "", 0), ("x-NVFP4", "NVFP4", 4), ("m-f16", "F16", 16), ("Q15-thing", "", 0)] {
            assert_eq!(squeezed(name), (kind.to_owned(), bits), "{name}");
        }
    }

    #[test]
    fn who_made_it_is_told_from_who_packed_it() {
        let by = |id: &str, base: &str| made_by(id, &json!(["gguf", format!("base_model:{base}"), format!("base_model:quantized:{base}")]));
        for (id, base, maker) in [
            ("unsloth/Qwen4-35B-A3B-GGUF", "Qwen/Qwen4-35B-A3B", Some("Qwen")),
            ("unsloth/gemma-4-12B-it-qat-GGUF", "google/gemma-4-12B-it-qat-q4_0-unquantized", Some("google")),
            ("ISTA-DASLab/Muse-Glimmer-1.5-30B-GSQ-RCO-GGUF", "meta-models/Muse-Glimmer-1.5-30B", Some("meta-models")),
            ("bartowski/moonshotai_Kimi-Linear-48B-A3B-Instruct-GGUF", "moonshotai/Kimi-Linear-48B-A3B-Instruct", Some("moonshotai")),
            // Changed, whatever its label says.
            ("AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF", "Qwen/Qwen4-35B-A3B", None),
            ("huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF", "Qwen/Qwen3.8-27B", None),
            // Its own, and one made from what another had packed.
            ("google/gemma-4-12B-it-qat-q4_0-gguf", "google/gemma-4-12B-it-qat-q4_0-unquantized", None),
            ("a/Qwen4-35B-A3B-GGUF", "unsloth/Qwen4-35B-A3B-GGUF", None),
        ] {
            assert_eq!(by(id, base).as_deref(), maker, "{id}");
        }
        assert_eq!(made_by("a/b-GGUF", &json!(["base_model:finetune:c/b"])), None);
    }

    #[test]
    fn the_table_is_found_at_the_start_of_a_part() {
        let word = |s: &str| [&(s.len() as u64).to_le_bytes()[..], s.as_bytes()].concat();
        let tensor = |name: &str, at: u64| [word(name), 2u32.to_le_bytes().to_vec(), vec![0; 20], at.to_le_bytes().to_vec()].concat();
        let file = |tensors: &[Vec<u8>]| [b"GGUF\x03\0\0\0".to_vec(), (tensors.len() as u64).to_le_bytes().to_vec(), 1u64.to_le_bytes().to_vec(), word("split.no"), 2u32.to_le_bytes().to_vec(), vec![1, 0], tensors.concat()].concat();
        let alone = file(&[tensor("per_layer_token_embd.weight", 0)]);
        assert_eq!(table_in(&alone, 11_520_000_000), Some(11_520_000_000 - alone.len() as u64));
        let among = file(&[tensor("per_layer_token_embd.weight", 100), tensor("blk.9.x", 9_000_000_100), tensor("blk.8.x", 0)]);
        assert_eq!(table_in(&among, 20_000_000_000), Some(9_000_000_000));
        assert_eq!(table_in(&file(&[tensor("blk.9.x", 0)]), 11_520_000_000), None);
        // Small enough to be kept in memory, cut short, and no such file.
        assert_eq!(table_in(&alone, 1_500_000_000), None);
        assert_eq!(table_in(&alone[..alone.len() - 4], 11_520_000_000), None);
        assert_eq!(table_in(b"<html>", 11_520_000_000), None);
    }

    #[test]
    fn names_that_lead_elsewhere_are_refused() {
        for bad in ["a", "a/..", "../a", "a/b/c", "a/b?x", "a/b#", "/b", "a/%2e", "a/b c"] {
            assert!(named(bad).is_err(), "{bad}");
        }
        assert!(named("unsloth/gemma-4-12B-it-qat_GGUF.v2").is_ok());
        for bad in ["a/../b.gguf", "C:/x.gguf", "a\\b.gguf", "nul.gguf", "/x.gguf", "a/.hidden.gguf", "x.gguf:s"] {
            assert!(!safe(bad), "{bad}");
        }
        assert_eq!(following(r#"<https://x.co/a?b=1>; rel="next""#).as_deref(), Some("https://x.co/a?b=1"));
    }
}
