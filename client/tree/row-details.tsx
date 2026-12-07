import { useSyncExternalStore, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { openExternalUrl, useHosts, useTranslation, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { HOST_ICON_LUCIDE, hostColorForeground, resolveHostAppearance } from "../../shared/host-appearance";
import { activityAge, showHostInRow, type WorkspaceDetails } from "../../shared/row-display";
import { shortCount } from "../../shared/sidebar-logic";
import type { SidebarSettings } from "../../shared/sidebar-settings";
import type { Palette } from "../look";
import { rowDisplayText } from "../sidebar/row-display-strings";
import { useWorkspaceDetails } from "../sidebar/use-workspace-details";

interface FactFields {
  hostId: string;
  branch: string | null;
  project: string | null;
  labels: readonly string[];
}
type WorkspaceRowFields = Omit<FactFields, "hostId"> & { reference: WorkspaceRef };
type Diff = { additions: number; deletions: number };

export function WorkspaceRowDetails({ settings, p, fields, worktree, extra, includeRuntime = true, hideHost = false }: {
  settings: SidebarSettings;
  p: Palette;
  fields: WorkspaceRowFields;
  /** If the full worktree badge already names the branch, don't print it a second time. */
  worktree?: ReactNode;
  extra?: ReactNode;
  /** Agents sharing a workspace show its basic facts without repeating its PR, checks and services. */
  includeRuntime?: boolean;
  /** A cross-host badge already identifies where this row runs. */
  hideHost?: boolean;
}) {
  const details = useWorkspaceDetails(includeRuntime ? fields.reference : null);
  const hosts = useHosts();
  const host = hideHost ? null : hosts.find((entry) => entry.serverId === fields.reference.hostId)?.label || null;
  return <RowFacts settings={settings} p={p} fields={{ ...fields, hostId: fields.reference.hostId }} details={details} host={host} worktree={worktree} extra={extra} />;
}

/** Keep execution location clear even in the minimal row layout. */
export function HostBadge({ settings, p, hostId }: {
  settings: SidebarSettings;
  p: Palette;
  hostId: string;
}) {
  const { t } = useTranslation(rowDisplayText);
  const hosts = useHosts();
  const host = hosts.find((entry) => entry.serverId === hostId)?.label || t("remoteHost");
  const { icon, color } = resolveHostAppearance(settings.hostAppearance, hostId);
  return (
    <View style={{ maxWidth: "45%", flexShrink: 1, minWidth: 0 }}>
      <Fact
        icon={HOST_ICON_LUCIDE[icon]}
        label={host}
        accessibilityLabel={t("runningOn", { host })}
        color={hostColorForeground(color, p.dark ? "dark" : "light")}
        p={p}
      />
    </View>
  );
}

/** Keep execution location clear even in the minimal row layout. */
export function CrossHostBadge({ settings, p, hostId, parentHostId }: {
  settings: SidebarSettings;
  p: Palette;
  hostId: string;
  parentHostId: string | null;
}) {
  const { t } = useTranslation(rowDisplayText);
  const hosts = useHosts();
  if (!parentHostId || parentHostId === hostId) return null;
  const byHost = settings.grouping === "host";
  const badgeHostId = byHost ? parentHostId : hostId;
  const host = hosts.find((entry) => entry.serverId === badgeHostId)?.label || t("remoteHost");
  const { icon, color } = resolveHostAppearance(settings.hostAppearance, badgeHostId);
  return (
    <View style={{ maxWidth: "45%", flexShrink: 1, minWidth: 0 }}>
      <Fact
        icon={byHost ? "CornerDownRight" : HOST_ICON_LUCIDE[icon]}
        label={byHost ? t("delegatedBy", { host }) : host}
        accessibilityLabel={t(byHost ? "delegatedBy" : "runningOn", { host })}
        color={hostColorForeground(color, p.dark ? "dark" : "light")}
        p={p}
      />
    </View>
  );
}

export function RowFacts({ settings, p, fields, details, host, worktree, extra }: {
  settings: SidebarSettings;
  p: Palette;
  fields: FactFields;
  details?: WorkspaceDetails;
  host: string | null;
  worktree?: ReactNode;
  extra?: ReactNode;
}) {
  const { t } = useTranslation(rowDisplayText);
  const toast = useToast();
  if (settings.rowLayout === "quiet") return null;
  const { rowDisplay: display } = settings;
  const appearance = showHostInRow(display, settings.grouping) && host ? resolveHostAppearance(settings.hostAppearance, fields.hostId) : null;
  const pr = display.changeRequest ? details?.changeRequest : null;
  const checks = display.checks === "hidden" ? null : details?.checks;
  const service = display.services ? details?.service : null;
  const items: Array<[string, ReactNode]> = [];
  if (worktree) items.push(["worktree", worktree]);
  else if (display.branch && fields.branch) items.push(["branch", <Fact icon="GitBranch" label={fields.branch} p={p} />]);
  if (display.project && fields.project) items.push(["project", <Fact icon="Folder" label={fields.project} p={p} />]);
  if (appearance && host) items.push(["host", <Fact icon={HOST_ICON_LUCIDE[appearance.icon]} label={host} color={hostColorForeground(appearance.color, p.dark ? "dark" : "light")} p={p} />]);
  if (pr) {
    const icon = { open: "GitPullRequest", draft: "GitPullRequestDraft", merged: "GitMerge", closed: "GitPullRequestClosed" }[pr.state];
    const color = { open: p.success, draft: p.muted, merged: p.accent, closed: p.danger }[pr.state];
    const fact = <Fact icon={icon} label={`#${pr.number}`} color={color} p={p} />;
    items.push(["changeRequest", pr.url ? (
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`${t("changeRequest")} #${pr.number}, ${t(pr.state)}`}
        onPressIn={(event) => event.stopPropagation()}
        onPress={(event) => {
          event.stopPropagation();
          void openExternalUrl(pr.url).catch(() => toast.error(t("openLinkFailed")));
        }}
        style={{ flexShrink: 0 }}
      >
        {fact}
      </Pressable>
    ) : fact]);
  }
  if (checks) {
    const icon = { passed: "CircleCheck", failed: "CircleX", running: "CircleEllipsis" }[checks];
    const color = { passed: p.success, failed: p.danger, running: p.warning }[checks];
    items.push(["checks", <Fact icon={icon} label={t(checks)} iconOnly={display.checks === "icon"} color={color} p={p} />]);
  }
  if (service) items.push(["services", <Fact icon="Globe" label={service.name} color={service.unhealthy ? p.danger : p.muted} accessibilityLabel={service.unhealthy ? t("serviceUnhealthy", { name: service.name }) : undefined} p={p} />]);
  if (display.labels && fields.labels.length > 0) items.push(["labels", <Fact icon="Tag" label={fields.labels.join(", ")} p={p} />]);
  if (extra) items.push(["extra", extra]);
  if (items.length === 0) return null;

  return (
    <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0, flexShrink: 1, columnGap: 5, rowGap: 2, flexWrap: settings.rowLayout === "two-line" ? "wrap" : "nowrap", overflow: "hidden" }}>
      {items.map(([key, item], index) => (
        <View key={key} style={{ flexDirection: "row", alignItems: "center", columnGap: 4, maxWidth: "100%", minWidth: 0, flexShrink: 1 }}>
          {settings.rowLayout === "single" && index > 0 ? <Text style={{ color: p.muted, fontSize: 11 }}>·</Text> : null}
          {item}
        </View>
      ))}
    </View>
  );
}

