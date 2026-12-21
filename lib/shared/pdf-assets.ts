// Rules for PDF uploads, shared by the upload API and the Site Admin UI.

export const PDF_MIME_TYPE = "application/pdf";
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const PDF_TOO_LARGE_MESSAGE =
  "This PDF is larger than 20 MB. Reduce its size, then upload it again.";

/** Carries the URL-encoded file name when a PDF is sent as the request body. */
export const ASSET_FILENAME_HEADER = "x-asset-filename";

const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

/** Whether the browser reports a PDF. The server still checks the contents. */
export function isPdfFile(file: { name: string; type: string }): boolean {
  return file.type === PDF_MIME_TYPE || (!file.type && /\.pdf$/i.test(file.name));
}

export function hasPdfHeader(data: Uint8Array): boolean {
  return PDF_HEADER.every((byte, index) => data[index] === byte);
}

/** Link text for a PDF: its file name without the extension. */
export function pdfLinkText(filename: string): string {
  return filename.replace(/\.pdf$/i, "").replace(/[-_]+/g, " ").trim() || "PDF";
}

export function pdfMarkdownLink(filename: string, url: string): string {
  // `{` and `<` start code in MDX, so an unescaped name could break the page.
  const text = pdfLinkText(filename).replace(/[\\`*_{}[\]<$~&]/g, "\\$&");
  return `[${text}](${url})`;
}
