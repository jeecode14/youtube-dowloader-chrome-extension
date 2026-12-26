// Native messaging helper for the YT Downloader extension.
//
// Chrome talks to this process over stdin/stdout. Each message is a 4-byte
// little-endian length followed by that many bytes of UTF-8 JSON. Nothing else
// may ever be written to stdout, so all diagnostics go to logs\host.log.

export type Quality = "best" | "1080p" | "720p" | "mp3";
export type Request =
  | { action: "ping" | "cancel" | "openFolder" | "updateYtDlp" }
  | { action: "download"; videoId: string; quality: Quality };

const VERSION = "1.0.0";
const QUALITIES: readonly string[] = ["best", "1080p", "720p", "mp3"];
const YOUTUBE_HOSTS = ["www.youtube.com", "youtube.com", "m.youtube.com"];
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MAX_INCOMING_BYTES = 64 * 1024; // real requests are a few hundred bytes
const MAX_OUTGOING_BYTES = 1024 * 1024; // Chrome's limit

export class AppError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

// ---------------------------------------------------------------- validation

/** Returns the video ID, or null if this is not a single-video YouTube link. */
export function extractVideoId(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  // The URL parser silently repairs these, so refuse them up front.
  if (/[\s\\\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    return null;
  }
  let id: string | undefined;
  if (url.hostname === "youtu.be") {
    id = url.pathname.match(/^\/([^/]+)\/?$/)?.[1];
  } else if (YOUTUBE_HOSTS.includes(url.hostname)) {
    if (url.pathname === "/watch") {
      const ids = url.searchParams.getAll("v");
      if (ids.length === 1) id = ids[0];
    } else {
      id = url.pathname.match(/^\/shorts\/([^/]+)\/?$/)?.[1];
    }
  }
  return id && VIDEO_ID.test(id) ? id : null;
}

export function parseRequest(value: unknown): Request {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("bad_request", "The helper received an invalid message.");
  }
  const message = value as Record<string, unknown>;
  const allowKeys = (...keys: string[]) => {
    if (Object.keys(message).some((k) => !keys.includes(k))) {
      throw new AppError("bad_request", "The message has unexpected fields.");
    }
  };
  switch (message.action) {
    case "ping":
    case "cancel":
    case "openFolder":
    case "updateYtDlp":
      allowKeys("action");
      return { action: message.action };
    case "download": {
      allowKeys("action", "url", "quality");
      const { quality } = message;
      if (typeof quality !== "string" || !QUALITIES.includes(quality)) {
        throw new AppError("bad_quality", "That quality choice is not supported.");
      }
      const videoId = extractVideoId(message.url);
      if (!videoId) {
        throw new AppError("bad_url", "That is not a YouTube video link.");
      }
      return { action: "download", videoId, quality: quality as Quality };
    }
    default:
      throw new AppError("bad_request", "The helper received an unknown action.");
  }
}

// ------------------------------------------------------------------- framing

/** Splits a byte stream into message bodies, whatever the chunk boundaries. */
export class FrameDecoder {
  #buffer = new Uint8Array(0);

