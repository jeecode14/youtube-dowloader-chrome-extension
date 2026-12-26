import { getVideoId } from "./youtube.js";

const $ = (id) => document.getElementById(id);
const QUALITY_NAMES = { best: "Best / 4K", "1080p": "1080p", "720p": "720p", mp3: "MP3" };
const HEADINGS = {
  starting: "Getting video details…",
  downloading: "Downloading",
  processing: "Finishing the file…",
  cancelling: "Cancelling…",
  updating: "Updating yt-dlp…",
  done: "Download complete",
  cancelled: "Download cancelled",
  updated: "yt-dlp is up to date",
  error: "Something went wrong",
};
const ACTIVE = ["starting", "downloading", "processing", "cancelling", "updating"];

let tab = null;

function send(type, extra) {
  return chrome.runtime.sendMessage({ type, ...extra });
}

function formatSpeed(bytes) {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB/s` : `${Math.round(bytes / 1e3)} KB/s`;
}

function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  const s = String(seconds % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

function describe(job) {
  switch (job.phase) {
    case "downloading":
      return [
        typeof job.percent === "number" && `${job.percent.toFixed(1)}%`,
        job.speed && formatSpeed(job.speed),
        typeof job.eta === "number" && `${formatTime(job.eta)} left`,
      ].filter(Boolean).join("  ·  ");
    case "processing":
      return "Almost done. Large videos can take a minute.";
    case "done":
      return `Saved as ${QUALITY_NAMES[job.quality]} in your Downloads\\YouTube folder.`;
    case "updated":
      return `Version ${job.version}`;
    case "error":
      return job.message;
    default:
      return "";
  }
}

function render(job) {
  const active = ACTIVE.includes(job.phase);
  const updating = job.phase === "updating";
  $("job").hidden = job.phase === "idle";
  $("job").className = job.phase;
  $("job-status").textContent = HEADINGS[job.phase] ?? "";
  $("job-title").textContent = job.title ?? "";
  $("job-detail").textContent = describe(job);
  $("bar").hidden = !active;
  if (job.phase === "downloading" && typeof job.percent === "number") $("bar").value = job.percent;
  else $("bar").removeAttribute("value"); // shows a moving bar

  $("dismiss").hidden = active;
  $("cancel").hidden = !active || updating;
  $("cancel").disabled = job.phase === "cancelling";
  $("open").hidden = job.phase !== "done";
  $("update").hidden = !(job.phase === "error" && ["outdated", "failed"].includes(job.code));
  $("download").disabled = active;
  $("download").textContent = !active ? "Download" : updating ? "Updating…" : "Download in progress";
}

async function showVideo() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const id = getVideoId(tab?.url);
  $("empty").hidden = Boolean(id);
  $("video").hidden = !id;
  if (!id) return;
  // "(3) Some title - YouTube" -> "Some title"
  tab.cleanTitle = (tab.title ?? "").replace(/^\(\d+\+?\)\s*/, "").replace(/\s+-\s+YouTube$/, "") || "YouTube video";
  $("title").textContent = tab.cleanTitle;
  $("thumb").src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
}

async function restoreQuality() {
  const { quality } = await chrome.storage.local.get("quality");
  const saved = Object.hasOwn(QUALITY_NAMES, quality) ? quality : "1080p";
  document.querySelector(`input[value="${saved}"]`).checked = true;
}

$("thumb").addEventListener("error", () => $("thumb").hidden = true);
document.querySelector("fieldset").addEventListener("change", (e) => {
  chrome.storage.local.set({ quality: e.target.value });
});
$("download").addEventListener("click", () => {
  const quality = document.querySelector("input[name=quality]:checked").value;
  send("download", { url: tab.url, title: tab.cleanTitle, quality });
});
$("cancel").addEventListener("click", () => send("cancel"));
$("open").addEventListener("click", () => send("openFolder"));
$("update").addEventListener("click", () => send("update"));
$("dismiss").addEventListener("click", () => send("dismiss"));

chrome.storage.session.onChanged.addListener(({ job }) => job?.newValue && render(job.newValue));
await Promise.all([showVideo(), restoreQuality()]);
render(await send("getState"));
