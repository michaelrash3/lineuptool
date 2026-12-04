import { signInAnonymously, type Auth } from "firebase/auth";

// The session a public parent form (tryouts / player info / availability)
// needs before it reads the team's mirror or submits: ANY signed-in session.
//
// A parent has none, so they get an anonymous one. A coach checking their own
// link in the browser they coach from already has one — and
// signInAnonymously() does not add a session, it REPLACES the current user.
// Persistence is browser-local, so calling it unconditionally signed the
// coach out of the app in every open tab the moment they opened the form.
//
// authStateReady() first: on a cold load `currentUser` is null until the
// persisted session has been restored, and reading it early would make the
// same mistake one tick later. The rules' public lanes accept any signed-in
// caller (firestore.rules: `isSignedIn()` on the per-entry create rules, and
// `request.auth != null` on the mirror / link reads), so the coach's own
// account can load and submit the form like anyone else.
export const ensurePortalSession = async (auth: Auth): Promise<void> => {
  await auth.authStateReady();
  if (!auth.currentUser) await signInAnonymously(auth);
};
