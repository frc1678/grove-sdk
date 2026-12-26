import { convexTest } from "convex-test";
import { defineSchema, defineTable } from "convex/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { groveUserFromIdentity } from "./identity";
import {
  applyRosterSnapshot,
  fetchGroveRoster,
  groveRosterTable,
  rosterEntryForUser,
  rosterForYear,
  rosterSnapshotValidator,
  type RosterSnapshot,
} from "./roster";

// The mirror table as an app would declare it in its schema. convex-test
// wants a module map that includes a _generated path; the SDK has no
// functions, so an empty stand-in is enough.
const schema = defineSchema({ groveRoster: groveRosterTable });
const modules = { "./_generated/api.js": () => Promise.resolve({}) };

const snapshot = (entries: Partial<RosterSnapshot["entries"][number]>[]): RosterSnapshot => ({
  year: 2027,
  years: [2027, 2026],
  entries: entries.map((entry, index) => ({
    entryId: `entry${index}`,
    name: `Person ${index}`,
    email: `p${index}@example.com`,
    altEmails: [],
    role: "student",
    year: 2027,
    additionalGroups: [],
    proposedDeletion: false,
    ...entry,
  })),
});

describe("roster mirror", () => {
  test("applyRosterSnapshot adds, updates, and removes for one season", async () => {
    const t = convexTest(schema, modules);
    const first = await t.run((ctx) =>
      applyRosterSnapshot(ctx, snapshot([{}, { entryId: "gone" }])),
    );
    expect(first).toEqual({ added: 2, updated: 0, removed: 0 });

    // A different season is untouched by a 2027 sync.
    await t.run((ctx) =>
      applyRosterSnapshot(ctx, {
        ...snapshot([{ entryId: "old", year: 2026 }]),
        year: 2026,
      }),
    );

    const second = await t.run((ctx) =>
      applyRosterSnapshot(ctx, snapshot([{ subteam: "Software Robot" }])),
    );
    expect(second).toEqual({ added: 0, updated: 1, removed: 1 });

    const rows = await t.run((ctx) => rosterForYear(ctx, 2027));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entryId: "entry0", subteam: "Software Robot" });
    expect(rows[0]).not.toHaveProperty("_id");
    expect(await t.run((ctx) => rosterForYear(ctx, 2026))).toHaveLength(1);
  });

  test("applyRosterSnapshot keeps only known lead roles and clears dropped ones", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      applyRosterSnapshot(ctx, snapshot([{ leadRoles: ["impact_award_lead", "not_a_role"] }, {}])),
    );
    let rows = await t.run((ctx) => rosterForYear(ctx, 2027));
    expect(rows.find((row) => row.entryId === "entry0")?.leadRoles).toEqual(["impact_award_lead"]);
    expect(rows.find((row) => row.entryId === "entry1")).not.toHaveProperty("leadRoles");

    // Stepping down from every role removes the field on the next sync.
    await t.run((ctx) => applyRosterSnapshot(ctx, snapshot([{ leadRoles: [] }, {}])));
    rows = await t.run((ctx) => rosterForYear(ctx, 2027));
    expect(rows.find((row) => row.entryId === "entry0")).not.toHaveProperty("leadRoles");

    // A mirror table without the column still syncs a snapshot that never
    // asked for lead roles.
    const { leadRoles: _dropped, ...withoutLeadRoles } = groveRosterTable.validator.fields;
    void _dropped;
    const older = convexTest(
      defineSchema({ groveRoster: defineTable(withoutLeadRoles).index("year", ["year"]).index("entryId", ["entryId"]) }),
      modules,
    );
    expect(await older.run((ctx) => applyRosterSnapshot(ctx, snapshot([{}])))).toEqual({
      added: 1,
      updated: 0,
      removed: 0,
    });
  });

  // Convex hands a function its arguments and its documents with their keys in
  // alphabetical order; convex-test keeps them as written, so both are sorted
  // here by hand.
  test("applyRosterSnapshot writes nothing when a person with lead roles is unchanged", async () => {
    const t = convexTest(schema, modules);
    const sorted = <T extends object>(value: T): T =>
      Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) as T;
    const [entry] = snapshot([{ leadRoles: ["captain"] }]).entries.map(sorted);
    await t.run((ctx) => ctx.db.insert("groveRoster", sorted({ ...entry, syncedAt: 1 })));
    expect(
      await t.run((ctx) => applyRosterSnapshot(ctx, { ...snapshot([]), entries: [entry] })),
    ).toEqual({ added: 0, updated: 0, removed: 0 });
  });

  test("rosterEntryForUser resolves by claim, then user id, then email or alt email", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      applyRosterSnapshot(
        ctx,
        snapshot([
          { entryId: "byClaim" },
          { entryId: "byUser", userId: "u2", email: "u2@example.com" },
          { entryId: "byAlt", email: "school@example.com", altEmails: ["home@example.com"] },
        ]),
      ),
    );
    const identity = (claims: Record<string, unknown>) =>
      groveUserFromIdentity({ subject: "u|s", issuer: "i", tokenIdentifier: "i|u|s", ...claims } as never);

    const viaClaim = await t.run((ctx) =>
      rosterEntryForUser(ctx, identity({ rosterEntryId: "byClaim" })),
    );
    expect(viaClaim?.entryId).toBe("byClaim");

    const viaUser = await t.run((ctx) =>
      rosterEntryForUser(ctx, { ...identity({}), userId: "u2" }),
    );
    expect(viaUser?.entryId).toBe("byUser");

    const viaAlt = await t.run((ctx) =>
      rosterEntryForUser(ctx, identity({ email: "Home@example.com" })),
    );
    expect(viaAlt?.entryId).toBe("byAlt");

    expect(await t.run((ctx) => rosterEntryForUser(ctx, identity({})))).toBeNull();
  });
});

