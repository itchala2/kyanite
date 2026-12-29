// The dark behind the crystal while Kyanite updates, so that it stands out on any wallpaper. It is
// the crystal's own shape, blurred, on a haze that is nothing at its edge: there must be no box to see.
// Small and slow on purpose. It is all blur, so nobody can tell, and it costs next to nothing.

const DARK = "2 8 28";
/** On a bright desktop the letters are dark, and what is behind them is light. */
const LIGHT = "238 244 251";
const SMALL = 5;
/** How dark the haze is in the middle, and the shadows on it: how soft, and how often. */
const HAZE = 0.5;
const SHADOW: [number, number][] = [[20, 3], [6, 2]];
/** How much wider than the crystal. */
const ROOM = 1.5;

export class Haze {
  private paper: CanvasRenderingContext2D;
  private shape = document.createElement("canvas").getContext("2d")!;
  private size = 0;
  private drawn = -1;

  constructor(private el: HTMLCanvasElement) {
    this.paper = el.getContext("2d")!;
  }

  /** Around the middle x, y, for a crystal of this size. */
  lay(x: number, y: number, size: number) {
    this.size = Math.round((size * ROOM) / SMALL);
    this.drawn = -1;
    for (const canvas of [this.el, this.shape.canvas]) canvas.width = canvas.height = this.size;
    const wide = size * ROOM;
    this.el.style.cssText = `width:${wide}px;height:${wide}px;left:${x - wide / 2}px;top:${y - wide / 2}px;opacity:0`;
  }

  /** `there` from 0 to 1. `clock` in seconds. */
  draw(crystal: HTMLCanvasElement, there: number, clock: number, light = false) {
    this.el.style.opacity = there.toFixed(3);
    if (!there || !this.size || Math.abs(clock - this.drawn) < 0.09) return;
    this.drawn = clock;
    const { paper, shape, size } = this;
    const colour = light ? LIGHT : DARK;
    const inside = size / ROOM;
    const edge = (size - inside) / 2;
    shape.globalCompositeOperation = "copy";
    shape.drawImage(crystal, edge, edge, inside, inside);
    shape.globalCompositeOperation = "source-in";
    shape.fillStyle = `rgb(${colour})`;
    shape.fillRect(0, 0, size, size);

    paper.clearRect(0, 0, size, size);
    const haze = paper.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    // Eased at both ends, or a ring can be seen where it stops.
    for (let n = 0; n <= 10; n++) haze.addColorStop(n / 10, `rgb(${colour} / ${(HAZE * (0.5 + 0.5 * Math.cos((Math.PI * n) / 10))).toFixed(3)})`);
    paper.fillStyle = haze;
    paper.fillRect(0, 0, size, size);
    for (const [blur, times] of SHADOW) {
      paper.filter = `blur(${blur / SMALL}px)`;
      for (let n = 0; n < times; n++) paper.drawImage(shape.canvas, 0, 0);
    }
    paper.filter = "none";
  }
}
