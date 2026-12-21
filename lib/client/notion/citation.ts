import { copyFromButton } from "./copy.ts";

function copyCitation(event: Event) {
  const button = event.currentTarget as HTMLButtonElement;
  void copyFromButton(button, button.dataset.bibtex ?? "", button.parentElement, {
    copied: "BibTeX copied to clipboard",
    failed: "Copying the BibTeX failed",
  });
}

/** The page arrives with these buttons hidden, so that they only show once a
 * click does something. Safe to run again: a listener is added only once. */
export function initCitationButtons(root: ParentNode) {
  for (const button of root.querySelectorAll<HTMLButtonElement>("button[data-bibtex]")) {
    button.addEventListener("click", copyCitation);
    button.hidden = false;
  }
}
