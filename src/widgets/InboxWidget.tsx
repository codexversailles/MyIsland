import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Bell,
  BellRinging,
  Broom,
  ChatCircleDots,
  DeviceMobile,
  EnvelopeSimple,
  GearSix,
  Globe,
  Headphones,
  Planet,
  SquaresFour,
  TerminalWindow,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import { formatRelativeAge } from "./NotesWidget";

export interface InboxRecord {
  id: string;
  notifId: number;
  appId: string;
  appName: string;
  appIcon: string | null;
  title: string;
  body: string;
  unread: boolean;
  createdAt: number;
}

function AppGlyph({
  appName,
  appIcon,
  size = 15,
}: {
  appName: string;
  appIcon?: string | null;
  size?: number;
}) {
  if (appIcon) {
    return (
      <img
        src={appIcon}
        alt=""
        width={size}
        height={size}
        style={{ borderRadius: 4, objectFit: "contain", flexShrink: 0 }}
      />
    );
  }

  const lower = appName.toLowerCase();
  if (lower.includes("phone")) return <DeviceMobile size={size} weight="fill" />;
  if (lower.includes("outlook") || lower.includes("mail")) return <EnvelopeSimple size={size} weight="fill" />;
  if (lower.includes("teams")) return <UsersThree size={size} weight="fill" />;
  if (lower.includes("chrome") || lower.includes("edge") || lower.includes("brave") || lower.includes("firefox")) {
    return <Globe size={size} weight="fill" />;
  }
  if (lower.includes("discord") || lower.includes("slack") || lower.includes("whatsapp")) {
    return <ChatCircleDots size={size} weight="fill" />;
  }
  if (lower.includes("spotify") || lower.includes("music")) return <Headphones size={size} weight="fill" />;
  if (lower.includes("antigravity") || lower.includes("gemini")) return <Planet size={size} weight="fill" />;
  if (lower.includes("code") || lower.includes("terminal")) return <TerminalWindow size={size} weight="fill" />;
  return <Bell size={size} weight="fill" />;
}

export function CompactToastRow({
  toast,
  unreadCount,
}: {
  toast: InboxRecord | null;
  unreadCount: number;
}) {
  if (!toast && unreadCount > 0) {
    return (
      <div className="compact-row" style={{ justifyContent: "flex-start" }}>
        <span className="status-dot" />
        <span className="t-compact clip" style={{ maxWidth: 248 }}>
          {unreadCount === 1 ? "1 new notification" : `${unreadCount} new notifications`}
        </span>
      </div>
    );
  }
  if (!toast) return null;

  return (
    <div className="compact-row" style={{ justifyContent: "flex-start" }}>
      <span className="status-dot" />
      <div className="announce-words">
        <span className="t-compact clip" style={{ maxWidth: 110 }}>
          {toast.title}
        </span>
        {toast.body && (
          <span className="t-compact-detail clip" style={{ maxWidth: 158 }}>
            {toast.body}
          </span>
        )}
      </div>
    </div>
  );
}

interface InboxWidgetProps {
  items: InboxRecord[];
  onRefresh: () => void;
  showUnreadWhenIdle: boolean;
  onToggleUnreadWhenIdle: () => void;
}

