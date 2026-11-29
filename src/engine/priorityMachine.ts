import { ShellVariant } from "./useIslandSpring";

export type CompactActivityKind =
  | "toast"
  | "antigravity-asking"
  | "focus-running"
  | "media-playing"
  | "antigravity-working"
  | "inbox-unread"
  | "none";

export interface PriorityInputs {
  isExpanded: boolean;
  hasActiveToast: boolean;
  antigravityStatus: "idle" | "working" | "asking";
  focusRunning: boolean;
  mediaPlaying: boolean;
  unreadInboxCount: number;
  showUnreadSummaryWhenIdle: boolean;
}

export function resolveCompactActivity(inputs: PriorityInputs): CompactActivityKind {
  if (inputs.hasActiveToast) return "toast";
  if (inputs.antigravityStatus === "asking") return "antigravity-asking";
  if (inputs.focusRunning) return "focus-running";
  if (inputs.mediaPlaying) return "media-playing";
  if (inputs.antigravityStatus === "working") return "antigravity-working";
  if (inputs.showUnreadSummaryWhenIdle && inputs.unreadInboxCount > 0) return "inbox-unread";
  return "none";
}

export function resolveShellVariant(
  isExpanded: boolean,
  compactKind: CompactActivityKind
): ShellVariant {
  if (isExpanded) return "expanded";
  if (compactKind === "toast" || compactKind === "inbox-unread") return "toast";
  if (compactKind !== "none") return "compact";
  return "idle";
}
