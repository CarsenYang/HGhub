//! Offline episode downloads. Files live under the app data downloads directory.
use super::*;
use crate::media::PlaybackSelection;
use crate::{PluginError, PluginManager, Result};
use serde_json::{json, Value};
use std::sync::Arc;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::sync::{atomic::{AtomicUsize, Ordering}, Mutex};
use std::collections::HashSet;

fn text<'a>(p: &'a Value, key: &str) -> Result<&'a str> {
    p[key].as_str().filter(|value| !value.is_empty()).ok_or_else(|| PluginError::invalid(format!("缺少 {key}")))
}

/// Split the incoming cover ImageRef into the legacy URL string (older clients keep reading it)
/// and the full object the poster wall needs for native transforms.
fn cover_fields(value: Option<&Value>, allow_insecure_http: bool) -> (Option<String>, Option<Value>) {
    let Some(value) = value else { return (None, None); };
    let asset = match crate::model::resource(value.clone(), allow_insecure_http) {
        Ok(Value::String(url)) => json!({"url": url}),
        Ok(asset) => asset,
        Err(_) => return (None, None),
    };
    let url = asset.get("url").and_then(Value::as_str).map(String::from);
    if serde_json::to_vec(&asset).map(|bytes| bytes.len() > 8192).unwrap_or(true) {
        return (None, None);
    }
    (url, Some(asset))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRecord {
    pub id: String,
    pub plugin_id: String,
    pub media_id: String,
    pub episode_id: String,
    pub playlist_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub media_title: String,
    #[serde(default)]
    pub episode_label: String,
    #[serde(default)]
    pub episode_index: Option<u64>,
    #[serde(default)]
    pub poster: Option<String>,
    #[serde(default)]
    pub cover: Option<String>,
    /// Full cover ImageRef (URL plus optional headers/transform) for the poster wall.
    /// Kept beside the legacy `cover` URL so older clients can still read the record.
    #[serde(default)]
    pub cover_ref: Option<Value>,
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub stream_index: usize,
    #[serde(default)]
    pub server_id: Option<String>,
    #[serde(default)]
    pub resolver_id: Option<String>,
    #[serde(default)]
    pub resolver_host: Option<String>,
    #[serde(default)]
    pub resolver_stream_index: usize,
    #[serde(default)]
    pub resolver_servers: BTreeMap<String, String>,
    #[serde(default)]
    pub auto_quality: bool,
    pub status: String,
    pub done: usize,
    pub total: usize,
    pub bytes: u64,
    pub format: String,
    pub root: usize,
    pub kinds: BTreeMap<String, String>,
    #[serde(default)]
    pub content_types: BTreeMap<String, String>,
    pub error: Option<String>,
    pub created_at: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct Config { #[serde(default = "default_concurrency")] concurrency: usize }
fn default_concurrency() -> usize { 3 }
pub struct Downloads {
    root: PathBuf,
    records: Mutex<BTreeMap<String, DownloadRecord>>,
    work: Arc<tokio::sync::Semaphore>,
    concurrency: AtomicUsize,
    active: Mutex<HashSet<String>>,
}
impl Downloads {
    pub fn open(root: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&root)?;
        let path = root.join("downloads.json");
        let mut records: BTreeMap<String, DownloadRecord> = if path.exists() {
            serde_json::from_slice(&std::fs::read(&path)?).unwrap_or_default()
        } else {
            BTreeMap::new()
        };
        for record in records.values_mut() {
            if matches!(record.status.as_str(), "queued" | "downloading") {
                record.status = "failed".into();
                record.error = Some("下载被中断，可重新下载".into());
            }
        }
        let config: Config = std::fs::read(root.join("downloads-config.json")).ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        let concurrency = config.concurrency.clamp(1, 10);
        Ok(Self { root, records: Mutex::new(records), work: Arc::new(tokio::sync::Semaphore::new(concurrency)), concurrency: AtomicUsize::new(concurrency), active: Mutex::new(HashSet::new()) })
    }
    fn save(&self, records: &BTreeMap<String, DownloadRecord>) -> Result<()> {
        let bytes = serde_json::to_vec(records).map_err(|_| PluginError::internal("下载记录序列化失败"))?;
        crate::store::atomic_write(&self.root.join("downloads.json"), &bytes)?;
        Ok(())
    }
    pub fn list(&self) -> Vec<DownloadRecord> {
        let mut values: Vec<_> = self.records.lock().unwrap().values().cloned().collect();
        values.sort_by_key(|record| std::cmp::Reverse(record.created_at));
        values
    }
    pub(super) fn record(&self, id: &str) -> Option<DownloadRecord> { self.get(id) }
    fn get(&self, id: &str) -> Option<DownloadRecord> {
        self.records.lock().unwrap().get(id).cloned()
    }
    fn insert(&self, record: DownloadRecord) -> Result<()> {
        let mut records = self.records.lock().unwrap();
        records.insert(record.id.clone(), record);
        self.save(&records)
    }
    pub(super) fn update(&self, id: &str, change: impl FnOnce(&mut DownloadRecord)) -> Result<()> {
        let mut records = self.records.lock().unwrap();
        if let Some(record) = records.get_mut(id) { change(record); self.save(&records)?; }
        Ok(())
    }
    pub fn dir(&self, id: &str) -> PathBuf { self.root.join(id) }
    pub fn concurrency(&self) -> usize { self.concurrency.load(Ordering::Acquire) }
    pub fn set_concurrency(&self, value: usize) -> Result<usize> {
        let value = value.clamp(1, 10);
        let previous = self.concurrency.swap(value, Ordering::AcqRel);
        if value > previous { self.work.add_permits(value - previous); }
        let bytes = serde_json::to_vec(&Config { concurrency: value }).map_err(|_| PluginError::internal("下载配置序列化失败"))?;
        crate::store::atomic_write(&self.root.join("downloads-config.json"), &bytes)?;
        Ok(value)
    }
    pub(super) async fn wait_if_paused(&self, id: &str) -> bool {
        loop {
            let Some(record) = self.get(id) else { return false; };
            match record.status.as_str() {
                "paused" => tokio::time::sleep(Duration::from_millis(350)).await,
                "queued" | "downloading" => return true,
                _ => return false,
            }
        }
    }
    pub(super) fn remove(&self, id: &str) -> Result<()> {
        let mut records = self.records.lock().unwrap();
        if records.remove(id).is_some() {
            self.save(&records)?;
            let _ = std::fs::remove_dir_all(self.dir(id));
        }
        Ok(())
    }
}

impl PluginManager {
    pub async fn start_download(self: &Arc<Self>, p: Value) -> Result<Value> {
        let plugin_id = text(&p, "pluginId")?;
        let media_id = text(&p, "mediaId")?;
        let episode_id = text(&p, "episodeId")?;
        let meta = self.meta(plugin_id).await?;
        let (cover, cover_ref) = cover_fields(p.get("cover"), meta.allow_insecure_http);
        let record = DownloadRecord {
            id: uuid::Uuid::new_v4().to_string(),
            plugin_id: plugin_id.to_string(),
            media_id: media_id.to_string(),
            episode_id: episode_id.to_string(),
            playlist_id: p["playlistId"].as_str().map(String::from),
            title: p["title"].as_str().unwrap_or("未命名剧集").chars().take(200).collect(),
            media_title: p["mediaTitle"].as_str().unwrap_or("").chars().take(200).collect(),
            episode_label: p["episodeLabel"].as_str().unwrap_or("").chars().take(200).collect(),
            episode_index: p["episodeIndex"].as_u64(),
            poster: p["poster"].as_str().filter(|value| value.starts_with("data:image/") && value.len() <= 2 * 1024 * 1024).map(String::from),
            cover,
            cover_ref,
            quality: p["quality"].as_str().map(|value| value.chars().take(80).collect()),
            stream_index: p["streamIndex"].as_u64().unwrap_or(0) as usize,
            server_id: p["serverId"].as_str().filter(|value| !value.is_empty()).map(String::from),
            resolver_id: p["resolverId"].as_str().filter(|value| !value.is_empty()).map(String::from),
            resolver_host: p["resolverHost"].as_str().filter(|value| !value.is_empty()).map(String::from),
            resolver_stream_index: p["resolverStreamIndex"].as_u64().unwrap_or(0) as usize,
            resolver_servers: serde_json::from_value(p["resolverServers"].clone()).unwrap_or_default(),
            auto_quality: p["autoQuality"].as_bool().unwrap_or(false),
            status: "queued".into(), done: 0, total: 0, bytes: 0,
            format: "hls".into(), root: 0, kinds: BTreeMap::new(), content_types: BTreeMap::new(), error: None,
            created_at: crate::store::now(),
        };
        std::fs::create_dir_all(self.downloads.dir(&record.id))?;
        self.downloads.insert(record.clone())?;
        self.queue_download(record.id.clone());
        Ok(serde_json::to_value(record).unwrap())
    }
    fn queue_download(self: &Arc<Self>, id: String) {
        {
            let mut active = self.downloads.active.lock().unwrap();
            if !active.insert(id.clone()) { return; }
        }
        let manager = self.clone();
        let request_id = uuid::Uuid::new_v4().to_string();
        tokio::spawn(async move {
            let _permit = manager.downloads.work.clone().acquire_owned().await.ok();
            if !manager.downloads.wait_if_paused(&id).await { manager.downloads.active.lock().unwrap().remove(&id); return; }
            manager.downloads.update(&id, |record| { record.status = "downloading".into(); }).ok();
            let result = manager.perform_download(&id, request_id).await;
            let status = manager.downloads.get(&id).map(|record| record.status);
            if !matches!(status.as_deref(), Some("paused") | None) {
                match result {
                    Ok(()) => manager.downloads.update(&id, |record| { record.status = "done".into(); record.error = None; }).ok(),
                    Err(error) => manager.downloads.update(&id, |record| { record.status = "failed".into(); record.error = Some(error.message); }).ok(),
                };
            }
            manager.downloads.active.lock().unwrap().remove(&id);
        });
    }
    pub fn download_config(&self) -> Value { json!({"concurrency": self.downloads.concurrency()}) }
    pub fn set_download_concurrency(self: &Arc<Self>, value: usize) -> Result<Value> {
        Ok(json!({"concurrency": self.downloads.set_concurrency(value)?}))
    }
    pub fn pause_download(&self, id: &str) -> Result<()> {
        self.downloads.update(id, |record| { if matches!(record.status.as_str(), "queued" | "downloading") { record.status = "paused".into(); } })?;
        Ok(())
    }
    pub fn resume_download(self: &Arc<Self>, id: &str) -> Result<()> {
        let Some(record) = self.downloads.get(id) else { return Err(PluginError::new("NOT_FOUND", "下载不存在")); };
        if record.status != "paused" { return Ok(()); }
        self.downloads.update(id, |record| { record.status = "queued".into(); record.error = None; })?;
        self.queue_download(id.to_string());
        Ok(())
    }
    async fn perform_download(self: &Arc<Self>, id: &str, request_id: String) -> Result<()> {
        let record = self.downloads.get(id).ok_or_else(|| PluginError::new("NOT_FOUND", "下载记录不存在"))?;
        let codecs = self.media_capabilities.lock().unwrap().codecs.clone();
        let mut args = json!({
            "mediaId": record.media_id,
            "episodeId": record.episode_id,
            "reason": "play",
            "codecs": codecs,
        });
        if let Some(playlist) = &record.playlist_id { args["playlistId"] = json!(playlist); }
        if let Some(server) = &record.server_id { args["serverId"] = json!(server); }
        if record.auto_quality { args["autoQuality"] = json!(true); }
        let selection = PlaybackSelection {
            stream_index: record.stream_index,
            auto_quality: record.auto_quality,
            resolver_id: record.resolver_id.clone(),
            resolver_host: record.resolver_host.clone(),
            resolver_servers: record.resolver_servers.clone(),
            resolver_stream_index: record.resolver_stream_index,
        };
        let prepared = self.prepare_media_selected(&record.plugin_id, args, selection, request_id).await?;
        self.downloads.update(id, |record| { record.format = prepared.format.clone(); })?;
        let dir = self.downloads.dir(id);
        let result = self.export_media(&prepared, &dir, id).await;
        self.sessions.release(&prepared.session_id);
        let (root, total, bytes, kinds, content_types) = result?;
        self.downloads.update(id, |record| {
            record.root = root; record.total = total; record.done = total; record.bytes = bytes; record.kinds = kinds; record.content_types = content_types;
        })?;
        Ok(())
    }
    pub async fn download_play(self: &Arc<Self>, id: &str) -> Result<Value> {
        let record = self.downloads.get(id).ok_or_else(|| PluginError::new("NOT_FOUND", "下载不存在"))?;
        if record.status != "done" { return Err(PluginError::invalid("下载尚未完成")); }
        let base = crate::media::MediaSessions::start(self).await?;
        Ok(json!({
            "id": record.id.clone(),
            "url": format!("{base}/offline/{id}/{}", record.root),
            "format": record.format,
            "title": record.title,
            "pluginId": record.plugin_id,
        }))
    }
    pub fn downloads(&self) -> Value { json!(self.downloads.list()) }
    pub fn remove_download(&self, id: &str) -> Result<()> { self.downloads.remove(id) }
}
