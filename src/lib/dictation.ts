/**
 * What is said going into a text that is being changed meanwhile. The speech model gives everything it
 * heard so far each time. Once you change something, what is there is yours: only what is heard after that is added.
 */
export class Dictation {
  /** The text on both sides of the place the words go. */
  private before: string;
  private after: string;
  /** What had been heard when the text was last changed by hand. All of it is in `before`, or was taken out. */
  private had = "";
  private heard = "";
  shown: string;

  constructor(text: string, from: number, to: number) {
    this.before = text.slice(0, from);
    this.after = text.slice(to);
    this.shown = text;
  }

  /** Where the words so far end. */
  get point() {
    return this.shown.length - this.after.length - (this.gap() ? 1 : 0);
  }

  private added(): string {
    if (this.heard.startsWith(this.had)) {
      const more = this.heard.slice(this.had.length);
      // The rest of a word it was in the middle of goes only to that word, and not to what you made of it.
      const word = /\S+$/.exec(this.had)?.[0];
      return word && /^\S/.test(more) && !this.before.endsWith(word) ? more.replace(/^\S+/, "").trim() : more;
    }
    // It thought better of something said before: what comes after as many words.
    const count = this.had.split(/\s+/).filter(Boolean).length;
    return this.heard.split(/\s+/).filter(Boolean).slice(count).join(" ");
  }

  private gap() {
    return !!this.added().trim() && !!this.after && !/^\s/.test(this.after);
  }

  /** Everything heard so far. Gives the whole text. */
  hear(all: string): string {
    this.heard = all;
    let more = this.added();
    if (!more.trim()) return (this.shown = this.before + this.after);
    const goesOn = this.had && this.heard.startsWith(this.had) && this.before.endsWith(/\S+$/.exec(this.had)?.[0] ?? "\n") && /^\S/.test(more);
    if (!goesOn) more = (this.before && !/\s$/.test(this.before) ? " " : "") + more.trimStart();
    return (this.shown = this.before + more + (this.gap() ? " " : "") + this.after);
  }

  /** The text was changed by hand into this. */
  change(now: string) {
    const was = this.shown;
    const point = this.point;
    let start = 0;
    while (start < was.length && start < now.length && was[start] === now[start]) start++;
    let end = 0;
    while (end < was.length - start && end < now.length - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end++;
    // Changed after it, the place stays. Changed before it, it moves along. Changed across it, it comes after the change.
    const at = start > point ? point : was.length - end <= point ? point + now.length - was.length : now.length - end;
    this.before = now.slice(0, at);
    this.after = now.slice(at);
    this.had = this.heard;
    this.shown = now;
  }
}
