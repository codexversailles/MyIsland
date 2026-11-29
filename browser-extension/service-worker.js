let socket = null;
let reconnectLock = false;
let lastKnownTabId = null;

function ensureSocket() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  if (reconnectLock) return;
  reconnectLock = true;

  try {
    socket = new WebSocket("ws://127.0.0.1:47821");
    socket.addEventListener("open", () => {
      reconnectLock = false;
    });
    socket.addEventListener("message", async (event) => {
      try {
        const cmd = JSON.parse(event.data);
        const targetTabId = cmd.tabId ?? lastKnownTabId;
        if (typeof targetTabId === "number") {
          await chrome.tabs.sendMessage(targetTabId, {
            type: "NAVISLE_MEDIA_CMD",
            action: cmd.action,
            value: cmd.value,
          });
        }
      } catch {
        // Ignore closed tab errors
      }
    });
    socket.addEventListener("close", () => {
      socket = null;
      reconnectLock = false;
    });
    socket.addEventListener("error", () => {
      socket = null;
      reconnectLock = false;
    });
  } catch {
    reconnectLock = false;
  }
}

chrome.alarms.create("navisle-ws-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "navisle-ws-keepalive") {
    ensureSocket();
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message?.type === "NAVISLE_MEDIA_FRAME" && sender.tab?.id !== undefined) {
      lastKnownTabId = sender.tab.id;
      ensureSocket();
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            tabId: sender.tab.id,
            ...message.payload,
          })
        );
      }
    }
    sendResponse({ ok: true });
  })();
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(
      JSON.stringify({
        tabId,
        site: "",
        title: "",
        artist: "",
        artworkUrl: null,
        playing: false,
        elapsedSec: 0,
        durationSec: 0,
        shuffle: false,
        repeatMode: "off",
      })
    );
  }
});

ensureSocket();
