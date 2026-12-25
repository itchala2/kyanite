//! Brings a big file in from the internet, going on where an earlier try stopped, and checks what is in it.

use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::{fs, io::{self, BufWriter, Read, Write}, path::Path, time::Duration};

pub fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).read_timeout(Duration::from_secs(30)).user_agent("Kyanite").build().map_err(|e| e.to_string())
}

/// What went wrong with a request, without the address it was for.
pub fn plainly(e: reqwest::Error) -> String {
    if e.is_connect() { "the internet could not be reached".into() } else if e.is_timeout() { "there was no answer".into() } else { e.without_url().to_string() }
}

fn unwritten(e: io::Error) -> String {
    if e.kind() == io::ErrorKind::StorageFull { "the drive is full".into() } else { e.to_string() }
}

/// Fetches what is still missing of a file of this size. `told` hears how much of it is here.
pub async fn bring(http: &reqwest::Client, url: &str, size: u64, path: &Path, told: impl Fn(u64)) -> Result<(), String> {
    let mut have = fs::metadata(path).map_or(0, |m| m.len());
    if have > size {
        have = 0;
    }
    if have == size && path.exists() {
        told(have);
        return Ok(());
    }
    let mut ask = http.get(url);
    if have > 0 {
        ask = ask.header("range", format!("bytes={have}-"));
    }
    let answer = ask.send().await.and_then(|a| a.error_for_status()).map_err(plainly)?;
    if answer.status() != 206 {
        have = 0;
    }
    let out = fs::OpenOptions::new().create(true).write(true).append(have > 0).truncate(have == 0).open(path).map_err(unwritten)?;
    // Dropped half way, it still writes down what it holds, so stopping loses nothing.
    let mut out = BufWriter::with_capacity(1 << 20, out);
    let mut stream = answer.bytes_stream();
    while let Some(bytes) = stream.next().await {
        let bytes = bytes.map_err(|_| "the connection was lost".to_owned())?;
        out.write_all(&bytes).map_err(unwritten)?;
        have += bytes.len() as u64;
        if have > size {
            break; // Not the file it should be; its check says so.
        }
        told(have);
    }
    out.flush().map_err(unwritten)?;
    if have < size { Err("the connection was lost".into()) } else { Ok(()) }
}

/// The SHA-256 of a file. `told` hears how far it is.
pub fn digest(path: &Path, told: impl Fn(u64)) -> io::Result<String> {
    let (mut file, mut sum, mut some, mut done) = (fs::File::open(path)?, Sha256::new(), vec![0; 1 << 20], 0);
    loop {
        match file.read(&mut some)? {
            0 => break,
            n => {
                sum.update(&some[..n]);
                done += n as u64;
                told(done);
            }
        }
    }
    Ok(sum.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
