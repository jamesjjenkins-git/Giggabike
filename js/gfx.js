// Shared graphics mode. In HD the game still thinks in 384x216 "logical" units,
// but everything is drawn as smooth vectors at S device pixels per unit.
export const GFX = { hd: true, S: 1 };

export const pxScale = () => (GFX.hd ? GFX.S : 1);

// An offscreen layer sized in logical units, rendered at full resolution.
export function layer(w, h) {
  const S = pxScale();
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * S);
  c.height = Math.ceil(h * S);
  c.lw = w;
  c.lh = h;
  c.getContext('2d').scale(S, S);
  return c;
}

// Draw a layer at a logical position (snapped to whole device pixels so tiles don't seam).
export function blit(ctx, img, x, y) {
  const S = pxScale();
  ctx.drawImage(img, Math.round(x * S) / S, Math.round(y * S) / S, img.lw, img.lh);
}

export function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
