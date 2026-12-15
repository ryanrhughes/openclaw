import { createMemo, createSignal, createEffect, For, Show } from "solid-js";
import type { GatewaySessionRow } from "../../api/types.ts";
import { pathForRoute } from "../../app-route-paths.ts";
import { selectApplicationSession } from "../../app/agent-selection.ts";
import { Icon } from "../../components/solid/icon.tsx";
import { SettingsPageHeader } from "../../components/solid/settings-ui.tsx";
import { formatRelativeTimestamp } from "../../lib/format.ts";
import { shouldHandleNavigationClick } from "../../lib/navigation-click.ts";
import { projectGateway, projectAgentSelection } from "../../lib/reactive/application.ts";
import { useApplication } from "../../lib/reactive/context.ts";
import { projectAgents } from "../../lib/reactive/domain-capabilities.ts";
import { t } from "../../lib/reactive/i18n.ts";
import { resolveSessionDisplayName } from "../../lib/session-display.ts";
import { sessionMatchesVisibleSessionScope } from "../../lib/sessions/navigation.ts";
import {
  resolveSessionNavigationAgentId,
  resolveSessionPreferredFace,
  sessionNavigationTarget,
} from "../../lib/sessions/route-navigation.ts";
import {
  areUiSessionKeysEquivalent,
  buildAgentMainSessionKey,
  isSubagentSessionKey,
  resolveUiConfiguredMainKey,
} from "../../lib/sessions/session-key.ts";
import type { SessionListScope, SessionListSnapshot } from "../../lib/sessions/session-types.ts";
import { newSessionSearch } from "../new-session/location.ts";
import "../../styles/home.css";

declare module "@solidjs/web" {
  namespace JSX {
    interface IntrinsicElements {
      "openclaw-home-page": HTMLAttributes<HTMLElement>;
    }
  }
}

const RECENT_SESSION_LIMIT = 20;
export function homeSessionsQuery(agentId: string): SessionListScope {
  return {
    source: "sessions-page",
    rowMode: "compact",
    agentId,
    involvingMe: true,
    limit: RECENT_SESSION_LIMIT,
    includeDerivedTitles: true,
    includeLastMessage: false,
    includeGlobal: false,
    includeUnknown: false,
    excludeSubagents: true,
    excludeCron: true,
    excludeSystem: true,
    excludeDock: true,
    archivedFilter: "active",
  };
}

