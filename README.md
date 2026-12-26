# YT Downloader (personal use)

A Chrome extension for Windows 10 and 11 that saves YouTube videos to your PC. Use it only for videos you own or have permission to download.

Everything runs on your own computer. The extension passes the video link to a small helper program, and the helper uses yt-dlp and FFmpeg to download it. There are no third-party download sites and no tracking.

## Set up

You need Google Chrome, an internet connection and about 500 MB of free space. You do not need administrator rights.

**Step 1. Keep this folder somewhere permanent.** Chrome loads the extension from here, so don't move or delete the folder afterwards.

**Step 2. Install the helper.**

1. Open this folder in File Explorer.
2. Click the address bar, type `powershell` and press Enter. A blue window opens.
3. Paste this line and press Enter:

   ```
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```

4. Wait for **The helper is installed**. It downloads about 276 MB, so this can take a few minutes.

Windows normally blocks scripts like this one. The line above allows it this one time and does not change your settings.

**Step 3. Add the extension to Chrome.**

1. Type `chrome://extensions` in Chrome's address bar and press Enter.
2. Turn on **Developer mode** in the top right corner.
3. Click **Load unpacked** and choose the `extension` folder inside this folder.
4. Click the puzzle-piece icon in Chrome's toolbar, then the pin next to **YT Downloader (Personal)**, so the button stays visible.

## Download a video

1. Open a YouTube video or Short.
2. Click the YT Downloader button.
3. Choose a quality and click **Download**.
4. When it finishes, click **Open folder**.

Your files are in the **YouTube** folder inside your **Downloads** folder.

| Quality | What you get |
|---|---|
| Best / 4K | The highest quality available, usually an MKV file. If it won't play, use [VLC](https://www.videolan.org/). |
| 1080p, 720p | An MP4 that works in most video editors. If the video isn't available in that size, you get the closest one. |
| MP3 | Sound only, with the video's picture as cover art. |

Good to know:

- You can close the popup and the download carries on. **Closing Chrome completely cancels it.**
- One video downloads at a time. Playlists are never downloaded, only the video you are watching.
- Private, age-restricted, members-only, DRM-protected and live videos can't be downloaded.

## Update yt-dlp

YouTube changes often, and an old yt-dlp stops working. This is the most common reason for a failed download.

- **The easy way:** when a download fails for this reason, the popup shows an **Update yt-dlp** button. Click it, then try the download again.
- **At any time:** repeat step 2 above, but paste this line instead. It also updates FFmpeg and Deno.

  ```
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -UpdateTools
  ```

## If something goes wrong

| What you see | What to do |
|---|---|
| "The helper isn't installed yet" | Do step 2 of the setup. |
| "The helper doesn't recognise this extension" | Do step 2 again, then click the reload arrow on the extension at `chrome://extensions`. |
| "A required tool is missing", or a named file is missing | Do step 2 again. If it keeps happening, your antivirus may be removing the file. |
| "yt-dlp is probably out of date" | Click **Update yt-dlp**. |
| "YouTube is temporarily limiting downloads" | Wait an hour or so and try again. |
| "Can't reach YouTube" | Check your internet connection. |
| The installer says a file is in use | Close Chrome completely and run the installer again. |
| "No video on this page" on a video page | Reload the page, then click the button again. |
| The button has disappeared from Chrome | Check that this folder hasn't moved, then do step 3 again. |

For more detail, open the helper's log. Press **Windows + R**, paste this and press Enter:

```
%LOCALAPPDATA%\YTDownloader\logs\host.log
```

The log stays on your PC. It includes the links you downloaded, so check it before sharing it.

## Uninstall

1. Close Chrome.
2. Open PowerShell in this folder, as in step 2 of the setup, and paste:

   ```
   powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
   ```

3. Open Chrome, go to `chrome://extensions` and click **Remove** on **YT Downloader (Personal)**.
4. Delete this folder if you no longer want it.

Your downloaded videos are kept.

## For developers

- `extension/` is the Chrome extension, `host/` is the helper, and `tests/` holds the tests.
- The helper is installed to `%LOCALAPPDATA%\YTDownloader`. After changing anything in `host/`, run `install.ps1` again.
- The `key` in `extension/manifest.json` is a **public** key that keeps the extension's ID the same. The private key was never saved and isn't needed.
- To run the tests from this folder in PowerShell:

  ```
  $app = "$env:LOCALAPPDATA\YTDownloader"
  & "$app\bin\deno.exe" test --allow-read tests/unit_test.ts
  & "$app\bin\deno.exe" run -A tests/protocol-test.ts $app basic
  ```

  The top of `tests/protocol-test.ts` lists the download, cancel and error tests.