export function InboxWidget({
  items,
  onRefresh,
  showUnreadWhenIdle,
  onToggleUnreadWhenIdle,
}: InboxWidgetProps) {
  const [selectedApp, setSelectedApp] = useState<string>("ALL");
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    invoke("mark_inbox_read")
      .then(() => onRefresh())
      .catch(() => {});
  }, []);

  // Deduplicate apps preserving their best extracted icon
  const appMap = new Map<string, string | null>();
  for (const item of items) {
    if (!appMap.has(item.appName) || (!appMap.get(item.appName) && item.appIcon)) {
      appMap.set(item.appName, item.appIcon);
    }
  }
  const appGroups = Array.from(appMap.entries()).slice(0, 6);
  const unreadTotal = items.filter((i) => i.unread).length;
  const visibleItems =
    selectedApp === "ALL" ? items : items.filter((i) => i.appName === selectedApp);

  if (settingsOpen) {
    return (
      <div className="tool-view" onClick={(e) => e.stopPropagation()}>
        <div className="tool-header">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="island-button"
              style={{ width: 24, height: 24 }}
              aria-label="Back to inbox"
              onClick={() => setSettingsOpen(false)}
            >
              <ArrowLeft size={14} weight="bold" />
            </button>
            <span className="t-compact">Notification settings</span>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 4 }}>
          <button
            type="button"
            className="island-row"
            onClick={onToggleUnreadWhenIdle}
          >
            <span className="t-compact">
              {showUnreadWhenIdle ? "Unread badge in collapsed pill: On" : "Unread badge in collapsed pill: Off"}
            </span>
            <span className="t-subtitle">
              Shows unread notification count in the pill after a toast settles
            </span>
          </button>

          <button
            type="button"
            className="island-row"
            onClick={() => {
              invoke("trigger_test_notification").then(() => onRefresh());
            }}
          >
            <span className="t-compact" style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <BellRinging size={13} weight="fill" /> Send test notification
            </span>
            <span className="t-subtitle">Previews the 306x32 live toast banner</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="tool-view" onClick={(e) => e.stopPropagation()}>
      <div className="tool-header">
        <div className="inbox-filters">
          <button
            type="button"
            className="inbox-filter-btn"
            aria-pressed={selectedApp === "ALL"}
            aria-label="All apps"
            title="All apps"
            onClick={() => setSelectedApp("ALL")}
          >
            <SquaresFour size={14} weight="fill" />
            {unreadTotal > 0 && <span className="inbox-badge">{unreadTotal}</span>}
          </button>

          {appGroups.map(([appName, appIcon]) => (
            <button
              key={appName}
              type="button"
              className="inbox-filter-btn"
              style={{ padding: 0, width: 28 }}
              aria-pressed={selectedApp === appName}
              aria-label={appName}
              title={appName}
              onClick={() => setSelectedApp(appName)}
            >
              <AppGlyph appName={appName} appIcon={appIcon} size={15} />
            </button>
          ))}
        </div>

        <div className="tool-actions">
          <button
            type="button"
            className="island-button faint"
            style={{ width: 26, height: 26 }}
            aria-label="Clear history"
            title="Clear history"
            onClick={() => {
              invoke("clear_inbox_history").then(() => {
                setSelectedApp("ALL");
                onRefresh();
              });
            }}
          >
            <Broom size={14} weight="bold" />
          </button>

          <button
            type="button"
            className="island-button faint"
            style={{ width: 26, height: 26 }}
            aria-label="Notification settings"
            title="Notification settings"
            onClick={() => setSettingsOpen(true)}
          >
            <GearSix size={14} weight="bold" />
          </button>
        </div>
      </div>

      <div className="tool-scroll">
        {visibleItems.length === 0 ? (
          <div className="state-banner">Nothing here</div>
        ) : (
          <div className="inbox-rows">
            {visibleItems.map((item) => (
              <div key={item.id} className="inbox-item">
                <span
                  style={{
                    position: "relative",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 20,
                    height: 20,
                  }}
                  title={item.appName}
                >
                  <AppGlyph appName={item.appName} appIcon={item.appIcon} size={16} />
                  {item.unread && (
                    <span
                      style={{
                        position: "absolute",
                        top: -1,
                        right: -1,
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        background: "var(--island-accent)",
                      }}
                    />
                  )}
                </span>

                <div style={{ minWidth: 0 }}>
                  <div
                    className="clip"
                    style={{
                      fontSize: 12,
                      fontWeight: item.unread ? 600 : 500,
                      color: "var(--island-text)",
                    }}
                  >
                    {item.title}
                  </div>
                  <div className="t-subtitle clip" style={{ fontSize: 11 }}>
                    {item.body || item.appName}
                  </div>
                </div>

                <div>
                  <span className="t-time inbox-age">{formatRelativeAge(item.createdAt)}</span>
                  <button
                    type="button"
                    className="island-button faint inbox-dismiss"
                    aria-label={`Dismiss ${item.title}`}
                    onClick={() => {
                      invoke("dismiss_inbox", { id: item.id }).then(() => onRefresh());
                    }}
                  >
                    <X size={12} weight="bold" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