export function HomePage() {
  const context = useApplication();
  const gateway = projectGateway(context.gateway);
  const agents = projectAgents(context.agents);
  const selection = projectAgentSelection(context.agentSelection);
  const snapshot = () => gateway.read().snapshot;
  const agentId = createMemo(() => {
    agents.read();
    snapshot();
    return resolveSessionNavigationAgentId(context, selection.read().state.selectedId);
  });
  const search = () => newSessionSearch(agentId());
  const [retry, setRetry] = createSignal(0);
  const binding = createMemo(
    () => {
      const connection = gateway.read();
      const { client, selfUser, phase } = connection.snapshot;
      return {
        client: phase === "connected" ? client : null,
        revision: connection.connectionRevision,
        profile: selfUser?.id.trim(),
        agentId: agentId(),
        attempt: retry(),
      };
    },
    {
      equals: (a, b) =>
        a?.client === b.client &&
        a?.revision === b.revision &&
        a?.profile === b.profile &&
        a?.agentId === b.agentId &&
        a?.attempt === b.attempt,
    },
  );
  const [latest, publish] = createSignal<{
    scope: ReturnType<typeof binding>;
    list?: SessionListSnapshot;
    failed?: boolean;
  }>();
  createEffect(binding, (scope) => {
    if (!scope.client || !scope.profile) {
      return undefined;
    }
    let ready = false;
    let active = true;
    let list: SessionListSnapshot | undefined;
    const update = () => {
      if (active && ready) {
        publish({ scope, list, failed: list?.readSucceeded === false });
      }
    };
    const observer = context.sessions.observeList(homeSessionsQuery(scope.agentId), (next) => {
      list = next;
      update();
    });
    void observer.refresh().then(
      () => {
        ready = true;
        update();
      },
      () => {
        if (active) {
          publish({ scope, failed: true });
        }
      },
    );
    return () => {
      active = false;
      observer.dispose();
    };
  });
  const current = () => (latest()?.scope === binding() ? latest() : undefined);
  const recent = createMemo(() => {
    const result = current()?.list?.result;
    if (!result) {
      return [];
    }
    const id = agentId();
    const mainKey = buildAgentMainSessionKey({
      agentId: id,
      mainKey: resolveUiConfiguredMainKey({
        agentsList: agents.read().agentsList,
        hello: snapshot().hello,
      }),
    });
    return result.sessions
      .filter(
        (row) =>
          !row.isMain &&
          !areUiSessionKeysEquivalent(row.key, mainKey) &&
          !isSubagentSessionKey(row.key) &&
          sessionMatchesVisibleSessionScope(row, {
            agentId: id,
            defaultAgentId: id,
            filterByAgent: true,
          }),
      )
      .slice(0, RECENT_SESSION_LIMIT);
  });
  function SessionLink(props: { row: GatewaySessionRow }) {
    const target = createMemo(() =>
      sessionNavigationTarget({
        face: resolveSessionPreferredFace(props.row),
        sessionKey: props.row.key,
        fallbackAgentId: props.row.agentId ?? agentId(),
        row: props.row,
        basePath: context.basePath,
        exactKey: true,
      }),
    );
    const isPrivate = () => props.row.visibility === "draft";
    return (
      <li>
        <a
          class="home-page__session"
          href={target().href}
          onClick={(event) => {
            if (!shouldHandleNavigationClick(event)) {
              return;
            }
            event.preventDefault();
            const row = props.row;
            selectApplicationSession({
              selection: context.agentSelection,
              gateway: context.gateway,
              sessionKey: row.key,
              agentId: row.agentId ?? agentId(),
            });
            context.navigate(resolveSessionPreferredFace(row), target().options);
          }}
        >
          <span class="home-page__session-icon" aria-hidden="true">
            <Icon name="messageSquare" />
          </span>
          <span class="home-page__session-title">
            {resolveSessionDisplayName(props.row.key, props.row)}
          </span>
          <span class="home-page__session-meta">
            <span class="home-page__visibility">
              <Icon name={isPrivate() ? "lock" : "users"} />
              {t(isPrivate() ? "homePage.private" : "homePage.shared")}
            </span>
            <span class="home-page__time">{formatRelativeTimestamp(props.row.updatedAt)}</span>
          </span>
          <span class="home-page__session-arrow" aria-hidden="true">
            <Icon name="arrowRight" />
          </span>
        </a>
      </li>
    );
  }
  return (
    <openclaw-home-page>
      <div class="home-page__header">
        <SettingsPageHeader title={t("homePage.title")} subtitle={t("homePage.subtitle")} />
      </div>
      <section class="home-page" aria-label={t("homePage.title")}>
        <div class="home-page__start">
          <a
            class="btn primary home-page__new"
            href={pathForRoute("new-session", context.basePath) + search()}
            onClick={(event) => {
              if (shouldHandleNavigationClick(event)) {
                event.preventDefault();
                context.navigate("new-session", { search: search() });
              }
            }}
          >
            <Icon name="plus" />
            {t("homePage.newSession")}
          </a>
          <p>{t("homePage.privateByDefault")}</p>
        </div>
        <section class="home-page__recent" aria-labelledby="home-recent-title">
          <div class="home-page__recent-header">
            <h2 id="home-recent-title">{t("homePage.recentTitle")}</h2>
            <p>{t("homePage.recentDescription")}</p>
          </div>
          <Show
            when={!current()?.failed && !current()?.list?.error}
            fallback={
              <div role="alert" class="home-page__status home-page__error">
                <p>{t("homePage.loadError")}</p>
                <button class="btn btn--sm" type="button" onClick={() => setRetry((n) => n + 1)}>
                  {t("homePage.retry")}
                </button>
              </div>
            }
          >
            <Show
              when={current()?.list?.result}
              fallback={
                <p class="home-page__status" role="status">
                  {t(
                    !binding().client
                      ? "homePage.disconnected"
                      : !binding().profile
                        ? "homePage.identityUnavailable"
                        : "homePage.loading",
                  )}
                </p>
              }
            >
              <Show
                when={recent().length}
                fallback={
                  <div class="home-page__empty">
                    <h3>{t("homePage.emptyTitle")}</h3>
                    <p>{t("homePage.emptyDescription")}</p>
                  </div>
                }
              >
                <ul class="home-page__sessions">
                  <For each={recent()}>{(row) => <SessionLink row={row} />}</For>
                </ul>
              </Show>
            </Show>
          </Show>
        </section>
      </section>
    </openclaw-home-page>
  );
}
