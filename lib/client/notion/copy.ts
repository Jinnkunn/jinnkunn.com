async function copyTextToClipboard(text: string): Promise<boolean> {
  const t = (text ?? "").replace(/\s+$/, "");
  if (!t) return false;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(t);
      return true;
    }
  } catch {
    // fall through to legacy execCommand
  }

  try {
    const ta = document.createElement("textarea");
    ta.value = t;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

type CopyState = "idle" | "copied" | "failed";

const COPY_STATE_LABEL: Record<CopyState, string> = {
  idle: "",
  copied: "Copied",
  failed: "Failed",
};

function setCopyButtonState(btn: HTMLElement, state: CopyState) {
  // `data-copied` drives the only styled feedback this button has. It used to be a boolean,
  // so a failed clipboard write restored the idle label and looked exactly like never having
  // pressed the button at all.
  btn.setAttribute("data-copied", state === "idle" ? "false" : state);

  // Keep this robust against Notion/Super markup variations (sometimes text is a node).
  const original = btn.getAttribute("data-label") || "Copy";
  if (!btn.getAttribute("data-label")) btn.setAttribute("data-label", original);

  const desired = state === "idle" ? original : COPY_STATE_LABEL[state];
  // Update the last text node if present; otherwise append a span label.
  const nodes = Array.from(btn.childNodes);
  const lastText = [...nodes].reverse().find((n) => n.nodeType === Node.TEXT_NODE);
  if (lastText) {
    lastText.textContent = ` ${desired}`.replace(/^ /, "");
    return;
  }

  let label = btn.querySelector<HTMLElement>("[data-copy-label]");
  if (!label) {
    label = document.createElement("span");
    label.setAttribute("data-copy-label", "true");
    btn.appendChild(label);
  }
  label.textContent = desired;
}

const COPY_STATUS_ATTR = "data-copy-status";

function ensureCopyStatusRegion(root: Element): HTMLElement {
  const existing = root.querySelector<HTMLElement>(`[${COPY_STATUS_ATTR}]`);
  if (existing) return existing;

  // Deliberately a sibling of the button rather than a child of it: the button's label is a
  // bare text node (see components/posts-mdx/components.tsx), and live regions nested inside
  // an interactive element are announced inconsistently across screen readers.
  const region = document.createElement("span");
  region.className = "sr-only";
  region.setAttribute(COPY_STATUS_ATTR, "true");
  region.setAttribute("aria-live", "polite");
  root.appendChild(region);
  return region;
}

function announceCopyStatus(root: Element | null, message: string) {
  if (!root) return;
  const region = ensureCopyStatusRegion(root);
  // Blank first so a repeat of the same message still counts as a mutation, and defer the
  // write by a task so a region created during this very click is already in the DOM (live
  // regions do not announce the content they were inserted with).
  region.textContent = "";
  window.setTimeout(() => {
    region.textContent = message;
  }, 0);
}

/** Copies `text`, then shows the result on the button and announces it in `root`. */
export async function copyFromButton(
  btn: HTMLElement,
  text: string,
  root: Element | null,
  messages: { copied: string; failed: string },
) {
  const ok = await copyTextToClipboard(text);
  setCopyButtonState(btn, ok ? "copied" : "failed");
  announceCopyStatus(root, ok ? messages.copied : messages.failed);
  // Give the failure state longer on screen — it is the one the user has to act on.
  window.setTimeout(() => setCopyButtonState(btn, "idle"), ok ? 1200 : 2400);
}
