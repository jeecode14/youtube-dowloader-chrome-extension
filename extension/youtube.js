const HOSTS = ["www.youtube.com", "youtube.com", "m.youtube.com"];

/**
 * Returns the video ID if the link is a single YouTube video, otherwise null.
 * This only decides what the popup shows. The helper checks every link itself.
 */
export function getVideoId(raw) {
  if (typeof raw !== "string" || /[\s\\]/.test(raw) || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  let id;
  if (url.hostname === "youtu.be") {
    id = url.pathname.match(/^\/([^/]+)\/?$/)?.[1];
  } else if (HOSTS.includes(url.hostname)) {
    const ids = url.searchParams.getAll("v");
    id = url.pathname === "/watch"
      ? ids.length === 1 && ids[0]
      : url.pathname.match(/^\/shorts\/([^/]+)\/?$/)?.[1];
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}