  push(chunk: Uint8Array): Uint8Array[] {
    const joined = new Uint8Array(this.#buffer.length + chunk.length);
    joined.set(this.#buffer);
    joined.set(chunk, this.#buffer.length);
    this.#buffer = joined;

    const frames: Uint8Array[] = [];
    while (this.#buffer.length >= 4) {
      const size = new DataView(this.#buffer.buffer, this.#buffer.byteOffset)
        .getUint32(0, true);
      if (size > MAX_INCOMING_BYTES) {
        throw new AppError("bad_request", "The message is too large.");
      }
      if (this.#buffer.length < 4 + size) break;
      frames.push(this.#buffer.slice(4, 4 + size));
      this.#buffer = this.#buffer.subarray(4 + size);
    }
    return frames;
  }
}

export function encodeFrame(message: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(message));
  if (body.length > MAX_OUTGOING_BYTES) throw new Error("Outgoing message too large");
  const frame = new Uint8Array(4 + body.length);
  new DataView(frame.buffer).setUint32(0, body.length, true);
  frame.set(body, 4);
  return frame;
}

// -------------------------------------------------------------------- yt-dlp

const FORMAT_ARGS: Record<Quality, string[]> = {
  best: ["-f", "bv*+ba/b", "--merge-output-format", "mp4/mkv"],
  // "res" is the smaller side of the picture, so vertical Shorts work too.
  "1080p": videoArgs(1080),
  "720p": videoArgs(720),
  mp3: [
    ...["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"],
    ...["--embed-metadata", "--embed-thumbnail", "--convert-thumbnails", "jpg"],
  ],
};

function videoArgs(resolution: number): string[] {
  return [
    ...["-f", "bv*+ba/b", "-S", `res:${resolution},vcodec:h264,lang,acodec:aac`],
    ...["--merge-output-format", "mp4", "--remux-video", "mp4"],
  ];
}

const FILE_LABEL: Record<Quality, string> = {
  best: "Best",
  "1080p": "1080p",
  "720p": "720p",
  mp3: "MP3",
};

export function buildYtDlpArgs(
  videoId: string,
  quality: Quality,
  dirs: { bin: string; cache: string; temp: string; downloads: string },
): string[] {
  if (!VIDEO_ID.test(videoId)) throw new AppError("bad_url", "Invalid video ID.");
  return [
    ...["--ignore-config", "--no-plugin-dirs", "--no-cookies", "--no-cookies-from-browser"],
    ...["--no-js-runtimes", "--js-runtimes", `deno:${dirs.bin}\\deno.exe`],
    ...["--ffmpeg-location", dirs.bin, "--cache-dir", dirs.cache],
    ...["--no-playlist", "--match-filters", "!is_live & live_status!=?is_upcoming"],
    ...["--encoding", "utf-8", "--color", "never", "--no-mtime"],
    ...["--windows-filenames", "-P", `home:${dirs.downloads}`, "-P", `temp:${dirs.temp}`],
    ...["-o", `%(title).120B [%(id)s] ${FILE_LABEL[quality]}.%(ext)s`],
    ...["--no-simulate", "--newline", "--progress", "--progress-delta", "0.25"],
    ...["--print", "before_dl:@@INFO %(.{title,format_id,filesize,filesize_approx,requested_formats})j"],
    ...["--print", "after_move:@@FILE %(filepath)j"],
    "--progress-template",
    "download:@@PROGRESS %(info.format_id)j %(progress.{status,downloaded_bytes,total_bytes,total_bytes_estimate,speed})j",
    ...FORMAT_ARGS[quality],
    "--",
    `https://www.youtube.com/watch?v=${videoId}`,
  ];
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Video and audio arrive as separate files. This combines them so the user
 * sees one bar going from 0 to 100 instead of two.
 */
export class ProgressTracker {
  #parts = new Map<string, { done: number; total: number | null }>();
  #highest = 0;
  #finished = new Set<string>();

  get complete(): boolean {
    return this.#parts.size > 0 && [...this.#parts.keys()].every((id) => this.#finished.has(id));
  }

  setFormats(info: Record<string, unknown>) {
    const list = Array.isArray(info.requested_formats) ? info.requested_formats : [info];
    for (const f of list) {
      this.#parts.set(String(f.format_id), {
        done: 0,
        total: num(f.filesize) ?? num(f.filesize_approx),
      });
    }
  }

  update(formatId: string, p: Record<string, unknown>) {
    const old = this.#parts.get(formatId);
    const done = num(p.downloaded_bytes) ?? old?.done ?? 0;
    const total = p.status === "finished"
      ? done
      : num(p.total_bytes) ?? num(p.total_bytes_estimate) ?? old?.total ?? null;
    this.#parts.set(formatId, { done, total });
    if (p.status === "finished") this.#finished.add(formatId);

    const parts = [...this.#parts.values()];
    const speed = num(p.speed);
    if (parts.some((x) => x.total === null)) return { percent: null, speed, eta: null };
    const sumTotal = parts.reduce((n, x) => n + x.total!, 0);
    const sumDone = parts.reduce((n, x) => n + x.done, 0);
    if (sumTotal > 0) {
      this.#highest = Math.max(this.#highest, Math.min(100, sumDone / sumTotal * 100));
    }
    return {
      percent: Math.round(this.#highest * 10) / 10,
      speed,
      eta: speed ? Math.round(Math.max(0, sumTotal - sumDone) / speed) : null,
    };
  }
}

// Order matters: specific causes come before the general ones.
const FAILURES: [RegExp, string, string][] = [
  [/private video|video is private/i, "private", "This video is private, so it can't be downloaded."],
  [
    /confirm your age|age[- ]restricted|inappropriate for some users/i,
    "age_restricted",
    "This video is age-restricted. It needs a signed-in account, which this tool does not use.",
  ],
  [/\bDRM\b/, "drm", "This video is protected by DRM and can't be downloaded."],
  [
    /members[- ]only|join this channel|available to this channel's members|requires payment|purchase/i,
    "members_only",
    "This video is only for channel members or buyers.",
  ],
  [
    /not a bot|too many requests|HTTP Error 429|rate-limited/i,
    "blocked",
    "YouTube is temporarily limiting downloads from your connection. Wait a while, then try again.",
  ],
  [
    /getaddrinfo|name resolution|resolve host|network is unreachable|WinError 100(51|60|61|65)|connection (refused|reset|aborted)|timed out|NewConnectionError|failed to establish/i,
    "no_internet",
    "Can't reach YouTube. Check your internet connection and try again.",
  ],
  [/no space left|Errno 28|WinError 112/i, "disk_full", "Your disk is full. Free some space and try again."],
  [
    /Permission denied|WinError 5\b|WinError 32\b/i,
    "file_locked",
    "Windows blocked saving the file. Close any program using it and try again.",
  ],
  [
    /ffmpeg.*not found|ffprobe.*not found|ffmpeg is not installed|No supported JavaScript runtime/i,
    "missing_tool",
    "A required tool is missing. Run install.ps1 again.",
  ],
  [
    /not available in your country|blocked it in your country|geo.?restrict/i,
    "geo_blocked",
    "This video is not available in your country.",
  ],
  [
    /live event will begin|premieres in|live stream recording is not available/i,
    "live",
    "Live and upcoming videos can't be downloaded. Try again after the stream ends.",
  ],
  [
    /signature|nsig|n challenge|unable to extract|HTTP Error 403|Requested format is not available|report this issue|only images are available/i,
    "outdated",
    "YouTube refused the download. yt-dlp is probably out of date. Click \"Update yt-dlp\" and try again.",
  ],
  [
    /video (is )?unavailable|video is (not|no longer) available|has been removed|account.*terminated/i,
    "unavailable",
    "This video is unavailable. It may have been removed.",
  ],
];

export function describeFailure(stderr: string): AppError {
  // Warnings mention scary things even when they are not what stopped yt-dlp.
  const errors = stderr.split(/\r?\n/).filter((l) => l.startsWith("ERROR:")).join("\n");
  const text = errors || stderr;
  for (const [pattern, code, message] of FAILURES) {
    if (pattern.test(text)) return new AppError(code, message);
  }
  return new AppError("failed", "The download failed. Details are in the helper's log file.");
}

// ---------------------------------------------------------------------- host

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (l: string) => void) {
  let rest = "";
  for await (const text of stream.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + text).split(/\r?\n/);
    rest = lines.pop()!;
    lines.forEach(onLine);
  }
  if (rest) onLine(rest);
}

function runHost() {
  const root = Deno.env.get("YTD_ROOT")!;
  const system32 = `${Deno.env.get("SystemRoot")}\\System32`;
  const bin = `${root}\\bin`;
  const ytDlp = `${bin}\\yt-dlp.exe`;
  const tempRoot = `${root}\\temp`;
  const logFile = `${root}\\logs\\host.log`;

  function log(text: string) {
    try {
      Deno.mkdirSync(`${root}\\logs`, { recursive: true });
      try {
        if (Deno.statSync(logFile).size > 1024 * 1024) {
          Deno.renameSync(logFile, `${logFile}.old`);
        }
      } catch { /* no log yet */ }
      Deno.writeTextFileSync(logFile, `${new Date().toISOString()} ${text}\n`, { append: true });
    } catch { /* logging must never break a download */ }
  }

  function send(message: Record<string, unknown>) {
    const frame = encodeFrame(message);
    try {
      for (let sent = 0; sent < frame.length;) {
        sent += Deno.stdout.writeSync(frame.subarray(sent));
      }
    } catch (e) {
      log(`Could not write to Chrome: ${e}`); // Chrome has gone; stdin will end too
    }
  }

  function sendError(action: string, error: unknown) {
    log(`${action} failed: ${error instanceof Error ? error.stack ?? error.message : error}`);
    const known = error instanceof AppError
      ? error
      : new AppError("failed", "Something went wrong in the helper. Details are in its log file.");
    send({ type: "error", action, code: known.code, message: known.message });
  }

  function requireTools(...names: string[]) {
    for (const name of names) {
      try {
        Deno.statSync(`${bin}\\${name}`);
      } catch {
        throw new AppError("missing_tool", `${name} is missing. Run install.ps1 again.`);
      }
    }
  }

  function downloadDir(): string {
    try {
      const dir = JSON.parse(Deno.readTextFileSync(`${root}\\host\\config.json`)).downloadDir;
      if (typeof dir === "string" && /^([A-Za-z]:\\|\\\\)/.test(dir)) return dir;
    } catch { /* reported below */ }
    throw new AppError("missing_tool", "The helper's settings are missing. Run install.ps1 again.");
  }

  let job: { child: Deno.ChildProcess; cancelled: boolean; finished: Promise<void> } | null = null;
  let updating = false;

  async function killTree(pid: number) {
    const { code } = await new Deno.Command(`${system32}\\taskkill.exe`, {
      args: ["/PID", String(pid), "/T", "/F"],
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).output();
    log(`taskkill for ${pid} exited with ${code}`);
  }

  async function removeTemp(dir: string) {
    // Windows can hold files for a moment after their process is killed.
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        await Deno.remove(dir, { recursive: true });
        return;
      } catch (e) {
        if (e instanceof Deno.errors.NotFound) return;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    log(`Could not remove ${dir}`);
  }

  function removeStaleTemp() {
    // Another Chrome profile may be downloading, so only touch old leftovers.
    try {
      for (const entry of Deno.readDirSync(tempRoot)) {
        const path = `${tempRoot}\\${entry.name}`;
        const age = Date.now() - (Deno.statSync(path).mtime?.getTime() ?? Date.now());
        if (age > 2 * 24 * 3600 * 1000) Deno.removeSync(path, { recursive: true });
      }
    } catch { /* nothing to clean */ }
  }

  function startDownload(videoId: string, quality: Quality) {
    if (job) throw new AppError("busy", "A download is already running.");
    if (updating) throw new AppError("busy", "yt-dlp is being updated. Try again in a moment.");
    requireTools("yt-dlp.exe", "ffmpeg.exe", "ffprobe.exe", "deno.exe");
    const temp = `${tempRoot}\\${crypto.randomUUID().slice(0, 8)}`;
    const downloads = downloadDir();
    Deno.mkdirSync(temp, { recursive: true });

    const args = buildYtDlpArgs(videoId, quality, {
      bin,
      downloads,
      temp,
      cache: `${root}\\cache`,
    });
    log(`Downloading ${videoId} as ${quality}`);
    const child = new Deno.Command(ytDlp, {
      args,
      cwd: root,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const current = { child, cancelled: false, finished: Promise.resolve() };
    job = current;
    send({ type: "started", videoId, quality });
    current.finished = superviseDownload(current, videoId, temp);
  }

  async function superviseDownload(
    current: { child: Deno.ChildProcess; cancelled: boolean },
    videoId: string,
    temp: string,
  ) {
    const tracker = new ProgressTracker();
    let title = "";
    let file = "";
    let stderr = "";

    const onLine = (line: string) => {
      if (current.cancelled) return;
      if (line.startsWith("@@INFO ")) {
        const info = JSON.parse(line.slice(7));
        title = String(info.title ?? "");
        tracker.setFormats(info);
        send({ type: "progress", stage: "downloading", videoId, title, percent: 0, speed: null, eta: null });
      } else if (line.startsWith("@@PROGRESS ")) {
        const [, id, json] = line.match(/^@@PROGRESS "([^"]*)" (.*)$/) ?? [];
        if (!json) return;
        const progress = tracker.update(id, JSON.parse(json));
        // Once every stream is here, only merging or converting is left.
        const stage = tracker.complete ? "processing" : "downloading";
        send({ type: "progress", stage, videoId, title, ...progress });
      } else if (line.startsWith("@@FILE ")) {
        file = JSON.parse(line.slice(7));
      } else if (line) {
        log(`yt-dlp: ${line}`);
      }
    };

    let result: Record<string, unknown> | null = null;
    let failure: unknown = null;
    try {
      await Promise.all([
        readLines(current.child.stdout, onLine),
        readLines(current.child.stderr, (line) => {
          if (line) log(`yt-dlp: ${line}`);
          stderr = (stderr + line + "\n").slice(-20000);
        }),
      ]);
      const { code } = await current.child.status;
      if (current.cancelled) {
        result = { type: "cancelled", videoId };
      } else if (code !== 0) {
        failure = describeFailure(stderr);
      } else if (!file) {
        // yt-dlp exits cleanly without a file when --match-filters skips a video.
        failure = new AppError(
          "live",
          "Live and upcoming videos can't be downloaded. Try again after the stream ends.",
        );
      } else {
        result = { type: "done", videoId, title, file: file.split("\\").pop() };
      }
    } catch (e) {
      failure = e;
      await killTree(current.child.pid);
    }
    await removeTemp(temp);
    job = null; // before replying, so a new download can start straight away
    if (failure) sendError("download", failure);
    else {
      log(`Finished ${videoId}: ${result!.type}`);
      send(result!);
    }
  }

  async function cancel() {
    if (!job) throw new AppError("nothing_to_cancel", "No download is running.");
    if (job.cancelled) return;
    job.cancelled = true;
    await killTree(job.child.pid);
  }

  function openFolder() {
    // Explorer returns a non-zero code even on success, so it is not checked.
    new Deno.Command(`${Deno.env.get("SystemRoot")}\\explorer.exe`, {
      args: [downloadDir()],
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn().unref();
    send({ type: "folderOpened" });
  }

  async function updateYtDlp() {
    if (job) throw new AppError("busy", "Wait for the download to finish before updating.");
    if (updating) throw new AppError("busy", "yt-dlp is already being updated.");
    requireTools("yt-dlp.exe");
    updating = true;
    try {
      const run = async (...args: string[]) => {
        const out = await new Deno.Command(ytDlp, {
          args: ["--ignore-config", "--no-plugin-dirs", "--encoding", "utf-8", ...args],
          cwd: root,
          stdin: "null",
          signal: AbortSignal.timeout(5 * 60 * 1000),
        }).output();
        const decode = (b: Uint8Array) => new TextDecoder().decode(b).trim();
        return { ok: out.success, stdout: decode(out.stdout), stderr: decode(out.stderr) };
      };
      const update = await run("--update-to", "stable");
      log(`Update: ${update.stdout} ${update.stderr}`);
      if (!update.ok) {
        const reason = describeFailure(update.stderr);
        throw reason.code === "no_internet"
          ? new AppError("no_internet", "Can't reach the update server. Check your internet connection.")
          : new AppError("update_failed", "yt-dlp could not be updated. Try again later, or run install.ps1 -UpdateTools.");
      }
      send({ type: "updated", version: (await run("--version")).stdout });
    } finally {
      updating = false;
    }
  }

  async function handle(body: Uint8Array) {
    let action = "unknown";
    try {
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      } catch {
        throw new AppError("bad_request", "The helper received a message that is not valid JSON.");
      }
      const request = parseRequest(value);
      action = request.action;
      switch (request.action) {
        case "ping":
          return send({ type: "pong", version: VERSION });
        case "download":
          return startDownload(request.videoId, request.quality);
        case "cancel":
          return await cancel();
        case "openFolder":
          return openFolder();
        case "updateYtDlp":
          return await updateYtDlp();
      }
    } catch (e) {
      sendError(action, e);
    }
  }

  async function main() {
    log(`Helper ${VERSION} started`);
    removeStaleTemp();
    const decoder = new FrameDecoder();
    try {
      for await (const chunk of Deno.stdin.readable) {
        // Not awaited: "cancel" must be handled while other work is running.
        for (const frame of decoder.push(chunk)) handle(frame);
      }
    } catch (e) {
      sendError("unknown", e); // a broken length prefix cannot be recovered from
    }
    // Chrome closed the connection, so stop any download it was running.
    if (job) {
      const { finished } = job;
      if (!job.cancelled) await cancel();
      await finished;
    }
    log("Helper stopped");
    Deno.exit(0);
  }

  main();
}

if (import.meta.main) runHost();
