/** Marks what cannot be seen in a text, or shows it in another order than it is in, so that what is read is what will be used. */
export const seen = (text: string) =>
  text
    // A lone one starts a new line for a program, but not on the screen.
    .replace(/\r(?!\n)/g, "⟨CR⟩\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e007f}]/gu, (c) => `⟨${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
