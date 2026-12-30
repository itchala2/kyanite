//! The keys of online services, kept in Windows' own store for passwords (Credential Manager) and
//! never in our settings. The window can give one, and can never get one back.

/// What it is called there, by the id of its place.
fn name(id: &str) -> String {
    format!("Kyanite/{id}")
}

#[cfg(windows)]
mod kept {
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::{CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC},
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    pub fn put(name: &str, key: &str) -> Result<(), String> {
        let (mut name, mut user) = (wide(name), wide("Kyanite"));
        let mut blob = key.as_bytes().to_vec();
        let what = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            UserName: user.as_mut_ptr(),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            // SAFETY: a struct of numbers and pointers, for which zero is "not set".
            ..unsafe { std::mem::zeroed() }
        };
        // SAFETY: everything it points at outlives the call.
        if unsafe { CredWriteW(&what, 0) } == 0 {
            return Err(format!("Windows could not keep the key: {}", std::io::Error::last_os_error()));
        }
        Ok(())
    }

    pub fn get(name: &str) -> Option<String> {
        let name = wide(name);
        let mut found: *mut CREDENTIALW = std::ptr::null_mut();
        // SAFETY: `found` is only read when it was filled in, and freed after.
        unsafe {
            if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut found) == 0 {
                return None;
            }
            let it = &*found;
            let key = if it.CredentialBlobSize == 0 { vec![] } else { std::slice::from_raw_parts(it.CredentialBlob, it.CredentialBlobSize as usize).to_vec() };
            CredFree(found.cast());
            String::from_utf8(key).ok()
        }
    }

    pub fn forget(name: &str) -> Result<(), String> {
        let name = wide(name);
        // SAFETY: the name outlives the call.
        if unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 && unsafe { GetLastError() } != ERROR_NOT_FOUND {
            return Err(format!("Windows could not forget the key: {}", std::io::Error::last_os_error()));
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod kept {
    pub fn put(_: &str, _: &str) -> Result<(), String> {
        Err("Keys can only be kept on Windows for now. Use an environment variable.".into())
    }
    pub fn get(_: &str) -> Option<String> {
        None
    }
    pub fn forget(_: &str) -> Result<(), String> {
        Ok(())
    }
}

/// Keeps the key of a place in the stead of the one before it.
pub fn put(id: &str, key: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() || key.len() > 2048 || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("That is not a key. It should be one long word of letters and numbers.".into());
    }
    kept::put(&name(id), key)
}

pub fn get(id: &str) -> Option<String> {
    kept::get(&name(id))
}

pub fn forget(id: &str) -> Result<(), String> {
    kept::forget(&name(id))
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn a_key_is_kept_changed_and_forgotten() {
        let id = format!("test-{}", std::process::id());
        assert_eq!(super::get(&id), None);
        super::put(&id, " sk-one \n").unwrap();
        assert_eq!(super::get(&id).as_deref(), Some("sk-one"));
        super::put(&id, "sk-two").unwrap();
        assert_eq!(super::get(&id).as_deref(), Some("sk-two"));
        assert!(super::put(&id, "two words").is_err());
        super::forget(&id).unwrap();
        assert_eq!(super::get(&id), None);
        super::forget(&id).unwrap();
    }
}
