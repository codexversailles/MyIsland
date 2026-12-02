import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  ArrowSquareOut,
  ArrowsClockwise,
  Check,
  Copy,
  EnvelopeSimple,
  GearSix,
  SignOut,
} from "@phosphor-icons/react";
import { formatRelativeAge } from "./NotesWidget";

export interface GoogleAuthStatus {
  connected: boolean;
  email: string | null;
  hasClientConfig: boolean;
  clientIdPreview: string | null;
  redirectUri: string;
}

export const EMPTY_GOOGLE_AUTH: GoogleAuthStatus = {
  connected: false,
  email: null,
  hasClientConfig: false,
  clientIdPreview: null,
  redirectUri: "http://127.0.0.1 (auto port)",
};

interface GmailMessage {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  dateUnix: number;
  unread: boolean;
}

interface GmailWidgetProps {
  auth: GoogleAuthStatus;
  onAuthChange: (next: GoogleAuthStatus) => void;
}

const AVATAR_TONES = [
  "rgba(110, 168, 254, 0.28)",
  "rgba(255, 179, 64, 0.28)",
  "rgba(94, 210, 154, 0.26)",
  "rgba(186, 134, 252, 0.28)",
  "rgba(255, 107, 107, 0.26)",
];

function avatarToneFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function friendlyGoogleError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("insufficient") || lower.includes("scope")) {
    return "Gmail permission was not ticked. Sign out, reconnect, and check Select all.";
  }
  if (lower.includes("accessnotconfigured") || lower.includes("not been used in project")) {
    return "Enable Gmail API in Google Cloud Console -> Library.";
  }
  if (lower.includes("expired") || lower.includes("invalid_grant")) {
    return "Google session expired. Click Sign out and reconnect.";
  }
  return raw.length > 110 ? `${raw.slice(0, 110)}…` : raw;
}

let cachedGmailMessages: GmailMessage[] = [];

