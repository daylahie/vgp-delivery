/*
 * Theo dõi vị trí so với tuyến đang đi (các phép tính thuần, không đụng giao diện).
 * Dùng được trong trình duyệt và Node (cho test).
 *  - project: chiếu một điểm lên đường gấp khúc -> khoảng cách tới đường, đã đi bao xa, còn bao xa
 *  - match: bám chấm vị trí vào tuyến khi đang ở sát tuyến
 *  - split: tách đường thành phần đã đi và phần còn lại tại điểm chiếu
 *  - OffRoute: báo lệch tuyến khi xa đường quá ngưỡng liên tục một lúc (tránh báo nhầm vì GPS nhảy)
 *  - bearing / distance: hướng và khoảng cách giữa hai điểm [vĩ độ, kinh độ]
 */
(function (root) {
  'use strict';

  const KY = 110540;
  const kxAt = lat => Math.cos(lat * Math.PI / 180) * 111320;

  /** Khoảng cách (m) giữa hai điểm [lat, lon]. */
  function distance(a, b) {
    const kx = kxAt((a[0] + b[0]) / 2);
    return Math.hypot((a[0] - b[0]) * KY, (a[1] - b[1]) * kx);
  }

  /** Hướng từ a tới b, độ theo chiều kim đồng hồ từ hướng bắc (0–360). */
  function bearing(a, b) {
    const kx = kxAt((a[0] + b[0]) / 2);
    const deg = Math.atan2((b[1] - a[1]) * kx, (b[0] - a[0]) * KY) * 180 / Math.PI;
    return (deg + 360) % 360;
  }

  /**
   * Chiếu điểm p lên đường gấp khúc path ([[lat, lon], ...]).
   * hint = {along, slack}: lần trước đã đi được along mét, từ đó tới giờ chỉ có thể xê dịch chừng slack mét. Tuyến có thể
   * chạy qua cùng một chỗ hai lần (đi vào rồi quay ra); nhờ hint mà điểm chiếu không nhảy sang nhánh kia.
   * @returns {{dist:number, along:number, total:number, seg:number, t:number, pt:number[], near:number}}
   *   dist: khoảng cách từ p tới điểm chiếu (m); along: đã đi dọc đường (m); total: độ dài cả đường (m);
   *   seg, t: đoạn được chọn và vị trí trong đoạn (0–1); pt: điểm chiếu [lat, lon]; near: khoảng cách ngắn nhất tới cả đường (m).
   */
  function project(path, p, hint) {
    const kx = kxAt(p[0]);
    const xy = q => [(q[1] - p[1]) * kx, (q[0] - p[0]) * KY];   // p là gốc toạ độ
    let total = 0, near = Infinity, score = Infinity, best = {dist: Infinity, along: 0, seg: 0, t: 0};
    for (let i = 0; i < path.length - 1; i++) {
      const [ax, ay] = xy(path[i]), [bx, by] = xy(path[i + 1]);
      const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
      const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (len * len))) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      const along = total + t * len;
      // xa chỗ lần trước hơn mức có thể đi thì bị trừ điểm (tối đa 30 m, để vẫn bắt kịp nếu lần trước sai)
      const sc = d + (hint ? Math.min(30, Math.max(0, Math.abs(along - hint.along) - hint.slack) * .3) : 0);
      if (d < near) near = d;
      if (sc < score) { score = sc; best = {dist: d, along, seg: i, t}; }
      total += len;
    }
    if (path.length < 2) { const d = path.length ? distance(path[0], p) : Infinity; return {dist: d, near: d, along: 0, total: 0, seg: 0, t: 0, pt: path[0] || p}; }
    const a = path[best.seg], b = path[best.seg + 1];
    return Object.assign(best, {total, near, pt: [a[0] + (b[0] - a[0]) * best.t, a[1] + (b[1] - a[1]) * best.t]});
  }

  /** Tách đường tại điểm chiếu: done = từ đầu tới điểm chiếu, rest = từ điểm chiếu tới cuối. */
  function split(path, proj) {
    return {
      done: path.slice(0, proj.seg + 1).concat([proj.pt]),
      rest: [proj.pt].concat(path.slice(proj.seg + 1)),
    };
  }

  /** Lệch tuyến = cách đường hơn maxDist mét liên tục ít nhất holdMs mili giây. */
  class OffRoute {
    constructor(maxDist = 40, holdMs = 10000) { this.maxDist = maxDist; this.holdMs = holdMs; this.since = null; }
    /** Gọi mỗi lần có vị trí mới; trả về true nếu đang lệch tuyến. */
    update(dist, now) {
      if (!(dist > this.maxDist)) { this.since = null; return false; }
      if (this.since === null) this.since = now;
      return now - this.since >= this.holdMs;
    }
    reset() { this.since = null; }
  }

  /**
   * Vị trí đứng yên chính xác hơn một lần định vị: trung bình các lần trong windowMs gần nhất, cách lần cuối ≤ radius mét,
   * lần nào sai số nhỏ thì nặng ký hơn. fixes = [{lat, lon, acc, t}], cũ → mới. Trả về {lat, lon, acc, n} hoặc null.
   */
  function steady(fixes, now, windowMs = 15000, radius = 25) {
    const last = fixes[fixes.length - 1];
    if (!last || now - last.t > windowMs) return null;
    const use = fixes.filter(f => now - f.t <= windowMs && distance([f.lat, f.lon], [last.lat, last.lon]) <= radius);
    let w = 0, lat = 0, lon = 0;
    use.forEach(f => { const k = 1 / Math.pow(Math.max(3, f.acc), 2); w += k; lat += f.lat * k; lon += f.lon * k; });
    return {lat: lat / w, lon: lon / w, acc: Math.min(...use.map(f => f.acc)), n: use.length};
  }

  /**
   * Bám tuyến: vị trí nên hiện trên bản đồ. Đang ở sát tuyến thì đặt chấm lên đúng mặt đường (GPS giữa các tòa cao trôi cỡ 10 m,
   * bám tuyến giảm sai số còn khoảng một nửa); xa hơn mức sai số cho phép thì giữ nguyên vị trí GPS.
   * fix = {lat, lon, acc, heading}; pr = kết quả project; path = tuyến; max = mức xa nhất còn bám (m).
   */
  function match(fix, pr, path, max = 30) {
    if (!pr || pr.dist > Math.min(max, Math.max(20, (fix.acc || 0) * 1.5))) return fix;
    const out = Object.assign({}, fix, {lat: pr.pt[0], lon: pr.pt[1], matched: true});
    if (fix.heading != null && path[pr.seg + 1]) {   // mũi tên chỉ dọc theo đường nếu đang chạy gần đúng hướng đó
      const b = bearing(path[pr.seg], path[pr.seg + 1]), diff = Math.abs((b - fix.heading + 540) % 360 - 180);
      if (diff < 60) out.heading = b;
    }
    return out;
  }

  const api = {distance, bearing, project, split, steady, match, OffRoute};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VgpTrack = api;
})(typeof self !== 'undefined' ? self : this);
