// Run: deno test --allow-read tests/unit_test.ts
import {
  buildYtDlpArgs, describeFailure, encodeFrame, extractVideoId, FrameDecoder, parseRequest, ProgressTracker,
} from "../host/host.ts";
import { getVideoId } from "../extension/youtube.js";

const cases = JSON.parse(Deno.readTextFileSync(new URL("./url-cases.json", import.meta.url)));
function equal(actual: unknown, expected: unknown, note = "") {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== e) throw new Error(`${note} expected ${e}, got ${a}`);
}
function throws(fn: () => unknown, code: string) {
  try { fn(); } catch (e) { return equal((e as { code: string }).code, code); }
  throw new Error(`expected error ${code}`);
}

Deno.test("URLs: helper and extension accept and reject the same links", () => {
  for (const u of cases.valid) {
    equal(extractVideoId(u), "B8EJhKurar8", u);
    equal(getVideoId(u), "B8EJhKurar8", u);
  }
  for (const u of cases.invalid) {
    equal(extractVideoId(u), null, u);
    equal(getVideoId(u), null, u);
  }
  for (const u of [null, 5, {}, ["https://youtu.be/B8EJhKurar8"], "https://youtu.be/B8EJhKurar8?" + "a".repeat(3000)]) {
    equal(extractVideoId(u), null);
  }
});

Deno.test("requests: only known actions, fields and qualities", () => {
  const url = "https://youtu.be/B8EJhKurar8";
  equal(parseRequest({ action: "download", url, quality: "mp3" }), { action: "download", videoId: "B8EJhKurar8", quality: "mp3" });
  for (const bad of [null, [], "ping", 1, {}, { action: "exec" }, { action: "__proto__" }, { action: "ping", x: 1 },
    { action: "download", url, quality: "mp3", args: ["--exec"] }]) {
    throws(() => parseRequest(bad), "bad_request");
  }
  for (const quality of [undefined, "4k", "BEST", "constructor", ["best"]]) {
    throws(() => parseRequest({ action: "download", url, quality }), "bad_quality");
  }
});

Deno.test("framing: any chunking, multibyte text, several messages", () => {
  const a = encodeFrame({ t: "héllo 日本 🎬" }), b = encodeFrame({ n: 2 });
  equal([...a.slice(0, 4)], [a.length - 4, 0, 0, 0]);
  const all = new Uint8Array([...a, ...b]);
  for (let size = 1; size <= all.length; size++) {
    const d = new FrameDecoder();
    const out: string[] = [];
    for (let i = 0; i < all.length; i += size) {
      for (const f of d.push(all.slice(i, i + size))) out.push(new TextDecoder().decode(f));
    }
    equal(out.map((s) => JSON.parse(s)), [{ t: "héllo 日本 🎬" }, { n: 2 }]);
  }
  throws(() => new FrameDecoder().push(new Uint8Array([255, 255, 255, 255])), "bad_request");
});

Deno.test("yt-dlp arguments: URL is rebuilt and follows --", () => {
  const dirs = { bin: "C:\\a b", cache: "c", temp: "t", downloads: "d" };
  for (const q of ["best", "1080p", "720p", "mp3"] as const) {
    const args = buildYtDlpArgs("-_EJhKurar8", q, dirs);
    equal(args.slice(-2), ["--", "https://www.youtube.com/watch?v=-_EJhKurar8"]);
    for (const needed of ["--ignore-config", "--no-playlist", "--no-cookies", "--windows-filenames"]) {
      equal(args.includes(needed), true, needed);
    }
  }
  throws(() => buildYtDlpArgs("bad", "best", dirs), "bad_url");
});

Deno.test("progress: two streams become one rising bar", () => {
  const t = new ProgressTracker();
  t.setFormats({ requested_formats: [{ format_id: "v", filesize: 900 }, { format_id: "a", filesize_approx: 100 }] });
  equal(t.update("v", { status: "downloading", downloaded_bytes: 450, total_bytes: 900, speed: 50 }), { percent: 45, speed: 50, eta: 11 });
  equal(t.update("v", { status: "finished", downloaded_bytes: 900 }).percent, 90);
  equal(t.update("a", { status: "downloading", downloaded_bytes: 0, total_bytes: 100 }).percent, 90);
  equal(t.complete, false);
  equal(t.update("a", { status: "finished", downloaded_bytes: 100 }).percent, 100);
  equal(t.complete, true);
  equal(new ProgressTracker().update("x", { downloaded_bytes: 5 }), { percent: null, speed: null, eta: null });
});

Deno.test("failures become clear messages", () => {
  const E = "ERROR: [youtube] B8EJhKurar8: ";
  for (const [text, code] of [
    [E + "Private video. Sign in if you've been granted access to this video", "private"],
    [E + "Sign in to confirm your age. This video may be inappropriate for some users.", "age_restricted"],
    [E + "This video is DRM protected", "drm"],
    [E + "Join this channel to get access to members-only content", "members_only"],
    [E + "Sign in to confirm you’re not a bot", "blocked"],
    [E + "Unable to download API page: [Errno 11001] getaddrinfo failed", "no_internet"],
    ["ERROR: unable to write data: [Errno 28] No space left on device", "disk_full"],
    ["ERROR: Postprocessing: ffprobe and ffmpeg not found", "missing_tool"],
    ["ERROR: unable to download video data: HTTP Error 403: Forbidden", "outdated"],
    [E + "Requested format is not available", "outdated"],
    [E + "Video unavailable. This video has been removed by the uploader", "unavailable"],
    [E + "This video is unavailable", "unavailable"],
    ["WARNING: nsig extraction failed\n" + E + "Private video", "private"],
    ["ERROR: something new", "failed"],
  ]) equal(describeFailure(text).code, code, text);
});
