import { useCallback, useEffect, useRef, useState } from "react";

// A text field that edits a LOCAL draft and writes once, when the coach is
// done with it (blur or Enter), instead of on every keystroke. Each write to a
// team field is a Firestore write that fans out to every open client; typing a
// field name used to send one per character, and a slow connection could land
// them out of order.
//
// While the field isn't focused it follows the stored value, so another
// coach's edit (or this device's own optimistic update) shows up; while it is
// focused the draft wins, so an incoming snapshot can't yank text out from
// under the cursor. A field unmounted mid-edit (a route change on a phone
// fires no blur) still commits what was typed.
export interface DraftFieldOptions {
  // Applied to the draft before it is compared and committed — trim, etc.
  normalize?: (draft: string) => string;
}

export const useDraftField = (
  value: string,
  commit: (next: string) => void,
  { normalize }: DraftFieldOptions = {},
) => {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  // Latest values for the unmount flush and the stable handlers below.
  const live = useRef({ draft, value, commit, normalize });
  live.current = { draft, value, commit, normalize };

  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  const flush = useCallback(() => {
    const { draft: d, value: v, commit: c, normalize: n } = live.current;
    const next = n ? n(d) : d;
    if (next !== d) {
      live.current.draft = next;
      setDraft(next);
    }
    if (next !== v) {
      // So a second flush (Enter, then blur) can't write the same value twice
      // before the stored value catches up.
      live.current.value = next;
      c(next);
    }
  }, []);

  useEffect(
    () => () => {
      if (focused.current) flush();
    },
    [flush],
  );

  return {
    value: draft,
    onChange: useCallback(
      (e: { target: { value: string } }) => setDraft(e.target.value),
      [],
    ),
    onFocus: useCallback(() => {
      focused.current = true;
    }, []),
    onBlur: useCallback(() => {
      focused.current = false;
      flush();
    }, [flush]),
    onKeyDown: useCallback(
      (e: { key: string }) => {
        if (e.key === "Enter") flush();
      },
      [flush],
    ),
  };
};
