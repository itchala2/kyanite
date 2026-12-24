import { memo, type ReactNode, useState } from "react";
import { Save } from "../components/Picture";
import { api } from "./api";
import { codeName } from "./save";

/**
 * A small Markdown renderer for replies, from Prism's. It builds React elements and never
 * injects HTML, so nothing a model writes can run here. Pictures in Markdown are not fetched.
 */

function Code({ language, text }: { language: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  return (
    <div className="code">
      <header>
        <span>{language || "code"}</span>
        <div>
          <button onClick={copy}>{copied ? "Copied" : "Copy"}</button>
          <Save what="this as a file" save={async () => (await api.save(codeName(language), { text })).saved} />
        </div>
      </header>
      <pre>{text}</pre>
    </div>
  );
}

const INLINE = /(`[^`\n]+`)|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|(?<![\w*])\*([^*\n]+)\*(?!\w)/g;

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index;
    if (at > last) out.push(text.slice(last, at));
    const k = `${key}-${n++}`;
    const [whole, code, label, href, bold, italic] = match;
    if (code) {
      out.push(<code key={k}>{code.slice(1, -1)}</code>);
    } else if (label && href) {
      out.push(
        /^https?:\/\//i.test(href) ? (
          <a
            key={k}
            href={href}
            title={href}
            onClick={(e) => {
              e.preventDefault();
              void api.openLink(href);
            }}
          >
            {label}
          </a>
        ) : (
          label
        ),
      );
    } else if (bold) {
      out.push(<strong key={k}>{inline(bold, k)}</strong>);
    } else if (italic) {
      out.push(<em key={k}>{italic}</em>);
    }
    last = at + whole.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

/** Kept from redrawing while other messages change, so a long chat stays quick as a reply is written. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const key = `b${i}`;

    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
    if (fence) {
      const code: string[] = [];
      i++;
      // It ends at the same marks, at least as many; until then it is still being written.
      const end = (l: string) => l.trim().length >= fence[2].length && [...l.trim()].every((c) => c === fence[2][0]);
      while (i < lines.length && !end(lines[i])) code.push(lines[i++].replace(new RegExp(`^\\s{0,${fence[1].length}}`), ""));
      i++;
      blocks.push(<Code key={key} language={fence[3]} text={code.join("\n")} />);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4";
      blocks.push(<Tag key={key}>{inline(heading[2], key)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      blocks.push(<hr key={key} />);
      i++;
      continue;
    }
    if (line.trimStart().startsWith("|") && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trimStart().startsWith("|")) rows.push(cells(lines[i++]));
      blocks.push(
        <table key={key}>
          <thead>
            <tr>
              {head.map((cell, c) => (
                <th key={c}>{inline(cell, `${key}h${c}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>{inline(cell, `${key}r${r}c${c}`)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    if (line.trimStart().startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith(">")) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push(<blockquote key={key}>{inline(quote.join(" "), key)}</blockquote>);
      continue;
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
    if (item.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const start = ordered ? parseInt(line.trim(), 10) : undefined;
      const items: { depth: number; text: string }[] = [];
      while (i < lines.length) {
        const match = item.exec(lines[i]);
        if (match) {
          items.push({ depth: Math.min(Math.floor(match[1].replace(/\t/g, "  ").length / 2), 4), text: match[3] });
        } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) {
          // A wrapped line belongs to the item above it.
          items[items.length - 1].text += ` ${lines[i].trim()}`;
        } else {
          break;
        }
        i++;
      }
      const List = (ordered ? "ol" : "ul") as "ol";
      blocks.push(
        <List key={key} {...(ordered ? { start } : {})}>
          {items.map((entry, n) => {
            const box = /^\[( |x|X)\]\s+(.*)$/.exec(entry.text);
            return (
              <li key={n} style={{ marginLeft: entry.depth * 18 }} className={box ? "is-task" : undefined}>
                {box && <input type="checkbox" checked={box[1] !== " "} readOnly />}
                {inline(box ? box[2] : entry.text, `${key}i${n}`)}
              </li>
            );
          })}
        </List>,
      );
      continue;
    }
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|\s*```|\s*~~~|\s*>|\s*([-*+]|\d+[.)])\s)/.test(lines[i]) &&
      !(paragraph.length && lines[i].trimStart().startsWith("|"))
    ) {
      paragraph.push(lines[i++].trim());
    }
    if (paragraph.length === 0) paragraph.push(lines[i++].trim());
    blocks.push(<p key={key}>{paragraph.flatMap((text, n) => (n ? [<br key={`${key}br${n}`} />, ...inline(text, `${key}l${n}`)] : inline(text, `${key}l0`)))}</p>);
  }

  return <div className="markdown">{blocks}</div>;
});
