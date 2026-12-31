//! Only the installed/portable Studio main window can request an update.
//! The webview supplies neither a URL nor a destination. Never run the download.
use reqwest::{redirect::Policy, Client, Response, Url};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Write, path::PathBuf, time::Duration};
use tauri::{Manager, WebviewWindow};

const LATEST: &str = "https://api.github.com/repos/SheriocCode/lapin/releases/latest";
const DOWNLOAD: &str = "https://github.com/SheriocCode/lapin/releases/download";
const INVALID: &str = "GitHub 发行信息不完整或与 Windows x64 版本不符。";
const NETWORK: &str = "无法连接 GitHub，请检查网络后重试。";
const STORAGE: &str = "无法保存更新，请检查下载目录权限和可用空间。";
const INTEGRITY: &str = "下载校验失败，未保存文件。请重新检查更新。";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    digest: Option<String>,
    state: String,
    browser_download_url: String,
}

#[derive(Serialize)]
pub struct Update {
    version: String,
    size: u64,
}

fn select(
    release: Release,
    current: &Version,
    portable: bool,
) -> Result<Option<(String, Asset)>, &'static str> {
    let tag = &release.tag_name;
    let text = tag.strip_prefix("studio-v").ok_or(INVALID)?;
    let version = Version::parse(text).map_err(|_| INVALID)?;
    if release.draft || release.prerelease || !version.pre.is_empty() || !version.build.is_empty() {
        return Err(INVALID);
    }
    if version <= *current {
        return Ok(None);
    }
    let name = if portable {
        "Lapin-Studio-windows-x64.zip".to_owned()
    } else {
        format!("Lapin-Studio-{version}-windows-x64-setup.exe")
    };
    let mut matching = release.assets.into_iter().filter(|a| a.name == name);
    let asset = matching.next().ok_or(INVALID)?;
    let digest = asset
        .digest
        .as_deref()
        .and_then(|s| s.strip_prefix("sha256:"))
        .ok_or(INVALID)?;
    if matching.next().is_some()
        || asset.state != "uploaded"
        || !(1..=1024 * 1024 * 1024).contains(&asset.size)
        || digest.len() != 64
        || !digest.bytes().all(|b| b.is_ascii_hexdigit())
        || asset.browser_download_url != format!("{DOWNLOAD}/{tag}/{name}")
    {
        return Err(INVALID);
    }
    Ok(Some((version.to_string(), asset)))
}

fn trusted(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}

fn client() -> Result<Client, &'static str> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    Client::builder()
        .https_only(true)
        .user_agent("Lapin-Studio-Windows")
        .connect_timeout(Duration::from_secs(15))
        .redirect(Policy::custom(|r| {
            if r.previous().len() < 4 && trusted(r.url()) {
                r.follow()
            } else {
                r.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)
}

async fn latest(http: &Client) -> Result<Release, &'static str> {
    let mut resp = http
        .get(LATEST)
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    match resp.status().as_u16() {
        200 => (),
        403 | 429 => return Err("GitHub 暂时限制了请求，请稍后重试。"),
        404 => return Err("GitHub 上暂无可用的正式版。"),
        _ => return Err(NETWORK),
    }
    let mut data = Vec::new();
    while let Some(bytes) = resp.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + bytes.len() > 1024 * 1024 {
            return Err(INVALID);
        }
        data.extend_from_slice(&bytes);
    }
    serde_json::from_slice(&data).map_err(|_| INVALID)
}

fn current(window: &WebviewWindow) -> Result<&Version, &'static str> {
    if !cfg!(all(windows, target_arch = "x86_64"))
        || !crate::studio::portable()
        || window.label() != "main"
    {
        return Err("仅支持 Lapin Studio Windows x64 发行版。");
    }
    Ok(&window.package_info().version)
}

#[tauri::command]
pub async fn studio_check_update(window: WebviewWindow) -> Result<Option<Update>, String> {
    let installed = current(&window)?;
    let release = latest(&client()?).await?;
    Ok(
        select(release, installed, false)?.map(|(version, asset)| Update {
            version,
            size: asset.size,
        }),
    )
}

fn verify(asset: &Asset, n: u64, hash: Sha256) -> Result<(), &'static str> {
    let actual = format!("sha256:{:x}", hash.finalize());
    if n != asset.size
        || !asset
            .digest
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case(&actual))
    {
        return Err(INTEGRITY);
    }
    Ok(())
}