function Fact({ icon, label, p, color, iconOnly, accessibilityLabel }: {
  icon: string; label: string; p: Palette; color?: string | null; iconOnly?: boolean; accessibilityLabel?: string;
}) {
  const ink = color ?? p.muted;
  return (
    <View accessible accessibilityLabel={accessibilityLabel ?? label} style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 }}>
      <Icon name={icon} size={11} color={ink} />
      {iconOnly ? null : <Text numberOfLines={1} style={{ color: ink, fontSize: 11, lineHeight: 15, flexShrink: 1 }}>{label}</Text>}
    </View>
  );
}

// All timestamps share one minute clock; the rest of the tree never subscribes to it.
let minute = Math.floor(Date.now() / 60_000);
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
function tick() {
  const next = Math.floor(Date.now() / 60_000);
  if (next === minute) return;
  minute = next;
  for (const notify of listeners) notify();
}
function subscribeClock(listener: () => void) {
  listeners.add(listener);
  if (timer === undefined) timer = setInterval(tick, 5_000);
  tick();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { clearInterval(timer); timer = undefined; }
  };
}
const readClock = () => minute;

// Some mobile runtimes expose only part of Intl. One unsupported format
// should not break the other label or cause the whole sidebar to fail.
function tryActivityFormat(format: () => string | undefined): string | undefined {
  try {
    return format();
  } catch {
    return undefined;
  }
}

function Activity({ timestamp, p }: { timestamp: string; p: Palette }) {
  const { locale, t } = useTranslation(rowDisplayText);
  const now = useSyncExternalStore(subscribeClock, readClock, readClock);
  const age = activityAge(timestamp, now * 60_000);
  if (!age) return null;
  let accessibleAge: string;
  let label: string;
  if (age.value === 0) {
    label = accessibleAge = t("now");
  } else {
    const { value, unit } = age;
    const n = -value;
    accessibleAge = tryActivityFormat(() => {
      if (typeof Intl !== "undefined" && typeof Intl.RelativeTimeFormat === "function") {
        return new Intl.RelativeTimeFormat(locale, { style: "long" }).format(value, unit);
      }
    }) ?? t(`activityAge.${n === 1 ? "one" : "many"}.${unit}`, { n });
    label = tryActivityFormat(() => {
      if (typeof Intl !== "undefined" && typeof Intl.NumberFormat === "function") {
        return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" }).format(n);
      }
    }) ?? t(`activityAge.short.${unit}`, { n });
  }
  return (
    <Text accessible accessibilityLabel={`${t("activity")}: ${accessibleAge}`} numberOfLines={1}
      style={{ color: p.muted, fontSize: 11, lineHeight: 15, flexShrink: 0, fontVariant: ["tabular-nums"] }}>
      {label}
    </Text>
  );
}

export function WorkspaceTrailing({ settings, p, diff, activityAt }: {
  settings: SidebarSettings; p: Palette; diff: Diff | null; activityAt: string | null;
}) {
  const { t } = useTranslation(rowDisplayText);
  if (settings.rowDisplay.trailing === "activity" && activityAt) return <Activity timestamp={activityAt} p={p} />;
  if (settings.rowLayout === "quiet" || settings.rowDisplay.trailing !== "diff" || !diff || diff.additions + diff.deletions === 0) return null;
  return (
    <View accessible accessibilityLabel={`${t("diff")}: +${diff.additions} −${diff.deletions}`} style={{ flexDirection: "row", alignItems: "center", flexShrink: 0, gap: 3 }}>
      <Icon name="FileDiff" size={11} color={p.muted} />
      <Text style={{ fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
        <Text style={{ color: p.success }}>+{shortCount(diff.additions)}</Text>
        <Text style={{ color: p.danger }}> −{shortCount(diff.deletions)}</Text>
      </Text>
    </View>
  );
}
