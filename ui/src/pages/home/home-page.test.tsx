/* @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import type { ApplicationContext } from "../../app/context.ts";
import { i18n } from "../../i18n/index.ts";
import { ApplicationProvider } from "../../lib/reactive/context.ts";
import type { SessionListSnapshot } from "../../lib/sessions/session-types.ts";
import { createApplicationGateway } from "../../test-helpers/application-context-fixtures.ts";
import { createTestGatewayClient } from "../../test-helpers/gateway-client.ts";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { flush } from "../../test-helpers/solid-settle.ts";
import { HomePage } from "./home-page.tsx";

it("withholds cached recents until a fresh personal read succeeds for the current profile", async () => {
  await i18n.setLocale("en");
  const source = createApplicationGateway();
  const client = createTestGatewayClient(vi.fn());
  const identify = (id?: string) => {
    source.publish({
      ...source.gateway.snapshot,
      client,
      phase: "connected",
      selfUser: id ? { id } : null,
    });
    flush();
  };
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const dispose = vi.fn();
  const observeList = vi.fn((scope: unknown, next: (value: SessionListSnapshot) => void) => {
    expect(scope).toMatchObject({ agentId: "writer", involvingMe: true });
    next({
      agentId: "writer",
      loading: false,
      error: null,
      result: {
        ts: 1,
        path: "",
        count: 1,
        defaults: { modelProvider: null, model: null, contextTokens: null },
        sessions: [
          {
            key: "agent:writer:private",
            agentId: "writer",
            displayName: "Previous person",
            label: "Previous person",
            kind: "direct",
            updatedAt: 1,
          },
        ],
      },
    });
    return {
      refresh: () =>
        source.gateway.snapshot.selfUser?.id === "a" ? first.promise : second.promise,
      dispose,
    };
  });
  const subscribe = () => () => {};
  const context = {
    basePath: "",
    gateway: source.gateway,
    agents: { state: { agentsList: null }, subscribe },
    agentSelection: { state: { selectedId: "writer" }, subscribe },
    sessions: { observeList },
  } as unknown as ApplicationContext;
  const view = mountSolid(() => (
    <ApplicationProvider value={context}>
      <HomePage />
    </ApplicationProvider>
  ));
  identify();
  expect(observeList).not.toHaveBeenCalled();
  identify("a");
  expect(view.container.textContent).not.toContain("Previous person");
  first.resolve();
  await Promise.resolve();
  flush();
  expect(view.container.textContent).toContain("Previous person");
  identify("b");
  expect(dispose).toHaveBeenCalledOnce();
  expect(view.container.textContent).not.toContain("Previous person");
  second.reject(new Error("unavailable"));
  await Promise.resolve();
  flush();
  expect(view.container.textContent).toContain("Try again");
  expect(view.container.textContent).not.toContain("Previous person");
  identify();
  expect(observeList).toHaveBeenCalledTimes(2);
});
