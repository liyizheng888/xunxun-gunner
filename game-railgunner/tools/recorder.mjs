// Canvas2D subset recorder: turns real renderer calls into JSON ops that the
// Python rasteriser can replay without a browser or a canvas implementation.

export class RecordingContext {
  constructor() {
    this.ops = [];
    this.path = [];
    this.fillStyle = '#000000';
    this.strokeStyle = '#000000';
    this.lineWidth = 1;
    this.globalAlpha = 1;
    this.font = '10px sans-serif';
    this.textAlign = 'left';
    this.__recorder = true;
  }
  set fillStyle(v) { this._fill = v; }
  get fillStyle() { return this._fill; }
  set strokeStyle(v) { this._stroke = v; }
  get strokeStyle() { return this._stroke; }
  fillRect(x, y, w, h) {
    this.ops.push({ op: 'rect', x, y, w, h, color: this.fillStyle, alpha: this.globalAlpha });
  }
  // a path is a list of subpaths; moveTo starts a new one, closePath closes it
  beginPath() { this.subs = []; this.path = null; }
  _cur() { if (!this.path) { this.path = { pts: [], closed: false }; (this.subs ||= []).push(this.path); } return this.path; }
  moveTo(x, y) { this.path = null; this._cur().pts.push([x, y]); }
  lineTo(x, y) { this._cur().pts.push([x, y]); }
  closePath() { if (this.path) { this.path.closed = true; const first = this.path.pts[0]; this.path = null; if (first) this.moveTo(first[0], first[1]); } }
  rect(x, y, w, h) {
    this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath();
  }
  arc(x, y, r, a0, a1) {
    const steps = Math.max(8, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 24)));
    for (let i = 0; i <= steps; i += 1) {
      const a = a0 + (a1 - a0) * (i / steps);
      this._cur().pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r]);
    }
  }
  drawImage(image, x, y, w, h, alpha = 1) {
    this.ops.push({ op: 'image', id: image?.id || '', x, y, w, h, alpha });
  }
  fillText(text, x, y) {
    const m = /(\d+(?:\.\d+)?)px/.exec(this.font || '');
    this.ops.push({
      op: 'text', text: String(text), x, y,
      size: Math.max(8, Math.round(m ? Number(m[1]) : 10)),
      color: this.fillStyle, alpha: this.globalAlpha, align: this.textAlign || 'left',
    });
  }
  fill() {
    for (const sp of this.subs || []) {
      if (sp.pts.length > 2) this.ops.push({ op: 'poly', pts: sp.pts, color: this.fillStyle, alpha: this.globalAlpha, mode: 'fill' });
    }
  }
  stroke() {
    for (const sp of this.subs || []) {
      if (sp.pts.length > 1) this.ops.push({ op: 'poly', pts: sp.pts, color: this.strokeStyle, alpha: this.globalAlpha, mode: 'stroke', width: this.lineWidth, closed: sp.closed });
    }
  }
}