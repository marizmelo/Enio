import { useCallback, useRef, useState, useSyncExternalStore } from "react";

/**
 * Below this the window cannot hold an app and the conversation side by
 * side: the app's column needs room for a list a person can read and the
 * conversation needs room for a sentence, and under about 900 wide one of
 * them is always the one that loses. So below it they are tabs.
 *
 * Above it nothing asks the window: a panel can be dragged narrow in a wide
 * window, so what is inside an app goes by the width of its own box
 * (container queries in AppSurface and RecordTable), never by this.
 */
export const NARROW = "(max-width: 899px)";

export function useNarrow(query = NARROW) {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    () => window.matchMedia(query).matches,
  );
}

/**
 * Whether a box is narrower than `px`, for the one thing a container query
 * cannot do: tell React. Layout that follows a box's width is CSS (no
 * flash, no listener). This is for what CSS has no word for, such as
 * making what lies under an overlay inert.
 *
 * A callback ref, because the box it measures is often not there on the
 * first render (a view that is still loading returns something else).
 */
export function useBoxBelow(px) {
  const [below, setBelow] = useState(false);
  const watching = useRef(null);
  const ref = useCallback(
    (el) => {
      watching.current?.disconnect();
      watching.current = null;
      if (!el) return;
      watching.current = new ResizeObserver(([entry]) => {
        // A box that is not drawn (display: none, as behind another tab)
        // measures zero. That is not narrow, it is absent, and the last
        // real answer stands until it is drawn again.
        if (entry.contentRect.width === 0) return;
        setBelow(entry.contentRect.width < px);
      });
      watching.current.observe(el);
    },
    [px],
  );
  return [ref, below];
}
