import { type KeyboardEvent, type WheelEvent, useLayoutEffect, useRef, useState } from "react";

/** Where each chat was left, by id. One that is not in it was at its end. */
const left = new Map<string, number>();
/** This close to the end counts as the end, when scrolling down to it. */
const NEAR = 24;
const UP = ["ArrowUp", "PageUp", "Home"];

/**
 * Follows a chat down as it is written, until you scroll up in it, and again once you are back at its end.
 * Each chat is found again where it was left. `shown` is whether it is on the screen, `chat` changes with all that is said.
 */
export function useFollow(id: string, shown: boolean, chat: unknown, answering: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = useRef({ top: 0, height: 0, tall: 0 });
  const [away, setAway] = useState(false);

  /** Sees whether it was scrolled since the last look. */
  const look = () => {
    const el = box.current;
    if (!el) return;
    const { top, height, tall } = last.current;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Pushed up because there is less to see, or more room to see it in, nobody scrolled.
    const pushed = el.scrollHeight < height || el.clientHeight > tall;
    if (el.scrollTop < top - 0.5) following.current &&= pushed;
    else if (el.scrollTop > top + 0.5 && gap < NEAR) following.current = true;
    last.current = { top: el.scrollTop, height: el.scrollHeight, tall: el.clientHeight };
    if (following.current) left.delete(id);
    else left.set(id, el.scrollTop);
    setAway(!following.current && gap > NEAR);
  };
  const follow = () => {
    look();
    const el = box.current;
    if (!el || !following.current) return;
    el.scrollTop = el.scrollHeight;
    last.current.top = el.scrollTop;
  };
  const toEnd = () => {
    following.current = true;
    if (box.current) last.current.top = box.current.scrollTop;
    follow();
  };
  /** Before the page itself has moved: what is written meanwhile would pull it down again. */
  const up = () => {
    if (!box.current || box.current.scrollTop <= 0) return;
    following.current = false;
    look();
  };

  useLayoutEffect(() => {
    const el = box.current;
    if (!shown || !el) return;
    const at = left.get(id);
    following.current = at === undefined;
    el.scrollTop = at ?? el.scrollHeight;
    last.current = { top: el.scrollTop, height: el.scrollHeight, tall: el.clientHeight };
    look();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when another chat is shown, and not whenever it grows
  }, [id, shown]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- it only reads what is on the page
  useLayoutEffect(follow, [chat]);
  // Some of it grows by itself, like the change a tool asks about.
  useLayoutEffect(() => {
    if (!column.current || !answering) return;
    const grown = new ResizeObserver(follow);
    grown.observe(column.current);
    return () => grown.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
  }, [answering, id, shown]);

  return {
    box,
    column,
    away,
    toEnd,
    on: {
      onScroll: look,
      onWheel: (e: WheelEvent) => void (e.deltaY < 0 && !e.ctrlKey && up()),
      onKeyDown: (e: KeyboardEvent) => void (UP.includes(e.key) && !(e.target as HTMLElement).closest("textarea, input") && up()),
    },
  };
}
