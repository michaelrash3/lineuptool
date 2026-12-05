import { useEffect, useState } from "react";
import { dateToIsoLocal } from "../utils/dates";

// Today's LOCAL calendar date as "YYYY-MM-DD", kept current.
//
// A `useMemo(() => new Date(), [])` is right for a page that gets reloaded,
// but this is an installed PWA: a coach leaves it open on the dashboard and
// comes back the next morning to the same mounted screen, which then calls
// yesterday "today" — yesterday's game is still "tonight", the countdown is a
// day long. The date is re-read when the app comes back to the foreground
// (visibilitychange / focus, the case that matters on a phone) and at local
// midnight for a screen that stays visible across it.
export const useToday = (): string => {
  const [today, setToday] = useState(() => dateToIsoLocal(new Date()));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      const now = dateToIsoLocal(new Date());
      // Same string → React bails out, so a focus that isn't a new day costs
      // no render.
      setToday(now);
    };
    const armMidnight = () => {
      const now = new Date();
      const next = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        1,
      );
      timer = setTimeout(() => {
        refresh();
        armMidnight();
      }, next.getTime() - now.getTime());
    };
    const onVisible = () => {
      if (document.visibilityState !== "hidden") refresh();
    };
    armMidnight();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refresh);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  return today;
};
