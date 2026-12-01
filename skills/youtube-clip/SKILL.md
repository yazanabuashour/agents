---
name: youtube-clip
description: Use when asked to clip, trim, or cut a section of a YouTube video into a video file to share, such as on WhatsApp or iMessage.
compatibility: Linux or macOS with uv, Node.js, and FFmpeg; requires an exported YouTube cookie jar.
---

# Clip a YouTube video

Produce one MP4 that messaging apps play inline: H.264 video no larger than
1280 pixels on either side, AAC audio, and the index at the front of the file.

## Gather inputs

- **URL:** one `https://` video on `youtube.com`, `www.youtube.com`,
  `m.youtube.com`, or `youtu.be`. Reject other hosts and playlist links unless
  the user names the video.
- **Range:** start and end as `HH:MM:SS` or `MM:SS`. Ask if either is missing.
- **Cookies:** use `$YT_DLP_COOKIES`, or `~/.local/share/yt-dlp/youtube-cookies.txt`
  when it is unset. If the file is missing or empty, stop and ask the user to
  export a fresh cookie jar there. Never download without cookies, use browser
  cookie extraction, copy the jar elsewhere, or print its contents.

## Download the section

Run the latest yt-dlp through uv. The `default` extra includes the challenge
solver that Node.js runs. Set `url`, `start`, and `end` as shell variables first.

```sh
cookies="${YT_DLP_COOKIES:-$HOME/.local/share/yt-dlp/youtube-cookies.txt}"
[ -f "$cookies" ] && [ -s "$cookies" ] || { echo "Missing cookie jar: $cookies" >&2; exit 1; }
out="${XDG_VIDEOS_DIR:-$HOME/Videos}/Clips"
mkdir -p "$out"
src=$(uvx 'yt-dlp[default]@latest' --ignore-config \
  --cookies "$cookies" --js-runtimes node \
  --no-playlist --no-progress \
  --download-sections "*$start-$end" --force-keyframes-at-cuts \
  -f 'bv*[vcodec^=avc1][width<=1280][height<=1280]+ba[acodec^=mp4a]/bv*[width<=1280][height<=1280]+ba/b[width<=1280][height<=1280]' \
  --merge-output-format mp4 \
  --print after_move:filepath \
  -o "$out/%(title).80B [%(id)s] ($start-$end).source.%(ext)s" \
  -- "$url")
dst="${src%.source.*}.mp4"
```

If yt-dlp reports no formats or a failed challenge, rerun once with
`uvx --refresh`. If it still fails, report the error and ask whether the cookie
jar needs a fresh export.

## Normalize for sharing

Check the codecs:

```sh
ffprobe -v error -show_entries stream=codec_type,codec_name,width,height -of compact "$src"
```

When the video is H.264 and the audio is AAC, copy the streams:

```sh
ffmpeg -v error -i "$src" -c copy -movflags +faststart "$dst"
```

Otherwise, re-encode:

```sh
ffmpeg -v error -i "$src" \
  -vf "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2" \
  -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p \
  -c:a aac -b:a 128k -movflags +faststart "$dst"
```

Confirm with `ffprobe` that `$dst` has H.264 and AAC streams and a duration
within one second of the range. Delete `$src` only after that check passes.

## Report

Give the absolute path, duration, size, and resolution. In T3 Code, also embed
the file with Markdown image syntax so the user can open or save it from another
device. If a messaging app rejects the size, re-encode with a higher `-crf` and
report the new size.
