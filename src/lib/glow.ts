/** Draws on a hidden canvas first, so that all of it can glow. */
export class Glow {
  ink = document.createElement("canvas");
  on = this.ink.getContext("2d")!;
  private to: CanvasRenderingContext2D;
  wide = 0;
  high = 0;
  private dpr = 0;
  constructor(readonly canvas: HTMLCanvasElement) {
    this.to = canvas.getContext("2d")!;
  }
  size(wide: number, high: number) {
    const dpr = (this.dpr = window.devicePixelRatio || 1);
    [this.wide, this.high] = [Math.ceil(wide), Math.ceil(high)];
    for (const c of [this.canvas, this.ink]) [c.width, c.height] = [this.wide * dpr, this.high * dpr];
    Object.assign(this.canvas.style, { width: `${this.wide}px`, height: `${this.high}px` });
    this.on.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.to.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  clear() {
    // The page was zoomed, or moved to another screen.
    if (this.dpr !== (window.devicePixelRatio || 1)) this.size(this.wide, this.high);
    this.on.clearRect(0, 0, this.wide, this.high);
  }
  show(glow: number, soft: number) {
    const { to, wide, high } = this;
    to.clearRect(0, 0, wide, high);
    to.globalCompositeOperation = "lighter";
    for (const [blur, alpha] of [[soft, glow], [soft / 3.5, glow * 0.8], [0, 1]]) {
      to.filter = blur ? `blur(${blur}px)` : "none";
      // Over 1 it is drawn again on top of itself.
      for (let left = alpha; left > 0.01; left -= 1) {
        to.globalAlpha = Math.min(1, left);
        to.drawImage(this.ink, 0, 0, wide, high);
      }
    }
    to.filter = "none";
  }
}
