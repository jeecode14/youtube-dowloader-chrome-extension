// Talks to the real helper the way Chrome does: through run-host.bat, using
// length-prefixed messages on stdin/stdout.
//
//   deno run -A tests/protocol-test.ts <install folder> basic
//   deno run -A tests/protocol-test.ts <install folder> download <url> <quality>
//   deno run -A tests/protocol-test.ts <install folder> cancel <url> <quality> [percent|processing]
//   deno run -A tests/protocol-test.ts <install folder> close <url> <quality>
//   deno run -A tests/protocol-test.ts <install folder> error <url> <quality> <expected code>
//   deno run -A tests/protocol-test.ts <install folder> update
import { encodeFrame } from "../host/host.ts";

// deno-lint-ignore no-explicit-any
type Msg = any;
const [root, mode, url, quality, when = "5"] = Deno.args;
const started = Date.now();

class Host {
  child = new Deno.Command("cmd.exe", {
    args: ["/d", "/c", `""${root}\\host\\run-host.bat" chrome-extension://test/ --parent-window=0"`],
    windowsRawArguments: true, stdin: "piped", stdout: "piped", stderr: "inherit",
  }).spawn();
  writer = this.child.stdin.getWriter();
  #reader = this.child.stdout.getReader();
  #buf: number[] = [];
  send = (m: unknown) => this.writer.write(encodeFrame(m));
  raw = (b: Uint8Array) => this.writer.write(b);
  async next(): Promise<Msg> {
    for (;;) {
      if (this.#buf.length >= 4) {
        const n = new DataView(new Uint8Array(this.#buf.slice(0, 4)).buffer).getUint32(0, true);
        if (n > 1024 * 1024) throw new Error("stdout is not a valid protocol stream");
        if (this.#buf.length >= 4 + n) {
          return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(this.#buf.splice(0, 4 + n).slice(4))));
        }
      }
      const { value, done } = await this.#reader.read();
      if (done) {
        if (this.#buf.length) throw new Error("stray bytes on stdout");
        return null;
      }
      this.#buf.push(...value);
    }
  }
  async close() {
    await this.writer.close().catch(() => {});
    while (await this.next());
    return (await this.child.status).code;
  }
}
function check(ok: boolean, what: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) Deno.exitCode = 1;
}
const tempIsEmpty = () => {
  try { return [...Deno.readDirSync(`${root}\\temp`)].length === 0; } catch { return true; }
};
const host = new Host();

if (mode === "basic") {
  const expectError = async (send: () => unknown, code: string, what: string) => {
    send();
    const m = await host.next();
    check(m.type === "error" && m.code === code, `${what} -> ${code} (${m.message})`);
  };
  host.send({ action: "ping" });
  check((await host.next()).type === "pong", "ping -> pong");
  const frame = encodeFrame({ action: "ping" });
  for (const byte of frame) await host.raw(new Uint8Array([byte]));
  check((await host.next()).type === "pong", "ping sent one byte at a time");
  await host.raw(new Uint8Array([...frame, ...frame]));
  check((await host.next()).type === "pong" && (await host.next()).type === "pong", "two messages in one write");
  await expectError(() => host.raw(new Uint8Array([3, 0, 0, 0, 123, 255, 125])), "bad_request", "invalid UTF-8/JSON");
  await expectError(() => host.send({ action: "run", cmd: "calc" }), "bad_request", "unknown action");
  await expectError(() => host.send({ action: "cancel" }), "nothing_to_cancel", "cancel while idle");
  await expectError(() => host.send({ action: "download", url: "https://evil.test/watch?v=B8EJhKurar8", quality: "best" }), "bad_url", "foreign host");
  await expectError(() => host.send({ action: "download", url: "https://youtu.be/B8EJhKurar8", quality: "8k" }), "bad_quality", "unknown quality");
  host.send({ action: "ping" });
  check((await host.next()).type === "pong", "still alive after bad messages");
  await expectError(() => host.raw(new Uint8Array([255, 255, 255, 127])), "bad_request", "oversized length");
  check((await host.next()) === null, "helper exits after a broken stream");
} else if (mode === "update") {
  host.send({ action: "updateYtDlp" });
  const m = await host.next();
  check(m.type === "updated", JSON.stringify(m));
  await host.close();
} else {
  host.send({ action: "download", url, quality });
  let m: Msg, progress = 0, last = -1, rising = true, acted = false;
  const stages: string[] = [];
  while ((m = await host.next())) {
    if (m.type === "started") {
      host.send({ action: "download", url, quality });
      const busy = await host.next();
      check(busy.code === "busy", "second download refused while one runs");
      continue;
    }
    if (m.type !== "progress") break;
    progress++;
    if (stages.at(-1) !== m.stage) stages.push(m.stage);
    if (m.percent !== null) { rising &&= m.percent >= last; last = m.percent; }
    const reached = when === "processing" ? m.stage === "processing" : m.percent >= Number(when);
    if ((mode === "cancel" || mode === "close") && reached && !acted) {
      acted = true;
      if (when === "processing") {
        // Wait until FFmpeg is really running, so the whole tree is tested.
        const ffmpegRuns = async () => {
          const out = await new Deno.Command("tasklist.exe", {
            args: ["/FI", "IMAGENAME eq ffmpeg.exe", "/FO", "CSV", "/NH"],
          }).output();
          return new TextDecoder().decode(out.stdout).includes("ffmpeg.exe");
        };
        let running = false;
        for (let i = 0; i < 40 && !(running = await ffmpegRuns()); i++) await new Promise((r) => setTimeout(r, 50));
        check(running, "FFmpeg was running when cancelled");
      }
      console.log(`      at ${m.percent}% (${m.stage}), ${mode}`);
      if (mode === "cancel") host.send({ action: "cancel" });
      else break;
    }
  }
  if (mode === "download") {
    check(m?.type === "done", JSON.stringify(m));
    check(rising && progress > 0, `progress rises steadily (${progress} updates, last ${last}%)`);
    check(stages.join() === "downloading,processing", `stages in order: ${stages.join(" -> ")}`);
  } else if (mode === "cancel") {
    check(m?.type === "cancelled", JSON.stringify(m));
  } else if (mode === "error") {
    check(m?.type === "error" && m.code === when, `${m?.code}: ${m?.message}`);
  }
  const code = await host.close();
  check(code === 0, `helper exits cleanly (${code})`);
  check(tempIsEmpty(), "no partial files left");
}
console.log(`      ${((Date.now() - started) / 1000).toFixed(1)}s`);
Deno.exit(Deno.exitCode);
