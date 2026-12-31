import { useState, type ComponentType, type ReactNode } from "react";
import { GroveMenu, GroveMenuItem, GroveMenuLabel, GroveMenuSeparator } from "./GroveMenu";
import type { GroveLinkProps } from "./GroveShell";
import { ChevronDownIcon, RefreshIcon } from "./icons";
import { PageHeader } from "./PageTitle";

// The shared Settings layout for every Grove app:
//
// - From md up: a left sidebar (13rem) with grouped sections, and the active
//   section on the right (capped for comfortable reading).
// - Below md (phones): a full-width section picker dropdown at the top so
//   apps with 6–12 sections stay one-handed and never clip off-screen.
// - Apps with only one visible section skip the sidebar and picker cleanly.
//
// Works with either nested router links (`link={Link}` + `children={<Outlet />}`)
// or declarative sections (`content` + `active` + `onSelect`).

export type GroveSettingsSection = {
  /** Stable slug used in URLs and selection state (e.g. "general", "slack", "screens"). */
  key: string;
  /** Visible section name in the sidebar and phone picker. */
  label: string;
  /** Optional group heading (standard order: "Personal", "General", "Integrations", "System"). */
  group?: string;
  /** Optional 16px icon beside the label. */
  icon?: ReactNode;
  /** Optional count or status badge aligned to the right. */
  badge?: ReactNode;
  /** Explicit router path when `link` is passed; defaults to `${basePath}/${key}`. */
  to?: string;
  /** Hide this section from navigation and selection (e.g. manager-only sections). */
  hidden?: boolean;
  /** Optional section body; rendered when `children` is omitted. */
  content?: ReactNode;
  /** Optional `data-tour` target on the nav item. */
  tour?: string;
};

export type GroveSettingsProps = {
  /** Page heading; defaults to "Settings". */
  title?: ReactNode;
  /** Optional PageHeader subtitle. */
  subtitle?: ReactNode;
  /** Optional PageHeader actions. */
  actions?: ReactNode;
  /** Ordered list of settings sections. Hidden sections are filtered out automatically. */
  sections: readonly GroveSettingsSection[];
  /** Currently active section key. Falls back to the first visible section. */
  active?: string;
  /** Called when the user picks a section (used when `link` is not provided). */
  onSelect?: (key: string) => void;
  /** Router Link component (e.g. React Router's `Link`) for URL-based navigation. */
  link?: ComponentType<GroveLinkProps>;
  /** Base path for generated links; defaults to "/settings". */
  basePath?: string;
  /** Max width of the active section's content column; defaults to "4xl". */
  width?: "3xl" | "4xl" | "full";
  /** Rendered in the right pane (e.g. `<Outlet />`); takes precedence over `section.content`. */
  children?: ReactNode;
};

const CONTENT_WIDTH = {
  "3xl": "max-w-3xl",
  "4xl": "max-w-4xl",
  full: "max-w-none",
} as const;

type GroupedSections = {
  label: string | undefined;
  items: GroveSettingsSection[];
};

function groupSections(sections: readonly GroveSettingsSection[]): GroupedSections[] {
  const groups: GroupedSections[] = [];
  const byLabel = new Map<string | undefined, GroupedSections>();
  for (const section of sections) {
    let bucket = byLabel.get(section.group);
    if (bucket === undefined) {
      bucket = { label: section.group, items: [] };
      byLabel.set(section.group, bucket);
      groups.push(bucket);
    }
    bucket.items.push(section);
  }
  return groups;
}

/**
 * Picks the visible section matching `requested` (or hash/slug), falling back
 * to the first visible section. Returns `undefined` when every section is hidden.
 */
export function resolveSettingsSection(
  sections: readonly GroveSettingsSection[],
  requested?: string | null,
): GroveSettingsSection | undefined {
  const visible = sections.filter((section) => section.hidden !== true);
  if (visible.length === 0) return undefined;
  if (requested) {
    const exact = visible.find((section) => section.key === requested);
    if (exact !== undefined) return exact;
  }
  return visible[0];
}