export function GmailWidget({ auth, onAuthChange }: GmailWidgetProps) {
  const [messages, setMessages] = useState<GmailMessage[]>(cachedGmailMessages);
  const [filterUnread, setFilterUnread] = useState(false);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedMsg, setSelectedMsg] = useState<GmailMessage | null>(null);
  const [editingClient, setEditingClient] = useState(!auth.hasClientConfig);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [copiedUri, setCopiedUri] = useState(false);

  const loadInbox = () => {
    if (!auth.connected) return;
    setLoading(true);
    setErrorMsg(null);
    invoke<GmailMessage[]>("get_gmail_inbox")
      .then((list) => {
        cachedGmailMessages = list;
        setMessages(list);
        setLoading(false);
      })
      .catch((err) => {
        setErrorMsg(friendlyGoogleError(String(err)));
        setLoading(false);
      });
  };

  useEffect(() => {
    if (auth.connected) {
      setEditingClient(false);
      loadInbox();
    } else if (!auth.hasClientConfig) {
      setEditingClient(true);
    }
  }, [auth.connected, auth.hasClientConfig]);

  const handleStartOAuth = () => {
    setConnecting(true);
    setErrorMsg(null);
    invoke<GoogleAuthStatus>("connect_google_account")
      .then((nextAuth) => {
        setConnecting(false);
        onAuthChange(nextAuth);
      })
      .catch((err) => {
        setConnecting(false);
        setErrorMsg(friendlyGoogleError(String(err)));
      });
  };

  const handleSaveAndConnect = () => {
    const cid = clientId.trim();
    if (!cid) {
      setErrorMsg("Enter a Google OAuth Client ID first.");
      return;
    }
    setErrorMsg(null);
    invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
    invoke<GoogleAuthStatus>("save_google_oauth_client", {
      clientId: cid,
      clientSecret: clientSecret.trim(),
    })
      .then((nextAuth) => {
        onAuthChange(nextAuth);
        setEditingClient(false);
        handleStartOAuth();
      })
      .catch((err) => setErrorMsg(friendlyGoogleError(String(err))));
  };

  if (!auth.connected) {
    if (editingClient || !auth.hasClientConfig) {
      return (
        <div className="tool-view" onClick={(e) => e.stopPropagation()}>
          <div className="tool-header">
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {auth.hasClientConfig && (
                <button
                  type="button"
                  className="island-button"
                  style={{ width: 22, height: 22 }}
                  aria-label="Back to sign in"
                  onClick={() => setEditingClient(false)}
                >
                  <ArrowLeft size={12} weight="bold" />
                </button>
              )}
              <span className="t-compact">Connect Gmail</span>
            </div>

            <div className="tool-actions">
              <button
                type="button"
                className="noise-chip"
                title="Copy OAuth redirect hint"
                onClick={() => {
                  invoke("copy_text_to_clipboard", { text: auth.redirectUri }).then(() => {
                    setCopiedUri(true);
                    window.setTimeout(() => setCopiedUri(false), 1400);
                  });
                }}
              >
                {copiedUri ? <Check size={10} weight="bold" /> : <Copy size={10} weight="bold" />}
                <span>{copiedUri ? "Copied" : "Desktop OAuth"}</span>
              </button>
              <button
                type="button"
                className="island-button faint"
                style={{ width: 24, height: 24 }}
                aria-label="Open Google Cloud Console credentials"
                title="Google Cloud Console"
                onClick={() => {
                  invoke("open_external_url", {
                    url: "https://console.cloud.google.com/apis/credentials",
                  }).catch(() => {});
                }}
              >
                <ArrowSquareOut size={13} weight="bold" />
              </button>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label htmlFor="google-cid" className="field-label" style={{ width: 52 }}>
                Client ID
              </label>
              <input
                id="google-cid"
                type="text"
                className="tool-search"
                placeholder="xxxx.apps.googleusercontent.com"
                value={clientId}
                onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
                onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
                onChange={(e) => setClientId(e.target.value)}
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label htmlFor="google-secret" className="field-label" style={{ width: 52 }}>
                Secret
              </label>
              <input
                id="google-secret"
                type="password"
                className="tool-search"
                placeholder="Client Secret (Desktop OAuth)"
                value={clientSecret}
                onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
                onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
                onChange={(e) => setClientSecret(e.target.value)}
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginTop: 2 }}>
              <span className="t-time clip" style={{ color: errorMsg ? "var(--island-amber)" : "var(--island-muted)" }}>
                {errorMsg || "Unlocks Gmail, Calendar & Antigravity"}
              </span>
              <button
                type="button"
                className="noise-chip"
                style={{
                  background: "var(--island-toggle-on)",
                  color: "var(--island-toggle-on-text)",
                  flexShrink: 0,
                }}
                disabled={connecting}
                onClick={handleSaveAndConnect}
              >
                {connecting ? "Waiting…" : "Sign in"}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="tool-view" onClick={(e) => e.stopPropagation()}>
        <div className="tool-header">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <EnvelopeSimple size={14} weight="fill" />
            <span className="t-compact">Gmail</span>
          </div>
          <button
            type="button"
            className="island-button faint"
            style={{ width: 24, height: 24 }}
            aria-label="Edit Google OAuth settings"
            title="Edit OAuth Client ID"
            onClick={() => setEditingClient(true)}
          >
            <GearSix size={13} weight="bold" />
          </button>
        </div>

        <div className="state-banner">
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              background: "rgba(110, 168, 254, 0.16)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <EnvelopeSimple size={18} weight="fill" color="var(--island-accent)" />
          </div>
          <div className="t-compact">Sign in with Google</div>
          <div className="t-subtitle" style={{ maxWidth: 245, color: errorMsg ? "var(--island-amber)" : undefined }}>
            {errorMsg || "Unlocks Gmail, Google Calendar, and Antigravity."}
          </div>
          <button
            type="button"
            className="noise-chip"
            style={{
              background: "var(--island-toggle-on)",
              color: "var(--island-toggle-on-text)",
              marginTop: 2,
              padding: "0 12px",
              height: 25,
            }}
            disabled={connecting}
            onClick={handleStartOAuth}
          >
            {connecting ? "Finish sign-in in browser…" : "Sign in with Google"}
          </button>
        </div>
      </div>
    );
  }

  if (selectedMsg) {
    return (
      <div className="tool-view" onClick={(e) => e.stopPropagation()}>
        <div className="tool-header">
          <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
            <button
              type="button"
              className="island-button"
              style={{ width: 24, height: 24 }}
              aria-label="Back to Gmail"
              onClick={() => setSelectedMsg(null)}
            >
              <ArrowLeft size={13} weight="bold" />
            </button>
            <span
              className="gmail-avatar"
              style={{ width: 20, height: 20, fontSize: 10, background: avatarToneFor(selectedMsg.from) }}
            >
              {(selectedMsg.from[0] || "?").toUpperCase()}
            </span>
            <span className="t-compact clip">{selectedMsg.from}</span>
          </div>

          <button
            type="button"
            className="noise-chip"
            onClick={() => {
              invoke("open_external_url", {
                url: `https://mail.google.com/mail/u/0/#inbox/${selectedMsg.threadId}`,
              }).catch(() => {});
            }}
          >
            <span>Open</span>
            <ArrowSquareOut size={11} weight="bold" />
          </button>
        </div>

        <div className="tool-scroll">
          <div className="gmail-preview-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <div className="t-compact" style={{ fontSize: 12 }}>
                {selectedMsg.subject}
              </div>
              <span className="t-time" style={{ flexShrink: 0 }}>
                {formatRelativeAge(selectedMsg.dateUnix)}
              </span>
            </div>
            <div className="t-body" style={{ color: "var(--island-muted)", whiteSpace: "pre-wrap" }}>
              {selectedMsg.snippet}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const unreadCount = messages.filter((m) => m.unread).length;
  const visibleMessages = filterUnread ? messages.filter((m) => m.unread) : messages;
  const shortHandle = auth.email ? auth.email.split("@")[0] : "Gmail";

  return (
    <div className="tool-view" style={{ gap: 6 }} onClick={(e) => e.stopPropagation()}>
      <div className="tool-header" style={{ minHeight: 24 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <EnvelopeSimple size={14} weight="fill" color="var(--island-accent)" />
          <span className="t-compact clip" title={auth.email || undefined}>
            {shortHandle}
          </span>
          {unreadCount > 0 && (
            <button
              type="button"
              className="noise-chip"
              style={{
                height: 19,
                padding: "0 7px",
                fontSize: 10,
                background: filterUnread ? "var(--island-accent)" : "rgba(110, 168, 254, 0.16)",
                color: filterUnread ? "#0a0a0a" : "var(--island-accent)",
              }}
              onClick={() => setFilterUnread((v) => !v)}
            >
              {unreadCount} unread
            </button>
          )}
        </div>

        <div className="tool-actions">
          <button
            type="button"
            className="island-button faint"
            style={{ width: 24, height: 24 }}
            aria-label="Refresh Gmail"
            title="Refresh"
            onClick={loadInbox}
          >
            <ArrowsClockwise size={13} weight="bold" className={loading ? "is-spinning" : ""} />
          </button>
          <button
            type="button"
            className="island-button faint"
            style={{ width: 24, height: 24 }}
            aria-label="Open Gmail in browser"
            title="Open Gmail"
            onClick={() => {
              invoke("open_external_url", { url: "https://mail.google.com" }).catch(() => {});
            }}
          >
            <ArrowSquareOut size={13} weight="bold" />
          </button>
          <button
            type="button"
            className="island-button faint"
            style={{ width: 24, height: 24 }}
            aria-label="Disconnect Gmail"
            title="Sign out"
            onClick={() => {
              cachedGmailMessages = [];
              setMessages([]);
              invoke<GoogleAuthStatus>("disconnect_google_account")
                .then(onAuthChange)
                .catch(() => {});
            }}
          >
            <SignOut size={13} weight="bold" />
          </button>
        </div>
      </div>

      <div className="tool-scroll">
        {loading && messages.length === 0 ? (
          <div className="gmail-list">
            {[0, 1, 2].map((i) => (
              <div key={i} className="gmail-row" style={{ pointerEvents: "none" }}>
                <div className="skeleton-block" style={{ width: 26, height: 26, borderRadius: 999 }} />
                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  <div className="skeleton-block" style={{ width: "62%", height: 11 }} />
                  <div className="skeleton-block" style={{ width: "90%", height: 9 }} />
                </div>
              </div>
            ))}
          </div>
        ) : errorMsg ? (
          <div className="state-banner">
            <span style={{ color: "var(--island-amber)", maxWidth: 265 }}>{errorMsg}</span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button type="button" className="noise-chip" onClick={loadInbox}>
                Retry
              </button>
              <button
                type="button"
                className="noise-chip"
                disabled={connecting}
                onClick={handleStartOAuth}
              >
                {connecting ? "Signing in…" : "Reconnect"}
              </button>
            </div>
          </div>
        ) : visibleMessages.length === 0 ? (
          <div className="state-banner">
            <span>{filterUnread ? "All caught up!" : "Inbox is empty"}</span>
          </div>
        ) : (
          <div className="gmail-list">
            {visibleMessages.map((msg) => (
              <button
                key={msg.id}
                type="button"
                className="gmail-row"
                onClick={() => setSelectedMsg(msg)}
              >
                <span className="gmail-avatar" style={{ background: avatarToneFor(msg.from) }}>
                  {(msg.from[0] || "?").toUpperCase()}
                  {msg.unread && <span className="gmail-unread-pip" />}
                </span>

                <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
                  <div className="gmail-row-top">
                    <span
                      className="clip"
                      style={{
                        fontSize: 12,
                        fontWeight: msg.unread ? 600 : 500,
                        color: msg.unread ? "var(--island-text)" : "rgba(245,245,245,0.82)",
                      }}
                    >
                      {msg.from}
                    </span>
                    <span className="t-time" style={{ flexShrink: 0, fontSize: 10 }}>
                      {formatRelativeAge(msg.dateUnix)}
                    </span>
                  </div>
                  <div className="clip" style={{ fontSize: 11, color: "var(--island-muted)" }}>
                    <span style={{ color: msg.unread ? "rgba(245,245,245,0.88)" : "var(--island-muted)" }}>
                      {msg.subject}
                    </span>
                    {msg.snippet ? ` · ${msg.snippet}` : ""}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
