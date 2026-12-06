import { z } from "zod";

export const ROW_FIELDS = [
  ["branch", "GitBranch"],
  ["project", "Folder"],
  ["host", "Server"],
  ["changeRequest", "GitPullRequest"],
  ["services", "Globe"],
  ["labels", "Tag"],
] as const;

export const CHECK_MODES = ["iconAndText", "icon", "hidden"] as const;

export const rowDisplaySchema = z.object({
  branch: z.boolean().default(true),
  project: z.boolean().default(true),
  // Automatic follows the grouping; a deliberate row preference overrides it in every view.
  host: z.boolean().nullable().default(null),
  changeRequest: z.boolean().default(true),
  services: z.boolean().default(true),
  labels: z.boolean().default(true),
  checks: z.enum(CHECK_MODES).default("iconAndText"),
  trailing: z.enum(["diff", "activity", "none"]).default("activity"),
});

export type RowDisplay = z.infer<typeof rowDisplaySchema>;
export const DEFAULT_ROW_DISPLAY = rowDisplaySchema.parse({});

export function showHostInRow(display: RowDisplay, grouping: "status" | "project" | "host"): boolean {
  return display.host ?? grouping !== "host";
}

export function needsWorkspaceDetails(display: RowDisplay): boolean {
  return display.changeRequest || display.services || display.checks !== "hidden" || display.trailing === "activity";
}

export type CheckState = "passed" | "running" | "failed";
export type ChangeState = "open" | "draft" | "merged" | "closed";

export interface WorkspaceDetails {
  activityAt: string | null;
  changeRequest: { number: number; url: string; state: ChangeState } | null;
  checks: CheckState | null;
  service: { name: string; unhealthy: boolean } | null;
}

interface WorkspaceDetailsSource {
  activityAt: string | null;
  githubRuntime?: {
    pullRequest?: {
      number?: number;
      url: string;
      state: string;
      isMerged: boolean;
      isDraft?: boolean;
      checks?: readonly { status: string }[];
      checksStatus?: string;
    } | null;
  } | null;
  scripts?: readonly { scriptName: string; lifecycle: string; type?: string; health: string | null }[];
}

/** Reduce daemon data to the handful of values the sidebar really displays. */
export function workspaceDetails(source: WorkspaceDetailsSource): WorkspaceDetails {
  const pr = source.githubRuntime?.pullRequest;
  const number = pr?.number ?? Number(pr?.url.match(/\/(?:pull|merge_requests|pull-requests|pulls)\/(\d+)(?:[/?#]|$)/)?.[1]);
  const state = pr?.state.toLowerCase();
  let service: WorkspaceDetails["service"] = null;
  for (const script of source.scripts ?? []) {
    if (script.lifecycle !== "running" || script.type !== "service") continue;
    const unhealthy = script.health === "unhealthy";
    if (!service || unhealthy) service = { name: script.scriptName, unhealthy };
    if (unhealthy) break;
  }
  const checks = pr?.checks;
  const summary = pr?.checksStatus;
  const checkState = checks?.length
    ? checks.some((check) => check.status === "failure") ? "failed"
      : checks.some((check) => check.status === "pending") ? "running" : "passed"
    : summary === "failure" ? "failed" : summary === "pending" ? "running" : summary === "success" ? "passed" : null;
  return {
    activityAt: source.activityAt,
    changeRequest: pr && Number.isSafeInteger(number) && number > 0 && /^https?:\/\/[^\s/]+/i.test(pr.url)
      ? { number, url: pr.url, state: pr.isMerged || state === "merged" ? "merged" : state === "closed" ? "closed" : pr.isDraft ? "draft" : "open" }
      : null,
    checks: checkState,
    service,
  };
}

export function sameWorkspaceDetails(a: WorkspaceDetails, b: WorkspaceDetails): boolean {
  return a.activityAt === b.activityAt && a.checks === b.checks &&
    a.changeRequest?.number === b.changeRequest?.number && a.changeRequest?.url === b.changeRequest?.url &&
    a.changeRequest?.state === b.changeRequest?.state && a.service?.name === b.service?.name &&
    a.service?.unhealthy === b.service?.unhealthy;
}

/** Return a whole unit so a timestamp doesn't need a re-render for every second. */
export function activityAge(timestamp: string | null, now: number): { value: number; unit: "minute" | "hour" | "day" } | null {
  const since = timestamp ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(since)) return null;
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  if (minutes < 60) return { value: -minutes, unit: "minute" };
  if (minutes < 1440) return { value: -Math.floor(minutes / 60), unit: "hour" };
  return { value: -Math.floor(minutes / 1440), unit: "day" };
}
