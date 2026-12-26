// Owns the connection to the local helper. An open native messaging port keeps
// this worker alive, so a download carries on after the popup is closed.
//
// The popup never talks to the helper. It sends commands here and draws
// whatever is in chrome.storage.session under "job".
import { getVideoId } from "./youtube.js";

const HOST = "com.ytdownloader.host";
const ACTIVE = ["starting", "downloading", "processing", "cancelling", "updating"];

let port = null;
let job = null; // null until loaded from storage
const loaded = chrome.storage.session.get("job").then((stored) => {
  job = stored.job ?? { phase: "idle" };
  // The worker was restarted, so whatever it was doing is over.
  if (ACTIVE.includes(job.phase)) {
    setJob({ ...job, phase: "error", code: "interrupted", message: "The download was interrupted. Please try again." });
  }
});

const isActive = () => ACTIVE.includes(job.phase);

function setJob(next) {
  job = next;
  chrome.storage.session.set({ job });
  const downloading = job.phase === "downloading" && typeof job.percent === "number";
  chrome.action.setBadgeBackgroundColor({ color: "#6d5cf6" });
  chrome.action.setBadgeText({ text: downloading ? `${Math.floor(job.percent)}%` : "" });
}

function connect() {
  if (port) return port;
  const opened = chrome.runtime.connectNative(HOST);
  port = opened;
  opened.onMessage.addListener((message) => onHostMessage(message));
  opened.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message ?? "";
    if (port !== opened) return;
    port = null;
    setJob({ ...job, phase: "error", ...explainDisconnect(reason) });
  });
  return opened;
}

/** Lets the helper exit once there is nothing left for it to do. */
function disconnect() {
  const closing = port;
  port = null;
  closing?.disconnect();
}

function explainDisconnect(reason) {
  if (/not found/i.test(reason)) {
    return { code: "not_installed", message: "The helper isn't installed yet. Run install.ps1, then try again." };
  }
  if (/forbidden/i.test(reason)) {
    return { code: "forbidden", message: "The helper doesn't recognise this extension. Run install.ps1 again, then reload the extension." };
  }
  return { code: "helper_stopped", message: "The helper stopped unexpectedly. Try again, or run install.ps1 again." };
}

function onHostMessage(message) {
  switch (message.type) {
    case "progress":
      if (job.phase === "cancelling") return;
      setJob({
        ...job,
        phase: message.stage,
        title: message.title || job.title,
        percent: message.percent,
        speed: message.speed,
        eta: message.eta,
      });
      return;
    case "done":
      setJob({ ...job, phase: "done", title: message.title || job.title, file: message.file });
      return disconnect();
    case "cancelled":
      setJob({ ...job, phase: "cancelled" });
      return disconnect();
    case "updated":
      setJob({ phase: "updated", version: message.version });
      return disconnect();
    case "folderOpened":
      if (!isActive()) disconnect();
      return;
    case "error":
      // Cancelling can lose a race with the download finishing by itself.
      if (message.code === "nothing_to_cancel") return;
      setJob({ ...job, phase: "error", code: message.code, message: message.message });
      return disconnect();
  }
}

function handleCommand(command) {
  switch (command.type) {
    case "download": {
      if (isActive()) return;
      const videoId = getVideoId(command.url);
      if (!videoId) return;
      setJob({ phase: "starting", videoId, title: command.title, quality: command.quality });
      connect().postMessage({ action: "download", url: command.url, quality: command.quality });
      return;
    }
    case "cancel":
      if (!isActive() || !port) return;
      setJob({ ...job, phase: "cancelling" });
      port.postMessage({ action: "cancel" });
      return;
    case "openFolder":
      connect().postMessage({ action: "openFolder" });
      return;
    case "update":
      if (isActive()) return;
      setJob({ phase: "updating" });
      connect().postMessage({ action: "updateYtDlp" });
      return;
    case "dismiss":
      if (!isActive()) setJob({ phase: "idle" });
  }
}

chrome.runtime.onMessage.addListener((command, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  loaded.then(() => {
    handleCommand(command);
    reply(job);
  });
  return true; // reply is sent later
});
