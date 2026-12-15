import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { profileMcpRequesterScope } from "./agent-bundle-mcp-webchat-requester.js";
import { buildMcpRequesterRuntimeCacheKey } from "./mcp-connection-resolver.js";
import { requesterMcpOAuthIdentity } from "./mcp-oauth-identity.js";

it("keeps Oodle profile accounts across sessions without changing channel accounts", () => {
  const profile = profileMcpRequesterScope({
    sessionId: "turn-a",
    requesterSenderId: "ada",
    assertCurrent() {},
  });
  const key = (scope: Parameters<typeof requesterMcpOAuthIdentity>[2]) =>
    requesterMcpOAuthIdentity("example", "https://example.test/mcp", scope).storeKey;
  const suffix = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);
  const sender = {
    sessionId: profile.sessionId,
    requesterSenderId: "ada",
    messageChannel: "webchat",
  };
  const next = { ...profile, sessionId: "turn-b" };
  expect(key(profile)).toMatch(new RegExp(`-r-${suffix("gateway-profile\0ada")}$`));
  expect(key(sender)).toMatch(new RegExp(`-r-${suffix("webchat\0\0ada")}$`));
  expect(key(profile)).toBe(key(next));
  expect(key(profile)).not.toBe(key({ ...profile, requesterSenderId: "bob" }));
  expect(buildMcpRequesterRuntimeCacheKey(profile)).not.toBe(
    buildMcpRequesterRuntimeCacheKey(sender),
  );
});
