/**
 * Model pages on Hugging Face mix Markdown with HTML. This makes plain Markdown of them, which our own
 * renderer shows without running or fetching anything: pictures go, words, links and tables stay.
 */

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", bull: "•", rarr: "→", times: "×", copy: "©", trade: "™", reg: "®" };

const flat = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

function table(html: string): string {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/table>|$)/gi)].map((row) => [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)(?=<t[hd]\b|<\/tr>|$)/gi)].map((cell) => marks(cell[1]).replace(/\s+/g, " ").replace(/\|/g, "/").trim()));
  const full = rows.filter((row) => row.some(Boolean));
  if (!full.length) return "";
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return `\n\n${line(full[0])}\n|${" --- |".repeat(full[0].length)}\n${full.slice(1).map(line).join("\n")}\n\n`;
}

/** What HTML has a Markdown word for, and then away with the rest. */
function marks(text: string): string {
  return text
    .replace(/<(script|style|svg|video|audio|iframe)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*?href\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inside: string) => (flat(inside) ? `[${flat(inside)}](${href.trim()})` : ""))
    .replace(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inside: string) => (flat(inside) ? `**${flat(inside)}**` : ""))
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inside: string) => (flat(inside) ? `\`${flat(inside)}\`` : ""))
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inside: string) => `\n\n${"#".repeat(Number(level))} ${flat(inside)}\n\n`)
    .replace(/<summary\b[^>]*>([\s\S]*?)<\/summary>/gi, (_, inside: string) => `\n\n**${flat(inside).replace(/\*\*/g, "")}**\n\n`)
    .replace(/<li\b[^>]*>\s*/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|ul|ol|section|details|center|table|blockquote|pre)\b[^>]*>/gi, "\n\n")
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? whole;
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    });
}

function words(text: string): string {
  return marks(
    text
      .replace(/<!--[\s\S]*?(-->|$)/g, "")
      // Pictures, also those that are links, and what stands for one elsewhere on the page.
      .replace(/\[\s*!\[[^\]]*\]\([^)]*\)\s*\]\([^)]*\)/g, "")
      .replace(/!\[[^\]]*\](\([^)]*\)|\[[^\]]*\])/g, "")
      .replace(/<img\b[^>]*>/gi, "")
      .replace(/<table\b[\s\S]*?<\/table>/gi, table),
  )
    .replace(/\\([~_*#|[\]()<>.!$-])/g, "$1")
    .split("\n")
    // Indented by the HTML around it, a line is not code.
    .map((line) => (/^\s*([-*+]|\d+[.)])\s/.test(line) ? line.trimEnd() : line.trim()))
    .filter((line) => !/^[-*+]$/.test(line.trim()))
    .join("\n");
}

export function tidy(page: string): string {
  const text = page.replace(/\r\n/g, "\n").replace(/^\uFEFF?\s*---\n[\s\S]*?\n---\s*(\n|$)/, "");
  // What is in a block of code stays as it is.
  return text
    .split(/(^[ \t]*(?:```|~~~)[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$)/m)
    .map((part, n) => (n % 2 ? part : words(part)))
    .join("\n")
    .replace(/^(\s*>\s*)\[!(\w+)\]/gm, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^([-*+] .*)\n\n(?=[-*+] )/gm, "$1\n")
    .trim();
}
