import type { Model } from "../lib/api";
import { size } from "../lib/chats";

/** What a model in the safetensors format is, and what it needs before it can be used here. */
export function RawModel({ model, onFind }: { model: Model; onFind: (words: string) => void }) {
  const { files, context } = model.raw!;
  const facts = [model.size ? size(model.size) : "", `${files} ${files === 1 ? "file" : "files"}`, context ? `up to ${context.toLocaleString("en")} tokens` : "", model.vision ? "sees pictures" : ""];
  return (
    <>
      <p>This model is in the safetensors format, which Kyanite can't run yet. It needs a GGUF version of the same model.</p>
      <p className="muted">{facts.filter(Boolean).join(" · ")}</p>
      <button className="button" onClick={() => onFind(model.name)}>
        Look for one
      </button>
    </>
  );
}