async fn save(
    folder: PathBuf,
    name: String,
    asset: Asset,
    mut resp: Response,
) -> Result<String, &'static str> {
    if resp.status().as_u16() != 200 || resp.content_length().is_some_and(|n| n != asset.size) {
        return Err(INTEGRITY);
    }
    std::fs::create_dir_all(&folder).map_err(|_| STORAGE)?;
    let dest = folder.join(name);
    let exists = "下载目录中已有同名文件，请移走后再下载。";
    if dest.try_exists().map_err(|_| STORAGE)? {
        return Err(exists);
    }
    let mut file = tempfile::NamedTempFile::new_in(&folder).map_err(|_| STORAGE)?;
    let mut n = 0;
    let mut hash = Sha256::new();
    while let Some(bytes) = resp.chunk().await.map_err(|_| NETWORK)? {
        n += bytes.len() as u64;
        if n > asset.size {
            return Err(INTEGRITY);
        }
        hash.update(&bytes);
        file.write_all(&bytes).map_err(|_| STORAGE)?;
    }
    verify(&asset, n, hash)?;
    file.as_file().sync_all().map_err(|_| STORAGE)?;
    // Preserve the Windows Internet zone for a manually launched download.
    #[cfg(windows)]
    {
        let mut zone = file.path().as_os_str().to_owned();
        zone.push(":Zone.Identifier");
        std::fs::write(zone, b"[ZoneTransfer]\r\nZoneId=3\r\n").map_err(|_| STORAGE)?;
    }
    file.persist_noclobber(&dest).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            exists
        } else {
            STORAGE
        }
    })?;
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn studio_download_update(
    window: WebviewWindow,
    version: String,
    portable: bool,
) -> Result<String, String> {
    let installed = current(&window)?;
    let http = client()?;
    let changed = "发行版本已改变，请重新检查更新。";
    let (expected, asset) = select(latest(&http).await?, installed, portable)?.ok_or(changed)?;
    if version != expected {
        return Err(changed.into());
    }
    let folder = window.path().download_dir().map_err(|_| STORAGE)?;
    let name = if portable {
        format!("Lapin-Studio-{expected}-windows-x64.zip")
    } else {
        asset.name.clone()
    };
    let response = http
        .get(&asset.browser_download_url)
        .timeout(Duration::from_secs(1800))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    Ok(save(folder, name, asset, response).await?)
}
#[cfg(test)]
mod tests {
    use super::*;

    fn release() -> Release {
        let name = "Lapin-Studio-0.2.0-windows-x64-setup.exe";
        Release {
            tag_name: "studio-v0.2.0".into(),
            draft: false,
            prerelease: false,
            assets: vec![Asset {
                name: name.into(),
                size: 4,
                digest: Some(format!("sha256:{:x}", Sha256::digest(b"test"))),
                state: "uploaded".into(),
                browser_download_url: format!("{DOWNLOAD}/studio-v0.2.0/{name}"),
            }],
        }
    }

    #[test]
    fn only_new_studio_releases() {
        assert!(select(release(), &Version::new(0, 1, 12), false)
            .unwrap()
            .is_some());
        for v in [Version::new(0, 2, 0), Version::new(0, 10, 0)] {
            assert!(select(release(), &v, false).unwrap().is_none());
        }
        let old = Version::new(0, 1, 0);
        assert!(select(release(), &old, true).is_err());
        let mut portable = release();
        let zip = "Lapin-Studio-windows-x64.zip";
        portable.assets[0].name = zip.into();
        portable.assets[0].browser_download_url = format!("{DOWNLOAD}/studio-v0.2.0/{zip}");
        assert!(select(portable, &old, true).unwrap().is_some());
        for bad in 0..10 {
            let mut r = release();
            match bad {
                0 => r.tag_name = "v0.2.0".into(),
                1 => r.draft = true,
                2 => r.prerelease = true,
                3 => r.tag_name = "studio-v1.0.0-beta".into(),
                4 => r.assets[0].digest = None,
                5 => r.assets[0].size = 0,
                6 => r.assets[0].browser_download_url.push_str("?other"),
                7 => r.assets[0].state = "starter".into(),
                8 => r.assets.push(release().assets.remove(0)),
                _ => r.assets[0].name = "../untrusted.exe".into(),
            }
            assert!(select(r, &old, false).is_err());
        }
    }

    #[test]
    fn github_asset_redirects_only() {
        for host in [
            "https://release-assets.githubusercontent.com/a",
            "https://github.com/a",
        ] {
            assert!(trusted(&Url::parse(host).unwrap()));
        }
        for bad in [
            "http://github.com/a",
            "https://github.com.evil.example/a",
            "https://github.com:9999/a",
            "https://test@github.com/a",
        ] {
            assert!(!trusted(&Url::parse(bad).unwrap()));
        }
    }

    #[test]
    fn incomplete_changed_and_existing_files_are_never_published_or_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("download.bin");
        let save_test = |body: &'static str| {
            let resp = tauri::http::Response::new(body);
            tauri::async_runtime::block_on(save(
                dir.path().to_owned(),
                "download.bin".into(),
                release().assets.remove(0),
                resp.into(),
            ))
        };
        for bad in ["te", "bad!", "longer"] {
            assert_eq!(save_test(bad).unwrap_err(), INTEGRITY);
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        }
        save_test("test").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"test");
        std::fs::write(&path, b"keep").unwrap();
        assert!(save_test("test").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"keep");
    }
}
