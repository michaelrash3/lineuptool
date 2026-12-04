// Test helpers for rendering components that consume the app's contexts
// (Toast / Team / UI). Screens import the consumer hooks from contexts.ts, so
// a test only needs to wrap the tree in the matching providers with mock
// values. `renderWithProviders` does that and returns the mock context values
// alongside the usual RTL result so assertions can check, e.g., that an action
// called `updateTeam` or pushed a toast.

import React, { ReactElement, ReactNode } from "react";
import { render, RenderOptions } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  ToastContext,
  TeamContext,
  TeamActionsContext,
  UIContext,
} from "./contexts";
import type {
  ToastContextValue,
  TeamContextValue,
  UIContextValue,
} from "./types";
import {
  applyTeamArrayUpdate,
  type TeamArrayUpdate,
} from "./utils/teamArrayUpdates";

// Fold the op(s) a hook emitted through updateTeamArrays over a fixture team,
// yielding the resulting team state (sanitized exactly as it would be stored).
// Lets tests keep asserting on outcomes — the shape the old whole-array
// updateTeam patches exposed directly — instead of on op internals.
export const applyTeamOps = (
  team: any,
  input: TeamArrayUpdate | TeamArrayUpdate[],
): any =>
  (Array.isArray(input) ? input : [input]).reduce(
    (acc: any, u: TeamArrayUpdate) => applyTeamArrayUpdate(acc, u),
    team,
  );

export const makeToast = (
  overrides: Partial<ToastContextValue> = {},
): ToastContextValue => ({
  push: jest.fn(),
  dismiss: jest.fn(),
  ...overrides,
});

// Mock for the injected `confirm` dependency (see ConfirmProvider /
// useConfirm). Defaults to accepting; flip per-call with
// `confirm.mockResolvedValueOnce(false)`.
export const makeConfirm = (accept = true): jest.Mock =>
  jest.fn().mockResolvedValue(accept);

export const makeTeam = (
  overrides: Partial<TeamContextValue> = {},
): TeamContextValue =>
  ({
    currentRole: "head",
    realRole: "head",
    updateTeam: jest.fn(),
    updateFinances: jest.fn(),
    updateTeamArrays: jest.fn(),
    switchTeam: jest.fn(),
    createTeam: jest.fn(),
    team: { players: [], games: [] },
    teams: [],
    // A test's fixture team is complete from the first render; a test about
    // the not-delivered-yet window overrides these to false.
    gamesReady: true,
    playersReady: true,
    ...overrides,
  }) as TeamContextValue;

const makeUI = (overrides: Partial<UIContextValue> = {}): UIContextValue =>
  ({
    activeTab: "home",
    setActiveTab: jest.fn(),
    selectedGameId: null,
    setSelectedGameId: jest.fn(),
    openPlayerProfile: jest.fn(),
    openAddPlayer: jest.fn(),
    ...overrides,
  }) as UIContextValue;

interface ProvidersOptions extends Omit<RenderOptions, "wrapper"> {
  toast?: Partial<ToastContextValue>;
  team?: Partial<TeamContextValue>;
  ui?: Partial<UIContextValue>;
  // Wrap the tree in a MemoryRouter. Needed by anything rendering a <Link>
  // (e.g. PlayerNameLink). Opt-in rather than always-on because a test that
  // supplies its own router would then nest two, which react-router rejects.
  withRouter?: boolean;
}

export const renderWithProviders = (
  ui: ReactElement,
  { toast, team, ui: uiOverrides, withRouter, ...rest }: ProvidersOptions = {},
) => {
  const toastValue = makeToast(toast);
  const teamValue = makeTeam(team);
  const uiValue = makeUI(uiOverrides);
  // The same mock object backs both team contexts: production splits
  // data/actions, but a test's makeTeam value carries everything, so
  // useTeam() and useTeamActions() both resolve against it.
  const Routed = ({ children }: { children: ReactNode }) =>
    withRouter ? <MemoryRouter>{children}</MemoryRouter> : <>{children}</>;
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <ToastContext.Provider value={toastValue}>
      <TeamContext.Provider value={teamValue}>
        <TeamActionsContext.Provider value={teamValue}>
          <UIContext.Provider value={uiValue}>
            <Routed>{children}</Routed>
          </UIContext.Provider>
        </TeamActionsContext.Provider>
      </TeamContext.Provider>
    </ToastContext.Provider>
  );
  return {
    toastValue,
    teamValue,
    uiValue,
    ...render(ui, { wrapper: Wrapper, ...rest }),
  };
};