export function GroveSettings({
  title = "Settings",
  subtitle,
  actions,
  sections,
  active,
  onSelect,
  link: Link,
  basePath = "/settings",
  width = "4xl",
  children,
}: GroveSettingsProps) {
  const visible = sections.filter((section) => section.hidden !== true);
  const current = resolveSettingsSection(visible, active);
  const groups = groupSections(visible);
  const hasGroupHeadings = groups.some((group) => group.label !== undefined);
  const cleanBase = basePath.replace(/\/$/, "");
  const hrefFor = (section: GroveSettingsSection) => section.to ?? `${cleanBase}/${section.key}`;
  const body = children ?? current?.content ?? null;

  if (visible.length <= 1) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-5">
        <PageHeader title={title} subtitle={subtitle} actions={actions} />
        <div className={`grid min-w-0 grid-cols-1 gap-5 ${CONTENT_WIDTH[width]}`}>{body}</div>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <PageHeader title={title} subtitle={subtitle} actions={actions} />

      <div className="grid min-w-0 grid-cols-1 gap-5 md:grid-cols-[13rem_minmax(0,1fr)] md:items-start md:gap-8">
        {/* Phone (< md): one-handed dropdown picker showing the active section */}
        <div className="min-w-0 md:hidden">
          <GroveMenu
            align="start"
            label={`Settings section: ${current?.label ?? "Settings"}`}
            button={
              <>
                {current?.icon !== undefined && (
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-4">
                    {current.icon}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-left">{current?.label ?? "Settings"}</span>
                {current?.badge !== undefined && <span className="shrink-0">{current.badge}</span>}
                <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
              </>
            }
            buttonClassName="flex h-10 w-full min-w-0 items-center gap-2 rounded-lg border bg-background px-3 text-sm font-medium text-foreground hover:bg-accent"
            panelClassName="w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-xl"
          >
            {groups.map((group, groupIndex) => (
              <div key={group.label ?? `group-${groupIndex}`} role="none">
                {groupIndex > 0 && <GroveMenuSeparator />}
                {hasGroupHeadings && group.label !== undefined && <GroveMenuLabel>{group.label}</GroveMenuLabel>}
                {group.items.map((section) => {
                  const isActive = section.key === current?.key;
                  if (Link !== undefined) {
                    return (
                      <GroveMenuItem
                        key={section.key}
                        icon={section.icon}
                        trailing={section.badge}
                        active={isActive}
                        tour={section.tour}
                        render={(itemProps) => <Link to={hrefFor(section)} {...itemProps} />}
                      >
                        {section.label}
                      </GroveMenuItem>
                    );
                  }
                  return (
                    <GroveMenuItem
                      key={section.key}
                      icon={section.icon}
                      trailing={section.badge}
                      active={isActive}
                      tour={section.tour}
                      onSelect={() => onSelect?.(section.key)}
                    >
                      {section.label}
                    </GroveMenuItem>
                  );
                })}
              </div>
            ))}
          </GroveMenu>
        </div>

        {/* Desktop (md+): grouped sidebar */}
        <nav aria-label="Settings sections" className="hidden min-w-0 md:sticky md:top-[calc(var(--grove-header,3.5rem)+1.25rem)] md:grid md:content-start md:gap-4">
          {groups.map((group, groupIndex) => (
            <div key={group.label ?? `group-${groupIndex}`} className="grid min-w-0 grid-cols-1 gap-0.5">
              {hasGroupHeadings && group.label !== undefined && (
                <h2 className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">{group.label}</h2>
              )}
              <ul className="grid min-w-0 grid-cols-1 gap-0.5">
                {group.items.map((section) => {
                  const isActive = section.key === current?.key;
                  const itemClasses = `flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                    isActive
                      ? "bg-accent font-medium text-accent-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  }`;
                  const inner = (
                    <>
                      {section.icon !== undefined && (
                        <span className="flex size-4 shrink-0 items-center justify-center [&>svg]:size-4">
                          {section.icon}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate">{section.label}</span>
                      {section.badge !== undefined && <span className="shrink-0">{section.badge}</span>}
                    </>
                  );
                  return (
                    <li key={section.key} className="min-w-0">
                      {Link !== undefined ? (
                        <Link
                          to={hrefFor(section)}
                          aria-current={isActive ? "page" : undefined}
                          data-tour={section.tour}
                          className={itemClasses}
                        >
                          {inner}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          aria-current={isActive ? "page" : undefined}
                          data-tour={section.tour}
                          onClick={() => onSelect?.(section.key)}
                          className={itemClasses}
                        >
                          {inner}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className={`grid min-w-0 grid-cols-1 gap-5 ${CONTENT_WIDTH[width]}`}>{body}</div>
      </div>
    </div>
  );
}

export type SettingsCardProps = {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Render children with hairline row dividers (use with `<SettingsRow>`). */
  divided?: boolean;
  id?: string;
  tour?: string;
  className?: string;
  children: ReactNode;
};

/**
 * A titled card inside a Settings section. Keep descriptions to one concise
 * sentence; per-control details belong on each `<SettingsRow hint="…">`.
 */
export function SettingsCard({
  title,
  description,
  actions,
  divided = false,
  id,
  tour,
  className,
  children,
}: SettingsCardProps) {
  return (
    <section
      id={id}
      data-tour={tour}
      className={`grid min-w-0 grid-cols-1 gap-3 rounded-xl border bg-card p-4 text-card-foreground sm:p-5 ${className ?? ""}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h2 className="text-base leading-snug font-semibold">{title}</h2>
          {description !== undefined && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions !== undefined && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className={divided ? "grid min-w-0 grid-cols-1 divide-y" : "grid min-w-0 grid-cols-1 gap-3"}>{children}</div>
    </section>
  );
}

export type SettingsRowProps = {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
};

/**
 * One setting row: label and optional one-line hint on the left, control on
 * the right, stacking cleanly at phone widths.
 */
export function SettingsRow({ label, hint, htmlFor, className, children }: SettingsRowProps) {
  return (
    <div className={`flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0 ${className ?? ""}`}>
      <div className="grid min-w-0 flex-1 basis-56 gap-0.5">
        {htmlFor !== undefined ? (
          <label htmlFor={htmlFor} className="text-sm font-medium">
            {label}
          </label>
        ) : (
          <span className="text-sm font-medium">{label}</span>
        )}
        {hint !== undefined && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

export type RosterSyncRecord = {
  syncedAt: number;
  year: number;
  added: number;
  updated: number;
  removed: number;
  error?: string | null;
};

export type RosterMirrorCardProps = {
  /** Result of `useQuery(api.grove.lastSync)`. */
  lastSync: RosterSyncRecord | null | undefined;
  /** Runs `syncNow({})`. */
  onSync: () => Promise<{ added: number; updated: number; removed: number } | void>;
  /** Optional success handler (e.g. `toast.success`). */
  onSuccess?: (message: string) => void;
  /** Optional error handler (e.g. `toast.error`). */
  onError?: (error: unknown) => void;
  title?: ReactNode;
  description?: ReactNode;
  /** Optional extra content rendered below the sync button. */
  children?: ReactNode;
};

/**
 * Standard "Roster mirror" settings card shared by every Grove app, replacing
 * the copy-pasted sync card in each app's settings page.
 */
export function RosterMirrorCard({
  lastSync,
  onSync,
  onSuccess,
  onError,
  title = "Roster mirror",
  description = "Refreshed hourly from the Grove and whenever the Grove reports a change.",
  children,
}: RosterMirrorCardProps) {
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const handleSync = async () => {
    setRunning(true);
    setFeedback(null);
    try {
      const result = await onSync();
      const message =
        result !== undefined
          ? `Synced: ${result.added} added, ${result.updated} updated, ${result.removed} removed`
          : "Roster synced";
      if (onSuccess !== undefined) onSuccess(message);
      else setFeedback({ kind: "ok", text: message });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sync failed";
      if (onError !== undefined) onError(error);
      else setFeedback({ kind: "error", text: message });
    } finally {
      setRunning(false);
    }
  };

  return (
    <SettingsCard title={title} description={description}>
      <div className="grid min-w-0 grid-cols-1 gap-3 text-sm">
        {lastSync === undefined ? (
          <p className="text-muted-foreground">Loading sync status…</p>
        ) : lastSync === null ? (
          <p className="text-muted-foreground">Never synced.</p>
        ) : (
          <p className="min-w-0 break-words">
            Last sync {new Date(lastSync.syncedAt).toLocaleString()} for {lastSync.year}:{" "}
            {lastSync.error ? (
              <span className="text-destructive">failed — {lastSync.error}</span>
            ) : (
              `${lastSync.added} added, ${lastSync.updated} updated, ${lastSync.removed} removed`
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={running}
            onClick={() => void handleSync()}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
          >
            <RefreshIcon className={`size-4 ${running ? "animate-spin" : ""}`} />
            {running ? "Syncing…" : "Sync now"}
          </button>
          {feedback !== null && (
            <span className={feedback.kind === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {feedback.text}
            </span>
          )}
        </div>
        {children}
      </div>
    </SettingsCard>
  );
}
