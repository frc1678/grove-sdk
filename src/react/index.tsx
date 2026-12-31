// React side of a Grove app.
export {
  GroveProvider,
  useGrove,
  useGroveQuery,
  type GroveContextValue,
  type GroveProviderProps,
} from "./provider";
export {
  AUTH_PROBLEM_DELAY_MS,
  groveSignInUrl,
  PendingScreen,
  RequireSignedIn,
  Spinner,
  useMe,
} from "./guards";
// useQuery with a head start: the answer from the person's last visit,
// straight off the device, until the live one arrives.
export { useCachedQuery } from "./useCachedQuery";
export { DevSignIn } from "./DevSignIn";
// A person's photo, or their initials.
export { GroveAvatar, initials, type GroveAvatarSize } from "./GroveAvatar";
export { GroveIcon } from "./GroveIcon";
// A tap-to-open explanation, for where a hover tooltip would have gone.
export { GroveHint } from "./GroveHint";
// The app bar every Grove app shares: mark, name and version; the page's
// name in the middle on a phone; one menu for the nav and everything else.
export {
  GroveShell,
  isNavActive,
  sectionName,
  type GroveGuest,
  type GroveLinkProps,
  type GroveNavItem,
  type GroveShellProps,
  type GroveTheme,
} from "./GroveShell";
// The Notion-style bar over a table: search, Filter, Sort, Group, •••, and
// what is active as chips.
export {
  TableToolbar,
  type TableToolbarProps,
  type ToolbarFilter,
  type ToolbarGroup,
  type ToolbarOption,
  type ToolbarSort,
} from "./TableToolbar";
// Spreadsheet behaviour on any table: select cells and ranges, drag the
// corner to fill, copy and paste with Sheets, Excel and Notion.
export {
  parseNumber,
  parseOption,
  parseText,
  ROW_CELL,
  useCellGrid,
  type CellChange,
  type CellGrid,
  type CellGridColumn,
  type CellGridOptions,
  type CellParser,
  type ParseResult,
} from "./cellGrid";
export {
  GroveMenu,
  GroveMenuItem,
  GroveMenuLabel,
  GroveMenuSeparator,
  useCloseMenu,
} from "./GroveMenu";
// A page's title (into the app bar while the nav is folded away) and its
// one-line description and buttons.
export { PageHeader, PageTitle, type NavBreakpoint } from "./PageTitle";
// The shared Settings layout (left sidebar on desktop, section picker on phones),
// row primitives, and Roster mirror card.
export {
  GroveSettings,
  resolveSettingsSection,
  RosterMirrorCard,
  SettingsCard,
  SettingsRow,
  type GroveSettingsProps,
  type GroveSettingsSection,
  type RosterMirrorCardProps,
  type RosterSyncRecord,
  type SettingsCardProps,
  type SettingsRowProps,
} from "./GroveSettings";
// For apps that draw their own header instead of using GroveShell: wrap
// the layout in TutorialProvider and drop TutorialButton in the header.
export { TutorialButton, TutorialProvider } from "./tutorialChrome";
export { useOpenChangelog, useOpenTutorials, useReopenTutorial, useTutorialsBadge } from "./tutorialSlot";
// Hands-on tutorials, run in tutorial mode where nothing is saved (see
// ../tutorials and ../sandbox).
export {
  defineTutorials,
  GroveTutorials,
  practice,
  TutorialRunner,
  tutorialsFor,
  useTutorialMode,
  useTutorialProgress,
  type GroveTutorialsProps,
  type Tutorial,
  type TutorialRunnerProps,
  type TutorialScript,
  type TutorialStep,
  type TutorialUntil,
} from "../tutorials";
export {
  PRACTICE_PREFIX,
  Sandbox,
  SandboxConvexClient,
  TutorialModeError,
  type SandboxEffect,
  type SandboxEvent,
  type SandboxTools,
} from "../sandbox";
export { GroveTutorial, type GroveTutorialProps } from "./GroveTutorial";
// The guided tour: steps that walk through the app itself (see GroveTour.tsx
// for the data-tour names the shell and toolbar carry).
export { GroveTour, type TourStep } from "./GroveTour";
// "Report a problem". GroveProvider already wraps the app in the provider
// and GroveShell shows the button; apps with their own header place
// ReportProblemButton themselves.
export {
  ReportProblemButton,
  ReportProvider,
  useReportContext,
  useReportProblem,
  type ReportProviderProps,
} from "../report";
// Usage counts. GroveProvider records page views; call useGroveEvent (or
// trackGroveEvent outside React) for the actions worth counting.
export { trackGroveEvent, useGroveEvent } from "../usage";
// The Vxx.yy badge. Pass it the string from the app's src/app-version.ts.
export { GroveVersionBadge } from "./VersionBadge";
export { type ChangelogEntry, type TutorialSlide } from "./tutorialState";
export {
  groveApi,
  type FeedbackSubmission,
  type GroveAppCard,
  type GroveRosterEntry,
  type Me,
  type Role,
  type Status,
  type TutorialProgress,
} from "./api";
export { suppressUnloadPrompts, useUnsavedWarning } from "./unloadPrompt";
export { startSendingFile, whileSendingFile } from "../tutorials/sendingFile";
// "Chime was updated. Reload". GroveShell already does this; for a page
// that draws its own header.
export { ConnectionNotice } from "./ConnectionNotice";
export { useUpdateNotice } from "./updateNotice";
// A part of the app in a file of its own, and what to do when that file
// does not come: a deploy replaced it, or the network dropped.
export { ChunkError, groveLazy, type ChunkErrorProps, type GroveLazy, type GroveLazyOptions } from "./groveLazy";
export { ChunkLoadError, loadChunk, type ChunkTrouble, type LoadChunkOptions } from "./loadChunk";
