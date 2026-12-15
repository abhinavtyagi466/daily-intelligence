"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** Secondary card details: always visible on wide screens, behind a button on phones (see globals.css). */
export function MobileDetails({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mobile-details" data-open={open || undefined}>
      <button type="button" className="mobile-details-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {label} <ChevronDown size={17} aria-hidden="true" />
      </button>
      <div id={id} className="mobile-details-body">{children}</div>
    </div>
  );
}

/** Tabs that scroll sideways on phones, starting with the selected tab in view. */
export function ScrollTabs({ label, className, current, children }: {
  label: string; className: string; current: string; children: ReactNode;
}) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const tabs = nav.current;
    const selected = tabs?.querySelector<HTMLElement>("[aria-current]");
    if (!tabs || !selected) return;
    const offset = selected.getBoundingClientRect().left - tabs.getBoundingClientRect().left;
    tabs.scrollLeft += offset - (tabs.clientWidth - selected.offsetWidth) / 2;
  }, [current]);
  return <nav ref={nav} className={className} aria-label={label}>{children}</nav>;
}
