import { expect, test } from "vitest";
import { upsertSessionEntryCore } from "../config/sessions/session-accessor.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { setCanonicalUserPreferences } from "../state/user-preferences.js";
import { setUserProfileRole } from "../state/user-profile-writes.worker.js";
import {
  attachGatewayLocalUserIngress,
  prepareGatewayLocalUserIngress,
} from "./local-user-ingress.js";
import { createDirectChatContext } from "./server-chat.agent-events.test-helpers.js";
import { SessionMutationAuthorizationChangedError } from "./session-mutation-authorization-error.js";
import { loadSessionProfilePreferences } from "./session-profile-preferences.js";
import { resolveSessionMutationAuthorizationAsync } from "./session-sharing-authorization-async.js";
import { createProfileSessionEntryFilter } from "./session-sharing.js";
import {
  canReceivePreparedSessionEvent,
  roleClient,
  rolePolicyConfig,
} from "./session-sharing.test-utils.js";
import {
  directSessionReq,
  getGatewayConfigModule,
  seedLinearSessionTranscript,
  setupGatewaySessionsTestHarness,
} from "./test/server-sessions.test-helpers.js";

const { createSessionStoreDir } = setupGatewaySessionsTestHarness();

test("private sessions outcome matrix", async () => {
  const { storePath } = await createSessionStoreDir();
  const base = (await getGatewayConfigModule()).getRuntimeConfig();
  const roles = rolePolicyConfig().gateway!.roles!;
  const cfg: OpenClawConfig = {
    ...base,
    // Roles cap connection scopes, so admins need an admin-scoped role (as on a real gateway).
    gateway: {
      roles: {
        ...roles,
        definitions: {
          ...roles.definitions,
          administrator: { sessions: { others: "write" }, agents: "*", scopes: ["operator.admin"] },
          "administrator-none": {
            sessions: { others: "none" },
            agents: "*",
            scopes: ["operator.admin"],
          },
        },
      },
    },
    session: {
      ...base.session,
      sharing: { ...base.session?.sharing, defaultVisibility: "private" },
    },
  };
  const context = { getRuntimeConfig: () => cfg };
  const profiles = {
    A: roleClient("write", "private-matrix-a"),
    B: roleClient("write", "private-matrix-b"),
    C: roleClient("write", "private-matrix-c"),
    D: roleClient("write", "private-matrix-d"),
    E: roleClient("write", "private-matrix-e"),
  };
  profiles.D.connect.scopes = ["operator.admin"];
  profiles.E.connect.scopes = ["operator.admin"];
  const profileId = (profile: keyof typeof profiles) =>
    profiles[profile].authenticatedUserProfile!.profileId;
  setUserProfileRole(profileId("D"), "administrator");
  setUserProfileRole(profileId("E"), "administrator");

  attachGatewayLocalUserIngress(
    profiles.A,
    prepareGatewayLocalUserIngress({
      authenticatedUserExpected: true,
      profile: { profileId: profileId("A"), displayName: "Matrix A" },
      isLocalClient: false,
    }),
  );
  await setCanonicalUserPreferences(profileId("E"), { "sessions.showOthersPrivate": true });
  await loadSessionProfilePreferences(profileId("E"));

  const canSend = async (client: typeof profiles.A, key: string) => {
    const admission = await resolveSessionMutationAuthorizationAsync({
      client,
      method: "chat.send",
      requestParams: { sessionKey: key },
      context: createDirectChatContext({ getRuntimeConfig: () => cfg }),
    });
    admission.authorization?.release?.();
    return admission.error === null;
  };
  const shared = await directSessionReq<{ key: string }>(
    "sessions.create",
    { key: "agent:main:dashboard:private-matrix-shared", visibility: "shared" },
    { client: profiles.A, context },
  );
  expect(shared.ok, JSON.stringify(shared.error)).toBe(true);

  const created = await directSessionReq<{
    key: string;
    entry: { sessionId: string; visibility?: string };
  }>(
    "sessions.create",
    { key: "agent:main:dashboard:private-matrix" },
    { client: profiles.A, context },
  );
  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  const sessionKey = created.payload!.key;
  expect(created.payload?.entry).toMatchObject({ visibility: "draft" });
  expect(
    await directSessionReq(
      "session.members.add",
      { sessionKey, identityId: profileId("B") },
      { client: profiles.A, context },
    ),
  ).toMatchObject({ ok: true });
  await seedLinearSessionTranscript({
    agentId: "main",
    contents: ["private matrix history"],
    sessionId: created.payload!.entry.sessionId,
    sessionKey,
    storePath,
  });

  type MatrixRow = {
    listed: boolean;
    describe: boolean;
    history: boolean;
    event: boolean;
    send: boolean;
    usageLogs: boolean;
  };
  const rows = {} as Record<keyof typeof profiles, MatrixRow>;
  for (const profile of ["A", "B", "C", "D", "E"] as const) {
    const client = profiles[profile];
    const listed = await directSessionReq<{ sessions: Array<{ key: string }> }>(
      "sessions.list",
      { agentId: "main" },
      { client, context },
    );
    const described = await directSessionReq<{ session: { key: string } | null }>(
      "sessions.describe",
      { key: sessionKey },
      { client, context },
    );
    const history = await directSessionReq<{ messages: unknown[] }>(
      "sessions.get",
      { key: sessionKey },
      { client, context },
    );
    // Usage logs return transcript text by key, so they follow the history rule.
    const usageLogs = await directSessionReq<{ logs: unknown[] }>(
      "sessions.usage.logs",
      { key: sessionKey },
      { client, context },
    ).catch((error: unknown) => {
      if (!(error instanceof SessionMutationAuthorizationChangedError) || profile !== "C") {
        throw error;
      }
      expect(error.error.code).toBe("INVALID_REQUEST");
      return undefined;
    });
    const row = {
      listed: listed.payload?.sessions.some((session) => session.key === sessionKey) ?? false,
      describe: described.payload?.session !== null,
      history: (history.payload?.messages.length ?? 0) > 0,
      event: await canReceivePreparedSessionEvent({
        cfg,
        client,
        sessionKeys: [sessionKey],
        agentId: "main",
        event: "session.message",
      }),
      send: await canSend(client, sessionKey),
      usageLogs: (usageLogs?.payload?.logs.length ?? 0) > 0,
    };
    rows[profile] = row;
    console.log(
      `${profile} | ${row.listed ? "yes" : "no"} | ${row.describe ? "yes" : "no"} | ${row.history ? "yes" : "no"} | ${row.event ? "yes" : "no"} | ${row.send ? "yes" : "no"} | ${row.usageLogs ? "yes" : "no"}`,
    );
  }

  expect(rows).toEqual({
    A: { listed: true, describe: true, history: true, event: true, send: true, usageLogs: true },
    B: { listed: true, describe: true, history: true, event: true, send: true, usageLogs: true },
    C: {
      listed: false,
      describe: false,
      history: false,
      event: false,
      send: false,
      usageLogs: false,
    },
    D: { listed: false, describe: true, history: true, event: false, send: true, usageLogs: true },
    E: { listed: true, describe: true, history: true, event: true, send: true, usageLogs: true },
  });
  await expect(
    directSessionReq(
      "sessions.usage.timeseries",
      { key: sessionKey },
      { client: profiles.C, context },
    ),
  ).rejects.toMatchObject({ error: { code: "INVALID_REQUEST" } });
  const usageListed = async (profile: keyof typeof profiles) =>
    (
      await directSessionReq<{ sessions: Array<{ key: string }> }>(
        "sessions.usage",
        { agentId: "main" },
        { client: profiles[profile], context },
      )
    ).payload?.sessions.some((session) => session.key === sessionKey) ?? false;
  expect(await usageListed("B"), "usage listed B").toBe(true);
  expect(await usageListed("C"), "usage listed C").toBe(false);

  const page = await directSessionReq<{ sessions: Array<{ key: string }> }>(
    "sessions.list",
    { agentId: "main", limit: 1 },
    { client: profiles.D, context },
  );
  expect(page.payload?.sessions).toHaveLength(1);
  expect(page.payload?.sessions[0]?.key).toBe(shared.payload?.key);

  const profilelessAdmin = {
    connect: { scopes: ["operator.admin"] },
  } as (typeof profiles)["D"];
  const profilelessList = await directSessionReq<{ sessions: Array<{ key: string }> }>(
    "sessions.list",
    { agentId: "main" },
    { client: profilelessAdmin, context },
  );
  expect(profilelessList.payload?.sessions.some((session) => session.key === sessionKey)).toBe(
    true,
  );
  expect(
    await canReceivePreparedSessionEvent({
      cfg,
      client: profilelessAdmin,
      sessionKeys: [sessionKey],
      agentId: "main",
      event: "session.message",
    }),
  ).toBe(true);

  // An inherited-private child (e.g. a subagent spawned by invited member B) stays reachable
  // for members of its private root; uninvited profiles still see nothing.
  const childKey = "agent:main:dashboard:private-matrix-child";
  await upsertSessionEntryCore(
    { agentId: "main", sessionKey: childKey, storePath },
    {
      sessionId: "private-matrix-child-session",
      updatedAt: Date.now(),
      createdActor: { type: "human", source: "profile", id: profileId("A") },
      visibility: "draft",
      privateAccessRoot: sessionKey,
      parentSessionKey: sessionKey,
    },
  );
  const childListed = async (profile: keyof typeof profiles) =>
    (
      await directSessionReq<{ sessions: Array<{ key: string }> }>(
        "sessions.list",
        { agentId: "main" },
        { client: profiles[profile], context },
      )
    ).payload?.sessions.some((session) => session.key === childKey) ?? false;
  expect(await childListed("B"), "child listed B").toBe(true);
  expect(await childListed("C")).toBe(false);
  const childEvent = (profile: keyof typeof profiles) =>
    canReceivePreparedSessionEvent({
      cfg,
      client: profiles[profile],
      sessionKeys: [childKey],
      agentId: "main",
      event: "session.message",
    });
  expect(await childEvent("B"), "child event B").toBe(true);
  expect(await childEvent("C")).toBe(false);
  // Root membership carries through prepared role resolution (send/mutations) and mentions.
  expect(await canSend(profiles.B, childKey), "child send B").toBe(true);
  expect(await canSend(profiles.C, childKey), "child send C").toBe(false);
  // Mention eligibility owner: the mention target now carries privateAccessRoot.
  const childEntry = {
    createdActor: { type: "human" as const, source: "profile" as const, id: profileId("A") },
    visibility: "draft" as const,
    privateAccessRoot: sessionKey,
  };
  const childMention = (profile: keyof typeof profiles) =>
    createProfileSessionEntryFilter({ profileId: profileId(profile), sessionCap: "write" })(
      childKey,
      childEntry,
    );
  expect(childMention("B"), "child mention B").toBe(true);
  expect(childMention("C"), "child mention C").toBe(false);

  // Membership changes carry only the root key; retained child selections must follow them.
  const setRootMember = async (method: "session.members.add" | "session.members.remove") =>
    expect(
      await directSessionReq(
        method,
        { sessionKey, identityId: profileId("B") },
        { client: profiles.A, context },
      ),
    ).toMatchObject({ ok: true });
  await setRootMember("session.members.remove");
  expect(await childListed("B"), "child listed B after root revocation").toBe(false);
  await setRootMember("session.members.add");
  expect(await childListed("B"), "child listed B after root invitation").toBe(true);

  // Explicit-key reads are direct access for an admin who has not opted in, while lists
  // and events stay filtered (row D above).
  const adminPreview = await directSessionReq<{
    previews: Array<{ key: string; status?: string }>;
  }>("sessions.preview", { keys: [sessionKey] }, { client: profiles.D, context });
  expect(adminPreview.payload?.previews?.[0]).toMatchObject({ key: sessionKey });
  expect(adminPreview.payload?.previews?.[0]?.status).not.toBe("missing");
  const outsiderPreview = await directSessionReq<{
    previews: Array<{ key: string; status?: string }>;
  }>("sessions.preview", { keys: [sessionKey] }, { client: profiles.C, context });
  expect(outsiderPreview.payload?.previews?.[0]?.status ?? "missing").toBe("missing");

  // A none-capped admin keeps shared-session events; only uninvited private events filter.
  const noneAdmin = roleClient("none", "private-matrix-f");
  noneAdmin.connect.scopes = ["operator.admin"];
  setUserProfileRole(noneAdmin.authenticatedUserProfile!.profileId, "administrator-none");
  const adminEvent = (key: string) =>
    canReceivePreparedSessionEvent({
      cfg,
      client: noneAdmin,
      sessionKeys: [key],
      agentId: "main",
      event: "session.message",
    });
  expect(await adminEvent(shared.payload!.key)).toBe(true);
  expect(await adminEvent(sessionKey)).toBe(false);

  // Without gateway.roles there is no operator boundary: lists still hide private sessions
  // from uninvited profiles, and invited members discover and read them.
  const noRoles: OpenClawConfig = { ...cfg, gateway: { ...cfg.gateway, roles: undefined } };
  const noRolesContext = { getRuntimeConfig: () => noRoles };
  const listedWithoutRoles = async (client: (typeof profiles)[keyof typeof profiles]) =>
    (
      await directSessionReq<{ sessions: Array<{ key: string }> }>(
        "sessions.list",
        { agentId: "main" },
        { client, context: noRolesContext },
      )
    ).payload?.sessions.some((session) => session.key === sessionKey) ?? false;
  expect(await listedWithoutRoles(profiles.C)).toBe(false);
  expect(await listedWithoutRoles(profiles.B)).toBe(true);
  const invitedHistory = await directSessionReq<{ messages: unknown[] }>(
    "sessions.get",
    { key: sessionKey },
    { client: profiles.B, context: noRolesContext },
  );
  expect(invitedHistory.payload?.messages.length ?? 0).toBeGreaterThan(0);
});
