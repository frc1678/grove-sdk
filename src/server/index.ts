// Server side of a Grove app (everything under convex/).
export { groveAuthConfig, type GroveAuthProvider } from "./authConfig";
export {
  groveUser,
  groveUserFromIdentity,
  isCoach,
  isManager,
  MANAGER_ROLES,
  requireActiveUser,
  requireManager,
  requireRole,
  requireUser,
  roleAtLeast,
  ROLES,
  userInGroup,
  type GroveUser,
  type Role,
  type RosterRole,
  type Status,
} from "./identity";
export { optionalEnv, requireEnv } from "./env";
export { seasonYearForDate } from "./season";
export {
  ADDITIONAL_GROUPS,
  ALL_GROUPS,
  entryInGroup,
  isLeadRoleKey,
  LEAD_ROLES,
  LEADERSHIP_GROUP,
  leadRoleName,
  matchSubteamValue,
  normalizeLeadRoles,
  OUTREACH_LEADS_GROUP,
  CLEAN_LEADS_GROUP,
  PRIMARY_SUBTEAMS,
  ROLE_GROUPS,
  type LeadRoleKey,
  type SubteamMatch,
} from "./subteams";
export {
  applyRosterSnapshot,
  fetchGroveGroups,
  fetchGroveRoster,
  groveApiHeaders,
  groveRosterTable,
  groveSiteUrl,
  proposeIdentity,
  rosterEntryById,
  rosterEntryForUser,
  rosterEntryValidator,
  rosterForYear,
  rosterRoleValidator,
  rosterSnapshotValidator,
  type GroupVocabulary,
  type OptionalRosterField,
  type RosterEntry,
  type RosterSnapshot,
} from "./roster";
export { notifyGroveDeployed } from "./deployed";
export {
  groveHealthResponse,
  heartbeatHealth,
  reportGroveHealth,
  rosterSyncHealth,
  type GroveHealthComponent,
  type GroveHealthStatus,
} from "./health";
export {
  recordTutorialView,
  tutorialSeenVersion,
  tutorialViewsTable,
} from "./tutorial";
export { googleAccessToken, base64UrlEncode } from "./google";
export {
  groveSlack,
  sendSlackDm,
  slackApi,
  SlackApiError,
  slackMention,
  slackSender,
  slackToken,
  type GroveSlack,
  type GroveSlackApp,
  type SlackItem,
  type SlackMessage,
} from "./slack";
export {
  AUTO_ASSIGN_SCORE,
  findBestMatch,
  normalizeName,
  scoreMatch,
  SUGGEST_SCORE,
  type BestMatch,
  type ExternalMember,
  type MatchCandidate,
} from "./identityMatch";
