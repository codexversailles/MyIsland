(() => {
  const host = location.hostname;

  function parseTimestamp(str) {
    if (!str) return 0;
    const clean = str.trim().replace(/^-/, "");
    const parts = clean.split(":").map((n) => Number(n) || 0);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  }

  function pickMediaSessionArtwork() {
    const meta = navigator.mediaSession?.metadata;
    if (!meta?.artwork?.length) return null;
    const sorted = [...meta.artwork].sort((a, b) => {
      const aw = parseInt((a.sizes || "0").split("x")[0], 10) || 0;
      const bw = parseInt((b.sizes || "0").split("x")[0], 10) || 0;
      return bw - aw;
    });
    return sorted[0]?.src || null;
  }

  function readSpotifyWeb() {
    const titleEl =
      document.querySelector('[data-testid="context-item-info-title"] a') ||
      document.querySelector('[data-testid="now-playing-widget"] a[href*="/track/"]');
    const artistEl =
      document.querySelector('[data-testid="context-item-info-subtitles"]') ||
      document.querySelector('[data-testid="context-item-info-artist"]');
    const playBtn = document.querySelector('[data-testid="control-button-playpause"]');
    const posEl = document.querySelector('[data-testid="playback-position"]');
    const durEl = document.querySelector('[data-testid="playback-duration"]');
    const shuffleBtn = document.querySelector('[data-testid="control-button-shuffle"]');
    const repeatBtn = document.querySelector('[data-testid="control-button-repeat"]');
    const coverImg = document.querySelector('[data-testid="cover-art-image"]');

    const meta = navigator.mediaSession?.metadata;
    const title = (titleEl?.textContent || meta?.title || "").trim();
    if (!title) return null;
    const artist = (artistEl?.textContent || meta?.artist || "Spotify Web").trim();

    const ariaLabel = (playBtn?.getAttribute("aria-label") || "").toLowerCase();
    const playing =
      ariaLabel.includes("pause") || navigator.mediaSession?.playbackState === "playing";

    const elapsedSec = parseTimestamp(posEl?.textContent);
    const rawDurText = durEl?.textContent || "";
    const parsedDur = parseTimestamp(rawDurText);
    const durationSec = rawDurText.trim().startsWith("-") ? elapsedSec + parsedDur : parsedDur;

    const shuffle = shuffleBtn?.getAttribute("aria-checked") === "true";
    const repeatChecked = repeatBtn?.getAttribute("aria-checked");
    const repeatLabel = (repeatBtn?.getAttribute("aria-label") || "").toLowerCase();
    let repeatMode = "off";
    if (repeatChecked === "mixed" || repeatLabel.includes("one") || repeatLabel.includes("track")) {
      repeatMode = "track";
    } else if (repeatChecked === "true") {
      repeatMode = "all";
    }

    return {
      site: "Spotify Web",
      title,
      artist,
      artworkUrl: coverImg?.src || pickMediaSessionArtwork(),
      playing,
      elapsedSec,
      durationSec,
      shuffle,
      repeatMode,
    };
  }

  function readYouTubeOrGeneric() {
    const videos = Array.from(document.querySelectorAll("video, audio"));
    const media =
      videos.find((el) => !el.paused && el.readyState >= 2) ||
      videos.find((el) => el.duration > 0);
    if (!media) return null;

    const meta = navigator.mediaSession?.metadata;
    let title = meta?.title || "";
    let artist = meta?.artist || "";

    if (host.includes("youtube.com")) {
      if (!title) {
        title =
          document.querySelector("h1.ytd-watch-metadata yt-formatted-string")?.textContent ||
          document.title.replace(/ - YouTube( Music)?$/, "");
      }
      if (!artist) {
        artist =
          document.querySelector("#upload-info #channel-name a")?.textContent ||
          (host.includes("music.youtube") ? "YouTube Music" : "YouTube");
      }
    } else {
      if (!title) title = document.title;
      if (!artist) artist = host.replace(/^www\./, "");
    }

    title = title.trim();
    if (!title) return null;

    let shuffle = false;
    let repeatMode = media.loop ? "track" : "off";

    if (host.includes("music.youtube.com")) {
      const repeatEl = document.querySelector("ytmusic-player-bar .repeat");
      const titleAttr = (repeatEl?.getAttribute("title") || "").toLowerCase();
      if (titleAttr.includes("one")) repeatMode = "track";
      else if (titleAttr.includes("all")) repeatMode = "all";
    } else if (host.includes("youtube.com")) {
      const shuffleBtn = document.querySelector(
        'ytd-playlist-panel-renderer button[aria-label*="Shuffle"]'
      );
      shuffle = shuffleBtn?.getAttribute("aria-pressed") === "true";
    }

    const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute("content");

    return {
      site: host.includes("music.youtube")
        ? "YouTube Music"
        : host.includes("youtube.com")
        ? "YouTube"
        : host.replace(/^www\./, ""),
      title,
      artist: artist.trim(),
      artworkUrl: pickMediaSessionArtwork() || ogImg || null,
      playing: !media.paused && !media.ended,
      elapsedSec: Number.isFinite(media.currentTime) ? media.currentTime : 0,
      durationSec: Number.isFinite(media.duration) ? media.duration : 0,
      shuffle,
      repeatMode,
    };
  }

  function collectSnapshot() {
    if (host === "open.spotify.com") {
      return readSpotifyWeb();
    }
    return readYouTubeOrGeneric();
  }

  function handleCommand(action, value) {
    if (host === "open.spotify.com") {
      if (action === "playPause") {
        document.querySelector('[data-testid="control-button-playpause"]')?.click();
      } else if (action === "next") {
        document.querySelector('[data-testid="control-button-skip-forward"]')?.click();
      } else if (action === "previous") {
        document.querySelector('[data-testid="control-button-skip-back"]')?.click();
      } else if (action === "toggleShuffle") {
        document.querySelector('[data-testid="control-button-shuffle"]')?.click();
      } else if (action === "cycleRepeat") {
        document.querySelector('[data-testid="control-button-repeat"]')?.click();
      } else if (action === "seek" && typeof value === "number") {
        const bar = document.querySelector('[data-testid="playback-progressbar"]');
        const durEl = document.querySelector('[data-testid="playback-duration"]');
        const posEl = document.querySelector('[data-testid="playback-position"]');
        const elapsed = parseTimestamp(posEl?.textContent);
        const rawDur = durEl?.textContent || "";
        const total = rawDur.trim().startsWith("-")
          ? elapsed + parseTimestamp(rawDur)
          : parseTimestamp(rawDur);
        if (bar && total > 0) {
          const rect = bar.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, value / total));
          const clientX = rect.left + rect.width * ratio;
          const clientY = rect.top + rect.height / 2;
          bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX, clientY }));
          bar.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX, clientY }));
        }
      }
      return;
    }

    const videos = Array.from(document.querySelectorAll("video, audio"));
    const media =
      videos.find((el) => !el.paused && el.readyState >= 2) ||
      videos.find((el) => el.duration > 0);

    if (action === "playPause" && media) {
      if (media.paused) media.play().catch(() => {});
      else media.pause();
    } else if (action === "seek" && media && typeof value === "number") {
      media.currentTime = Math.max(0, Math.min(media.duration || value, value));
    } else if (action === "next") {
      const nextBtn =
        document.querySelector(".ytp-next-button") ||
        document.querySelector("ytmusic-player-bar .next-button");
      nextBtn?.click();
    } else if (action === "previous") {
      const prevBtn =
        document.querySelector(".ytp-prev-button") ||
        document.querySelector("ytmusic-player-bar .previous-button");
      if (prevBtn) prevBtn.click();
      else if (media) media.currentTime = 0;
    } else if (action === "cycleRepeat" && media) {
      const ytmRepeat = document.querySelector("ytmusic-player-bar .repeat");
      if (ytmRepeat) ytmRepeat.click();
      else media.loop = !media.loop;
    } else if (action === "toggleShuffle") {
      const shuf =
        document.querySelector("ytmusic-player-bar .shuffle") ||
        document.querySelector('ytd-playlist-panel-renderer button[aria-label*="Shuffle"]');
      shuf?.click();
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "NAVISLE_MEDIA_CMD") {
      handleCommand(msg.action, msg.value);
      setTimeout(pushSnapshot, 80);
    }
    sendResponse({ ok: true });
    return false;
  });

  function pushSnapshot() {
    const snap = collectSnapshot();
    if (!snap) return;
    chrome.runtime
      .sendMessage({
        type: "NAVISLE_MEDIA_FRAME",
        payload: snap,
      })
      .catch(() => {});
  }

  setInterval(pushSnapshot, 450);
})();
