/** Something special about a paper, such as an oral presentation. */
export function PublicationHighlight({ highlight }: { highlight: string }) {
  const label = highlight.trim();
  return (
    <strong className="pub-highlight highlighted-color color-default">
      {label.toLowerCase() === "oral" ? "Oral presentation" : label}
    </strong>
  );
}
