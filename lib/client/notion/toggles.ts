function isProbablyInteractiveToggleTarget(summary: Element, el: Element): boolean {
  // Avoid toggling when interacting with nested controls inside summary text.
  // The explicit trigger remains a valid toggle target.
  const nestedControl = el.closest(
    'a[href],button,input,select,textarea,[role="link"],[role="button"]',
  );
  if (!nestedControl) return true;
  // Summary itself may be a11y-upgraded to role="button"; clicking it should toggle.
  if (nestedControl === summary || nestedControl.classList.contains("notion-toggle__summary")) {
    return true;
  }
  return nestedControl.classList.contains("notion-toggle__trigger");
}

function summaryHasNestedInteractiveContent(summary: HTMLElement): boolean {
  return Boolean(
    summary.querySelector(
      'a[href],button,input,select,textarea,[role="link"],[tabindex]:not([tabindex="-1"])',
    ),
  );
}

export function setToggleState(toggle: HTMLElement, open: boolean) {
  if (toggle instanceof HTMLDetailsElement) {
    toggle.open = open;
  }

  toggle.classList.toggle("open", open);
  toggle.classList.toggle("closed", !open);

  const summary = toggle.querySelector<HTMLElement>(".notion-toggle__summary");
  if (summary) {
    const trigger = summary.querySelector<HTMLElement>(".notion-toggle__trigger");
    const hasNestedInteractive = summaryHasNestedInteractiveContent(summary);
    if (hasNestedInteractive && trigger) {
      summary.removeAttribute("role");
      summary.removeAttribute("tabindex");
      summary.removeAttribute("aria-expanded");

      trigger.setAttribute("role", "button");
      trigger.tabIndex = 0;
      trigger.setAttribute("aria-expanded", open ? "true" : "false");
      if (!trigger.getAttribute("aria-label")) {
        trigger.setAttribute("aria-label", "Toggle section");
      }
    } else {
      summary.setAttribute("role", "button");
      summary.tabIndex = 0;
      summary.setAttribute("aria-expanded", open ? "true" : "false");
      if (trigger) {
        trigger.removeAttribute("role");
        trigger.removeAttribute("tabindex");
        trigger.removeAttribute("aria-expanded");
        if (trigger.getAttribute("aria-label") === "Toggle section") {
          trigger.removeAttribute("aria-label");
        }
      }
    }
  }

  const content = toggle.querySelector<HTMLElement>(".notion-toggle__content");
  if (content) {
    content.hidden = !open;
    content.setAttribute("aria-hidden", open ? "false" : "true");
  }
}

export function initToggles(root: ParentNode) {
  const toggles = Array.from(root.querySelectorAll<HTMLElement>(".notion-toggle"));
  for (const t of toggles) {
    // Tag toggle "kind" based on its visible label, so CSS can apply typography
    // standards to special sections (e.g., references/footnotes) without relying
    // on unstable block IDs.
    const summary = t.querySelector<HTMLElement>(".notion-toggle__summary");
    const label =
      summary?.querySelector(".notion-semantic-string")?.textContent ??
      summary?.textContent ??
      "";
    const normalized = label.replace(/\s+/g, " ").trim().toLowerCase();
    if (normalized) {
      if (
        /(^|[\s:])(reference|references|bibliography|citations)([\s:]|$)/i.test(
          normalized,
        ) ||
        /参考文献/.test(label)
      ) {
        t.setAttribute("data-toggle-kind", "references");
      }
    }

    const open = t.classList.contains("open") || !t.classList.contains("closed");
    // If content exists, reflect state via `hidden` for a11y (CSS still controls layout).
    setToggleState(t, open);
  }
}

export function decodeHashToId(hash: string): string | null {
  const h = (hash ?? "").trim();
  if (!h || !h.startsWith("#") || h.length < 2) return null;
  const raw = h.slice(1);
  try {
    return decodeURIComponent(raw);
  } catch {
    // If it's not valid URI encoding, still try the raw string.
    return raw;
  }
}

export function openToggleAncestors(target: Element) {
  const toggles: HTMLElement[] = [];
  let cur: Element | null = target;
  while (cur) {
    const t: HTMLElement | null = cur.closest(".notion-toggle.closed, details:not([open])");
    if (!t) break;
    toggles.push(t);
    cur = t.parentElement;
  }

  // Open outer -> inner to avoid hiding inner content behind a closed parent.
  toggles.reverse();
  for (const t of toggles) {
    if (t.classList.contains("notion-toggle")) {
      setToggleState(t, true);
    } else if (t instanceof HTMLDetailsElement && t !== target && !t.querySelector(":scope > summary")?.contains(target)) {
      t.open = true;
    }
  }
}

export function toggleFromSummaryInteraction(summary: Element, target: Element): boolean {
  if (!isProbablyInteractiveToggleTarget(summary, target)) return false;
  const toggle = summary.closest<HTMLElement>(".notion-toggle");
  if (!toggle) return false;
  const open = toggle.classList.contains("closed");
  setToggleState(toggle, open);
  return true;
}
