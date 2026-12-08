import { describe, expect, test } from "vitest";
import {
  ADDITIONAL_GROUPS,
  ALL_GROUPS,
  CLEAN_LEADS_GROUP,
  entryInGroup,
  isLeadRoleKey,
  LEAD_ROLES,
  leadRoleName,
  matchSubteamValue,
  normalizeLeadRoles,
} from "./subteams";

describe("the Clean Leads group", () => {
  test("is one of the additional groups", () => {
    expect(ADDITIONAL_GROUPS).toContain(CLEAN_LEADS_GROUP);
    expect(entryInGroup(CLEAN_LEADS_GROUP, { subteam: "Hardware Design", additionalGroups: [CLEAN_LEADS_GROUP] })).toBe(true);
  });

  test("a sheet's “clean leads” cell is Clean Leads, not Leadership", () => {
    expect(matchSubteamValue("Clean Leads")).toEqual({ kind: "additional", name: "Clean Leads" });
    expect(matchSubteamValue("clean 15 lead")).toEqual({ kind: "additional", name: "Clean Leads" });
    expect(matchSubteamValue("Leadership")).toEqual({ kind: "additional", name: "Leadership" });
    expect(matchSubteamValue("leads")).toEqual({ kind: "additional", name: "Leadership" });
  });
});

describe("lead roles", () => {
  test("are the handbook's nine Student Leadership positions, in order", () => {
    expect(LEAD_ROLES.map((role) => role.key)).toEqual([
      "captain",
      "hardware_design_lead",
      "hardware_fabrication_lead",
      "hardware_electrical_lead",
      "software_robot_lead",
      "software_scouting_lead",
      "strategy_lead",
      "business_media_lead",
      "impact_award_lead",
    ]);
    expect(leadRoleName("business_media_lead")).toBe("Business & Media Lead");
    expect(leadRoleName("captain")).toBe("Captain");
    expect(new Set(LEAD_ROLES.map((role) => role.name)).size).toBe(LEAD_ROLES.length);
  });

  test("leave out outreach coordinators and are not groups", () => {
    expect(LEAD_ROLES.some((role) => /outreach/i.test(role.key + role.name))).toBe(false);
    for (const role of LEAD_ROLES) expect(ALL_GROUPS).not.toContain(role.name);
  });

  test("isLeadRoleKey accepts keys only", () => {
    expect(isLeadRoleKey("strategy_lead")).toBe(true);
    expect(isLeadRoleKey("Strategy Lead")).toBe(false);
    expect(isLeadRoleKey("outreach_coordinator")).toBe(false);
    expect(isLeadRoleKey("")).toBe(false);
  });

  test("normalizeLeadRoles drops unknown keys and duplicates and sorts", () => {
    expect(
      normalizeLeadRoles(["strategy_lead", "mystery_lead", "captain", "strategy_lead"]),
    ).toEqual(["captain", "strategy_lead"]);
    expect(normalizeLeadRoles([])).toEqual([]);
  });
});
