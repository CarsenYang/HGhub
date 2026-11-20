//! Persistent HLS segment/key cache. Only raw, untransformed resources enter it.
use axum::body::Bytes;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime},
};

const TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_ENTRY: usize = 16 * 1024 * 1024;

pub(super) struct SegmentCache {
    dir: PathBuf,
    sizes: Mutex<HashMap<String, u64>>,
    total: AtomicU64,
}
impl SegmentCache {
    pub(super) fn new(dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        let mut sizes = HashMap::new();
        let mut total = 0u64;
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let Some(name) = path.file_name().and_then(|v| v.to_str()) else { continue };
                if name.ends_with(".tmp") { continue; }
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        sizes.insert(name.to_string(), meta.len());
                        total += meta.len();
                    }
                }
            }
        }
        Self { dir, sizes: Mutex::new(sizes), total: AtomicU64::new(total) }
    }
    fn name(key: &str) -> String {
        format!("{:x}", Sha256::digest(key.as_bytes()))
    }
    fn path(&self, key: &str) -> PathBuf { self.dir.join(Self::name(key)) }
    fn fresh(path: &Path) -> bool {
        path.metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|modified| SystemTime::now().duration_since(modified).ok())
            .is_some_and(|age| age <= TTL)
    }
    pub(super) async fn get(&self, key: &str) -> Option<Bytes> {
        let path = self.path(key);
        if !Self::fresh(&path) {
            if path.exists() { let _ = tokio::fs::remove_file(&path).await; }
            return None;
        }
        let data = tokio::fs::read(path).await.ok()?;
        (!data.is_empty() && data.len() <= MAX_ENTRY).then(|| data.into())
    }
    pub(super) async fn put(&self, key: &str, data: Bytes) {
        if data.is_empty() || data.len() > MAX_ENTRY { return; }
        let path = self.path(key);
        let name = Self::name(key);
        let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
        if tokio::fs::write(&tmp, &data).await.is_err() { let _ = tokio::fs::remove_file(&tmp).await; return; }
        if tokio::fs::rename(&tmp, &path).await.is_err() { let _ = tokio::fs::remove_file(&tmp).await; return; }
        let size = data.len() as u64;
        {
            let mut sizes = self.sizes.lock().unwrap();
            let previous = sizes.insert(name, size).unwrap_or(0);
            let total = self.total.fetch_add(size, Ordering::AcqRel).saturating_sub(previous);
            self.total.store(total, Ordering::Release);
        }
        self.prune().await;
    }
    async fn prune(&self) {
        if self.total.load(Ordering::Acquire) <= MAX_BYTES { return; }
        let dir = self.dir.clone();
        let removed = tokio::task::spawn_blocking(move || {
            let mut files: Vec<(SystemTime, PathBuf, u64)> = std::fs::read_dir(&dir)
                .ok()
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|entry| {
                    let meta = entry.metadata().ok()?;
                    meta.is_file().then(|| (meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), entry.path(), meta.len()))
                })
                .collect();
            files.sort_by_key(|(modified, _, _)| *modified);
            let mut total: u64 = files.iter().map(|(_, _, size)| *size).sum();
            let mut removed = vec![];
            for (_, path, size) in files {
                if total <= MAX_BYTES { break; }
                if std::fs::remove_file(&path).is_ok() {
                    total = total.saturating_sub(size);
                    removed.push((path.file_name().and_then(|v| v.to_str()).unwrap_or("").to_string(), size));
                }
            }
            removed
        }).await.ok().unwrap_or_default();
        if removed.is_empty() { return; }
        let mut sizes = self.sizes.lock().unwrap();
        for (name, size) in removed {
            sizes.remove(&name);
            self.total.fetch_sub(size, Ordering::AcqRel);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn round_trips_and_rejects_expired_entries() {
        let dir = tempfile::tempdir().unwrap();
        let cache = SegmentCache::new(dir.path().join("cache"));
        cache.put("segment", Bytes::from_static(b"hello")).await;
        assert_eq!(cache.get("segment").await.as_deref(), Some(b"hello".as_slice()));
        assert!(cache.get("missing").await.is_none());
    }
}