test("the snapshot validator and the mirror table have the same fields", () => {
  const table = Object.keys(groveRosterTable.validator.fields)
    .filter((key) => key !== "syncedAt")
    .sort();
  const entry = Object.keys(rosterSnapshotValidator.fields.entries.element.fields).sort();
  expect(entry).toEqual(table);
});

describe("fetchGroveRoster", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("calls the Grove with the app key and renames id to entryId", async () => {
    vi.stubEnv("GROVE_SITE_URL", "https://grove.convex.site/, https://other.convex.site");
    vi.stubEnv("GROVE_APP_KEY", "grove_abc");
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          year: 2027,
          years: [2027],
          entries: [{ id: "e1", name: "A", email: "a@x", altEmails: [], role: "coach", year: 2027, additionalGroups: [], proposedDeletion: false }],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchGroveRoster(2027);
    expect(result.entries[0]).toMatchObject({ entryId: "e1", role: "coach" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    // No optional fields unless the app asks (see OptionalRosterField).
    expect(String(url)).toBe("https://grove.convex.site/api/v1/roster?year=2027");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer grove_abc");
  });

  // The Grove may add fields an older SDK's table doesn't have; writing
  // one would fail every insert, so only known columns survive.
  test("keeps the photo and drops fields the mirror table doesn't have", async () => {
    vi.stubEnv("GROVE_SITE_URL", "https://grove.convex.site");
    vi.stubEnv("GROVE_APP_KEY", "grove_abc");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            year: 2027,
            years: [2027],
            entries: [
              {
                id: "e1",
                name: "A",
                email: "a@x",
                altEmails: [],
                role: "student",
                year: 2027,
                additionalGroups: [],
                proposedDeletion: false,
                picture: "https://avatars.slack-edge.com/a.png",
                pronouns: "she/her",
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    // Not asked for: dropped even though the Grove sent it.
    const [plain] = (await fetchGroveRoster()).entries;
    expect(Object.keys(plain)).not.toContain("picture");
    const fetchMock = vi.mocked(fetch);
    expect(String(fetchMock.mock.calls[0][0])).not.toContain("include");

    const [entry] = (await fetchGroveRoster(undefined, { include: ["picture"] })).entries;
    expect(String(fetchMock.mock.calls[1][0])).toContain("include=picture");
    expect(entry.picture).toBe("https://avatars.slack-edge.com/a.png");
    expect(Object.keys(entry)).not.toContain("pronouns");
    expect(Object.keys(entry)).not.toContain("id");

    // Every field fetched exists on the validator an app's applySnapshot
    // mutation takes: an extra one is what would reject the whole sync.
    const fields = rosterSnapshotValidator.fields.entries.element.fields;
    expect(Object.keys(entry).filter((key) => !(key in fields))).toEqual([]);
    const snapshotOut = { year: 2027, years: [2027], entries: [entry] };
    const t = convexTest(schema, modules);
    await t.run((ctx) => applyRosterSnapshot(ctx, snapshotOut));
    const [mirrored] = await t.run((ctx) => rosterForYear(ctx, 2027));
    expect(mirrored.picture).toBe("https://avatars.slack-edge.com/a.png");
  });

  // An app's "New members" group reads this off the mirror.
  test("mirrors who is in their first season only when the app asks", async () => {
    vi.stubEnv("GROVE_SITE_URL", "https://grove.convex.site");
    vi.stubEnv("GROVE_APP_KEY", "grove_abc");
    const person = (id: string, firstSeason?: true) => ({
      id,
      name: id,
      email: `${id}@x`,
      altEmails: [],
      role: "student",
      year: 2027,
      additionalGroups: [],
      proposedDeletion: false,
      ...(firstSeason === true ? { firstSeason } : null),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            year: 2027,
            years: [2027],
            entries: [person("rookie", true), person("veteran")],
          }),
          { status: 200 },
        ),
      ),
    );
    // Not asked for: dropped even though the Grove sent it.
    for (const entry of (await fetchGroveRoster()).entries) {
      expect(Object.keys(entry)).not.toContain("firstSeason");
    }

    const snapshot = await fetchGroveRoster(undefined, { include: ["picture", "firstSeason"] });
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain("include=picture%2CfirstSeason");
    const fields = rosterSnapshotValidator.fields.entries.element.fields;
    for (const entry of snapshot.entries) {
      expect(Object.keys(entry).filter((key) => !(key in fields))).toEqual([]);
    }
    const t = convexTest(schema, modules);
    await t.run((ctx) => applyRosterSnapshot(ctx, snapshot));
    const mirrored = await t.run((ctx) => rosterForYear(ctx, 2027));
    expect(mirrored.filter((entry) => entry.firstSeason === true).map((entry) => entry.name)).toEqual([
      "rookie",
    ]);
  });

  // Trellis assigns season-plan tasks to whoever holds a handbook position.
  test("mirrors lead roles only when the app asks, keeping known keys", async () => {
    vi.stubEnv("GROVE_SITE_URL", "https://grove.convex.site");
    vi.stubEnv("GROVE_APP_KEY", "grove_abc");
    const person = (id: string, leadRoles?: unknown) => ({
      id,
      name: id,
      email: `${id}@x`,
      altEmails: [],
      role: "lead",
      year: 2027,
      additionalGroups: [],
      proposedDeletion: false,
      ...(leadRoles === undefined ? null : { leadRoles }),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            year: 2027,
            years: [2027],
            entries: [
              person("captain", ["strategy_lead", "captain", "captain"]),
              person("newer", ["outreach_coordinator", "software_scouting_lead"]),
              person("unknownOnly", ["role_from_the_future"]),
              person("none", []),
              person("garbled", "captain"),
              person("member"),
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    // Not asked for: dropped even though the Grove sent it, so an app whose
    // applySnapshot validator has no leadRoles keeps syncing.
    for (const entry of (await fetchGroveRoster()).entries) {
      expect(Object.keys(entry)).not.toContain("leadRoles");
    }
    expect(String(vi.mocked(fetch).mock.calls[0][0])).not.toContain("include");

    const snapshot = await fetchGroveRoster(undefined, { include: ["leadRoles"] });
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain("include=leadRoles");
    const byName = Object.fromEntries(snapshot.entries.map((entry) => [entry.name, entry]));
    expect(byName.captain.leadRoles).toEqual(["captain", "strategy_lead"]);
    expect(byName.newer.leadRoles).toEqual(["software_scouting_lead"]);
    for (const name of ["unknownOnly", "none", "garbled", "member"]) {
      expect(Object.keys(byName[name])).not.toContain("leadRoles");
    }

    const t = convexTest(schema, modules);
    await t.run((ctx) => applyRosterSnapshot(ctx, snapshot));
    const mirrored = await t.run((ctx) => rosterForYear(ctx, 2027));
    expect(
      Object.fromEntries(
        mirrored.filter((entry) => entry.leadRoles).map((entry) => [entry.name, entry.leadRoles]),
      ),
    ).toEqual({ captain: ["captain", "strategy_lead"], newer: ["software_scouting_lead"] });
  });

  test("surfaces a failed request", async () => {
    vi.stubEnv("GROVE_SITE_URL", "https://grove.convex.site");
    vi.stubEnv("GROVE_APP_KEY", "grove_abc");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 401 })));
    await expect(fetchGroveRoster()).rejects.toThrow(/401/);
  });
});
