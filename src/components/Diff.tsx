import { useEffect, useState } from "react";
import { api, type Call, type Shown } from "../lib/api";
import { Save } from "./Picture";
import { seen } from "../lib/seen";

type Row = { kind: "same" | "gone" | "new"; text: string; was?: number; is?: number };
const AROUND = 3;

/** What changed between two texts, line by line. */
export function lines(before: string, after: string): Row[] {
  const cut = (text: string) => (text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : []);
  const [a, b] = [cut(before), cut(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const middle: Row[] = [];
  let [i, j] = [0, 0];
  // Too much to compare every line with every other: all of it is shown as changed.
  if (x.length * y.length <= 4_000_000) {
    const wide = y.length + 1;
    const best = new Uint32Array((x.length + 1) * wide);
    for (let n = x.length - 1; n >= 0; n--) for (let m = y.length - 1; m >= 0; m--) best[n * wide + m] = x[n] === y[m] ? best[(n + 1) * wide + m + 1] + 1 : Math.max(best[(n + 1) * wide + m], best[n * wide + m + 1]);
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) middle.push({ kind: "same", text: x[i++], was: start + i, is: start + ++j });
      else if (best[(i + 1) * wide + j] >= best[i * wide + j + 1]) middle.push({ kind: "gone", text: x[i++], was: start + i });
      else middle.push({ kind: "new", text: y[j++], is: start + j });
    }
  }
  while (i < x.length) middle.push({ kind: "gone", text: x[i++], was: start + i });
  while (j < y.length) middle.push({ kind: "new", text: y[j++], is: start + j });
  const same = (from: number, to: number, shift: number): Row[] => a.slice(from, to).map((text, n) => ({ kind: "same", text, was: from + n + 1, is: from + n + 1 + shift }));
  return [...same(0, start, 0), ...middle, ...same(a.length - end, a.length, b.length - a.length)];
}

function File({ path, before, after }: Shown["files"][number]) {
  const [all, setAll] = useState(false);
  const how = !before ? "new" : !after ? "deleted" : "";
  const plain = [before, after].every((side) => !side || side.text !== undefined);
  const rows = plain ? lines(before?.text ?? "", after?.text ?? "") : [];
  const near = new Set<number>();
  rows.forEach((row, n) => row.kind !== "same" && Array.from({ length: AROUND * 2 + 1 }, (_, d) => near.add(n + d - AROUND)));
  const wanted = rows.map((row, n) => ({ row, n })).filter(({ n }) => near.has(n));
  const drawn = all ? wanted : wanted.slice(0, 160);
  const count = (kind: Row["kind"]) => rows.filter((r) => r.kind === kind).length;
  return (
    <div className="diff">
      <header>
        <b>{seen(path)}</b>
        <span>
          {how} {plain && count("new") > 0 && <i className="is-new">+{count("new")}</i>} {plain && count("gone") > 0 && <i className="is-gone">−{count("gone")}</i>}
          {after?.text !== undefined && <Save what="a copy of this file" save={async () => (await api.save(path.split(/[\\/]/).pop()!, { text: after.text! })).saved} />}
        </span>
      </header>
      {!plain && <p className="muted">{before?.big || after?.big ? "This file is too big to be shown here." : "This is not a text file, so there is nothing to show."}</p>}
      {drawn.length > 0 && (
        <div className="diff-body">
          {drawn.map(({ row, n }, at) => (
            <div key={n} className={`is-${row.kind}${at > 0 && drawn[at - 1].n !== n - 1 ? " is-apart" : ""}`}>
              <i>{row.is ?? row.was}</i>
              <code>{seen(row.text) || " "}</code>
            </div>
          ))}
        </div>
      )}
      {drawn.length < wanted.length && <button onClick={() => setAll(true)}>Show all {wanted.length.toLocaleString()} lines</button>}
    </div>
  );
}

/** What a tool changed in the folder, or is about to. */
export function Changes({ call, look }: { call: Call; look: (call: Call) => Promise<Shown> }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    look(call).then((found) => !gone && setShown(found), (why: Error) => !gone && setBad(why.message));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- what it did does not change, only whether it was done
  }, [call.id, call.state, look]);
  if (bad) return <p className="muted">{bad}</p>;
  if (!shown) return null;
  return (
    <div className="diffs">
      {shown.files.map((file) => (
        <File key={file.path} {...file} />
      ))}
      {shown.more > 0 && <p className="muted">And {shown.more} more files.</p>}
      {shown.missed.length > 0 && <p className="muted is-bad">Also changed, but too big for what was there to be kept, so this cannot be undone: {shown.missed.slice(0, 12).join(", ")}{shown.missed.length > 12 ? ` and ${shown.missed.length - 12} more` : ""}</p>}
    </div>
  );
}
