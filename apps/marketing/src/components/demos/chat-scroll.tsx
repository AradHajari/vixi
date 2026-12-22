import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

import { cx } from "../../ui/cx";
import { ENGAGE_EVENT } from "./hooks";

const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Hides items the top edge would cut in half, so a long thread reads as scrolled. */
function settle(element: HTMLElement) {
  const items = element.querySelectorAll<HTMLElement>("[data-ci]");
  const stepsOpen = element.querySelector('[data-steps-toggle][aria-expanded="true"]') !== null;
  element.style.justifyContent = stepsOpen ? "flex-start" : "";
  element.style.overflowY = stepsOpen ? "auto" : "";
  const top = element.getBoundingClientRect().top;
  const cut = [...items].map((item) => !stepsOpen && item.getBoundingClientRect().top < top - 0.5);
  items.forEach((item, i) => {
    item.style.visibility = cut[i] ? "hidden" : "";
  });
}

/** The thread's viewport: anchored to the bottom like a real chat. `frame` is the moment shown. */
export function ChatScroll({
  frame,
  className,
  children,
}: {
  frame: number;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useClientLayoutEffect(() => {
    if (ref.current) settle(ref.current);
  }, [frame]);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => settle(element);
    const onEngage = () => requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener(ENGAGE_EVENT, onEngage);
    return () => {
      observer.disconnect();
      element.removeEventListener(ENGAGE_EVENT, onEngage);
    };
  }, []);
  return (
    <div
      ref={ref}
      className={cx(
        "dm-chat-scroll flex min-h-0 flex-1 flex-col justify-end overflow-hidden",
        className,
      )}
    >
      {children}
    </div>
  );
}
