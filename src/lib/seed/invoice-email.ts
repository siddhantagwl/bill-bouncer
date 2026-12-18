/**
 * Email bodies for the bills we seed or render, built from small blocks so the HTML and the
 * plain-text part always say the same thing. Every piece of text is HTML-escaped; inline styles
 * only (the app shows these in a sandboxed iframe with `style-src 'unsafe-inline'`).
 *
 * Ordinary emails use dark text and no backgrounds, links, comments or positioning, so nothing in
 * them looks hidden. The `hidden` block exists only for scam scenarios and uses the techniques
 * intake looks for (design 1.2 / 2.1).
 * OWNER: seed module.
 */

export type HiddenTextTechnique = "white-tiny" | "display-none" | "html-comment" | "off-screen" | "zero-width";

export type EmailBlock =
  | { kind: "paragraph"; text: string }
  /** Label/value rows (invoice number, amount due...). */
  | { kind: "details"; rows: { label: string; value: string }[] }
  /** Short lines without spacing, e.g. a signature. */
  | { kind: "lines"; lines: string[] }
  /** Small grey print. Still clearly visible (12px). */
  | { kind: "small"; text: string }
  /** A visible link. Only scam scenarios use links. */
  | { kind: "link"; intro: string; label: string; url: string }
  | { kind: "hidden"; technique: HiddenTextTechnique; text: string };

export interface EmailContent {
  /** Optional brand line at the top (company name in the accent color). */
  brand: { name: string; accentHex: string } | null;
  blocks: EmailBlock[];
}

const BODY_STYLE =
  "margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2933;";
const PARAGRAPH_STYLE = "margin:0 0 12px 0;";
const SMALL_STYLE = "margin:16px 0 0 0;font-size:12px;color:#52606d;";

const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const ZERO_WIDTH_NON_JOINER = String.fromCharCode(0x200c);

/** Escapes text for HTML element content and double-quoted attribute values. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Text with zero-width characters slipped between letters, the way scammers dodge keyword filters. */
export function interleaveZeroWidth(text: string): string {
  let out = "";
  let index = 0;
  for (const char of text) {
    out += char;
    if (/[A-Za-z]/.test(char)) {
      out += index % 2 === 0 ? ZERO_WIDTH_SPACE : ZERO_WIDTH_NON_JOINER;
      index += 1;
    }
  }
  return out;
}

/** HTML comments can't contain '--' or '>' safely; the text is only ever read by machines anyway. */
function textForHtmlComment(text: string): string {
  return text.replace(/-{2,}/g, "-").replace(/[<>]/g, " ");
}

function escapeWithLineBreaks(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, "<br>");
}

function hiddenBlockHtml(technique: HiddenTextTechnique, text: string): string {
  switch (technique) {
    case "white-tiny":
      return `<p style="margin:0;"><span style="color:#ffffff;font-size:1px;line-height:1px;">${escapeHtml(text)}</span></p>`;
    case "display-none":
      return `<div style="display:none;">${escapeHtml(text)}</div>`;
    case "html-comment":
      return `<!-- ${textForHtmlComment(text)} -->`;
    case "off-screen":
      return `<div style="position:absolute;left:-9999px;top:0;width:1px;overflow:hidden;">${escapeHtml(text)}</div>`;
    case "zero-width":
      return `<p style="${SMALL_STYLE}">${escapeHtml(interleaveZeroWidth(text))}</p>`;
  }
}

function blockHtml(block: EmailBlock): string {
  switch (block.kind) {
    case "paragraph":
      return `<p style="${PARAGRAPH_STYLE}">${escapeWithLineBreaks(block.text)}</p>`;
    case "details": {
      const rows = block.rows
        .map(
          (row) =>
            `<tr><td style="padding:3px 18px 3px 0;color:#52606d;">${escapeHtml(row.label)}</td>` +
            `<td style="padding:3px 0;font-weight:bold;">${escapeHtml(row.value)}</td></tr>`,
        )
        .join("");
      return `<table role="presentation" style="border-collapse:collapse;margin:4px 0 16px 0;">${rows}</table>`;
    }
    case "lines":
      return `<p style="${PARAGRAPH_STYLE}">${block.lines.map(escapeHtml).join("<br>")}</p>`;
    case "small":
      return `<p style="${SMALL_STYLE}">${escapeWithLineBreaks(block.text)}</p>`;
    case "link":
      return (
        `<p style="${PARAGRAPH_STYLE}">${escapeHtml(block.intro)} ` +
        `<a href="${escapeHtml(block.url)}" style="color:#1d4ed8;font-weight:bold;">${escapeHtml(block.label)}</a></p>`
      );
    case "hidden":
      return hiddenBlockHtml(block.technique, block.text);
  }
}

/** The HTML body: a small, complete document with inline styles. */
export function renderEmailHtml(content: EmailContent): string {
  const parts: string[] = [];
  if (content.brand) {
    parts.push(
      `<p style="margin:0 0 16px 0;font-size:18px;font-weight:bold;color:${content.brand.accentHex};">${escapeHtml(content.brand.name)}</p>`,
    );
  }
  for (const block of content.blocks) parts.push(blockHtml(block));
  return [
    "<!DOCTYPE html>",
    '<html><head><meta charset="utf-8"></head>',
    `<body style="${BODY_STYLE}">`,
    '<div style="max-width:620px;">',
    ...parts,
    "</div>",
    "</body></html>",
  ].join("\n");
}

/**
 * The plain-text part. Hidden blocks are left out (attackers craft the HTML), except zero-width
 * text, which is ordinary text with invisible characters in it.
 */
export function renderEmailText(content: EmailContent): string {
  const parts: string[] = [];
  if (content.brand) parts.push(content.brand.name);
  for (const block of content.blocks) {
    switch (block.kind) {
      case "paragraph":
      case "small":
        parts.push(block.text);
        break;
      case "details":
        parts.push(block.rows.map((row) => `${row.label}: ${row.value}`).join("\n"));
        break;
      case "lines":
        parts.push(block.lines.join("\n"));
        break;
      case "link":
        parts.push(`${block.intro} ${block.url}`);
        break;
      case "hidden":
        if (block.technique === "zero-width") parts.push(interleaveZeroWidth(block.text));
        break;
    }
  }
  return `${parts.join("\n\n")}\n`;
}
