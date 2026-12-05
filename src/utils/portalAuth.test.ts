import { describe, it, expect, vi, beforeEach } from "vitest";
import { signInAnonymously } from "firebase/auth";
import { ensurePortalSession } from "./portalAuth";

vi.mock("firebase/auth", () => ({
  signInAnonymously: vi.fn(() => Promise.resolve()),
}));

const signIn = signInAnonymously as unknown as ReturnType<typeof vi.fn>;

describe("ensurePortalSession", () => {
  beforeEach(() => signIn.mockClear());

  it("signs a visitor with no session in anonymously", async () => {
    const auth: any = {
      currentUser: null,
      authStateReady: vi.fn(() => Promise.resolve()),
    };
    await ensurePortalSession(auth);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith(auth);
  });

  it("leaves a signed-in coach's session alone", async () => {
    const auth: any = {
      currentUser: { uid: "coach-1", isAnonymous: false },
      authStateReady: vi.fn(() => Promise.resolve()),
    };
    await ensurePortalSession(auth);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("waits for the persisted session to be restored before deciding", async () => {
    // Cold load: currentUser is null until the SDK has read local storage.
    let restore!: () => void;
    const auth: any = {
      currentUser: null,
      authStateReady: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            restore = () => {
              auth.currentUser = { uid: "coach-1" };
              resolve();
            };
          }),
      ),
    };
    const pending = ensurePortalSession(auth);
    await Promise.resolve();
    expect(signIn).not.toHaveBeenCalled();
    restore();
    await pending;
    expect(signIn).not.toHaveBeenCalled();
  });

  it("reuses a returning parent's anonymous session instead of minting another", async () => {
    const auth: any = {
      currentUser: { uid: "anon-1", isAnonymous: true },
      authStateReady: vi.fn(() => Promise.resolve()),
    };
    await ensurePortalSession(auth);
    expect(signIn).not.toHaveBeenCalled();
  });
});
