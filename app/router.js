/*
 * Tìm đường ngay trên máy, từ một toạ độ bất kỳ (không cần mạng).
 * Dùng cho: tính lại đường từ đúng chỗ đang đứng, và cập nhật ma trận khi vị trí một sảnh được sửa.
 * Mạng đường lấy từ data.json (modes[mode].graph, sinh bởi pipeline/04_build_matrix.py).
 * Dùng được trong trình duyệt và Node (cho test).
 */
(function (root) {
  'use strict';

  const KY = 110540;

  // Giải mã polyline độ chính xác 1e-6
  function decode6(str) {
    const out = [];
    let i = 0, lat = 0, lon = 0;
    while (i < str.length) {
      for (let k = 0; k < 2; k++) {
        let b, shift = 0, res = 0;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
        const d = (res & 1) ? ~(res >> 1) : (res >> 1);
        if (k === 0) lat += d; else lon += d;
      }
      out.push([lat / 1e6, lon / 1e6]);
    }
    return out;
  }

  class Heap {
    constructor() { this.k = []; this.v = []; }
    get size() { return this.k.length; }
    push(key, val) {
      const {k, v} = this; let i = k.length;
      while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
      k[i] = key; v[i] = val;
    }
    pop() {
      const {k, v} = this, top = [k[0], v[0]], key = k.pop(), val = v.pop(), n = k.length;
      if (n) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1; if (c >= n) break;
          if (c + 1 < n && k[c + 1] < k[c]) c++;
          if (k[c] >= key) break;
          k[i] = k[c]; v[i] = v[c]; i = c;
        }
        k[i] = key; v[i] = val;
      }
      return top;
    }
  }

  class Router {
    /**
     * graph = {n: polyline các nút, e: [u, v, …]}; u âm (−u−1) là cạnh một chiều u→v.
     * rings = khối nhà [[[lat, lon], …], …]: sảnh không được nối vào đường bằng đoạn đi xuyên nhà (giống 03_build_graph.py).
     */
    constructor(graph, rings) {
      this.nodes = decode6(graph.n);
      this.kx = Math.cos(this.nodes[0][0] * Math.PI / 180) * 111320;
      this.xy = this.nodes.map(p => this.toXY(p));
      this.rings = (rings || []).map(r => {
        const g = r.map(p => this.toXY(p)), x = g.map(p => p[0]), y = g.map(p => p[1]);
        return {g, x0: Math.min(...x), x1: Math.max(...x), y0: Math.min(...y), y1: Math.max(...y)};
      });
      this.edges = [];
      this.out = this.nodes.map(() => []); this.inn = this.nodes.map(() => []);
      for (let i = 0; i < graph.e.length; i += 2) {
        const one = graph.e[i] < 0, u = one ? -graph.e[i] - 1 : graph.e[i], v = graph.e[i + 1];
        const len = Math.hypot(this.xy[u][0] - this.xy[v][0], this.xy[u][1] - this.xy[v][1]);
        this.edges.push({u, v, one, len});
        this.out[u].push([v, len]); this.inn[v].push([u, len]);
        if (!one) { this.out[v].push([u, len]); this.inn[u].push([v, len]); }
      }
    }
    toXY(p) { return [p[1] * this.kx, p[0] * KY]; }

    /** Đoạn p→q (mét) có đi xuyên khối nhà không; bỏ qua phần sát mép dưới 0,7 m. */
    crosses(p, q) {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < 1) return false;
      const n = Math.max(3, Math.floor(d / 1.5));
      return this.rings.some(r => {
        if (Math.max(p[0], q[0]) < r.x0 || Math.min(p[0], q[0]) > r.x1 || Math.max(p[1], q[1]) < r.y0 || Math.min(p[1], q[1]) > r.y1) return false;
        for (let k = 1; k < n; k++) {
          const x = p[0] + (q[0] - p[0]) * k / n, y = p[1] + (q[1] - p[1]) * k / n; let c = false, m = Infinity;
          for (let i = 0, j = r.g.length - 1; i < r.g.length; j = i++) {
            const [ax, ay] = r.g[j], [bx, by] = r.g[i], dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
            if ((ay > y) !== (by > y) && x < dx * (y - ay) / dy + ax) c = !c;
            const t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
            m = Math.min(m, Math.hypot(ax + t * dx - x, ay + t * dy - y));
          }
          if (c && m > 0.7) return true;
        }
        return false;
      });
    }

    /**
     * Gắn một điểm vào đoạn đường gần nhất.
     * heading (độ, hướng đang chạy): đường một chiều ngược hướng bị phạt, để không gắn nhầm sang làn bên kia dải phân cách.
     * @returns {{e:object, t:number, d:number, q:number[], p:number[]}} t: vị trí trên đoạn u→v (0–1), d: cách đường (m)
     */
    snap(p, heading) {
      const [px, py] = this.toXY(p);
      let best = null, bs = Infinity;
      for (const e of this.edges) {
        const [ax, ay] = this.xy[e.u], [bx, by] = this.xy[e.v], dx = bx - ax, dy = by - ay;
        const t = e.len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (e.len * e.len))) : 0;
        const d = Math.hypot(ax + t * dx - px, ay + t * dy - py);
        if (d >= bs) continue;
        let score = d;
        if (heading != null && e.one) {
          const diff = Math.abs((Math.atan2(dx, dy) * 180 / Math.PI - heading + 540) % 360 - 180);
          if (diff > 100) score += 30;
        }
        if (score < bs) { bs = score; best = {e, t, d}; }
      }
      const a = this.nodes[best.e.u], b = this.nodes[best.e.v];
      best.q = [a[0] + (b[0] - a[0]) * best.t, a[1] + (b[1] - a[1]) * best.t]; best.p = p;
      return best;
    }

    /** Gắn một sảnh: đoạn đường gần nhất (trong 150 m) mà đường nối không xuyên nhà; không có thì lấy đoạn gần nhất. */
    snapStop(p) {
      const a = this.toXY(p), first = this.snap(p);
      if (!this.rings.length || !this.crosses(a, this.toXY(first.q))) return first;
      const c = [];
      for (const e of this.edges) {
        const [ax, ay] = this.xy[e.u], [bx, by] = this.xy[e.v], dx = bx - ax, dy = by - ay;
        const t = e.len ? Math.max(0, Math.min(1, ((a[0] - ax) * dx + (a[1] - ay) * dy) / (e.len * e.len))) : 0, q = [ax + t * dx, ay + t * dy];
        const d = Math.hypot(q[0] - a[0], q[1] - a[1]);
        if (d < 150) c.push({e, t, d, xy: q});
      }
      const s = c.sort((x, y) => x.d - y.d).find(x => !this.crosses(a, x.xy));
      return s ? {e: s.e, t: s.t, d: s.d, q: [s.xy[1] / KY, s.xy[0] / this.kx], p} : first;
    }

    /** Dijkstra từ điểm đã gắn; back = true: khoảng cách từ mọi nút tới điểm đó. */
    tree(s, back) {
      const n = this.nodes.length, dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
      const adj = back ? this.inn : this.out, h = new Heap(), {u, v, one, len} = s.e;
      const seed = (x, d) => { if (d < dist[x]) { dist[x] = d; h.push(d, x); } };
      // đi xuôi: tới v luôn được, tới u chỉ khi hai chiều; đi ngược thì đảo lại
      if (back ? !one : true) seed(v, s.d + len * (1 - s.t));
      if (back ? true : !one) seed(u, s.d + len * s.t);
      while (h.size) {
        const [d, x] = h.pop();
        if (d > dist[x]) continue;
        for (const [y, w] of adj[x]) if (d + w < dist[y] - 1e-9) { dist[y] = d + w; prev[y] = x; h.push(d + w, y); }
      }
      return {s, back: !!back, dist, prev};
    }

    /** Quãng đường và hình dạng từ gốc của cây tới điểm b (hoặc từ b tới gốc nếu cây ngược). */
    reach(tree, b) {
      const {s, back, dist, prev} = tree, {u, v, one, len} = b.e;
      let best = Infinity, via = -1;
      const tryVia = (x, d) => { if (d < best) { best = d; via = x; } };
      if (back ? !one : true) tryVia(u, dist[u] + len * b.t + b.d);
      if (back ? true : !one) tryVia(v, dist[v] + len * (1 - b.t) + b.d);
      if (b.e === s.e) {   // cùng một đoạn đường: đi thẳng nếu đúng chiều
        const fwd = back ? b.t <= s.t : b.t >= s.t;
        if (fwd || !one) tryVia(-2, Math.abs(b.t - s.t) * len + s.d + b.d);
      }
      if (best === Infinity) return {d: -1, path: null};
      const mid = [];
      for (let x = via; x >= 0; x = prev[x]) mid.push(this.nodes[x]);
      const path = [b.p, b.q, ...mid, s.q, s.p];   // từ b về gốc
      return {d: best, path: back ? path : path.reverse()};
    }

    route(a, b, heading) { return this.reach(this.tree(this.snap(a, heading)), this.snapStop(b)); }
  }

  /**
   * Cập nhật ma trận khi vị trí các tòa `moved` đổi: tính lại hàng và cột của chúng, giữ nguyên phần còn lại.
   * mode = {dist, path, graph}; pts = toạ độ [lat, lon] mọi tòa (đã có vị trí mới). path nhận mảng điểm thay cho chuỗi mã hoá.
   */
  function moveStops(router, mode, pts, moved) {
    const snaps = pts.map(p => router.snapStop(p));
    for (const i of moved) {
      const out = router.tree(snaps[i]), inn = router.tree(snaps[i], true);
      for (let j = 0; j < pts.length; j++) {
        if (j === i) continue;
        const a1 = router.reach(out, snaps[j]), a2 = router.reach(inn, snaps[j]);
        if (a1.d >= 0) { mode.dist[i][j] = Math.round(a1.d); mode.path[i][j] = a1.path; }
        if (a2.d >= 0) { mode.dist[j][i] = Math.round(a2.d); mode.path[j][i] = a2.path; }
      }
    }
  }

  /**
   * Vị trí học được từ các lần giao: trung vị các mẫu GPS, chỉ khi đủ mẫu, các mẫu gần nhau,
   * và lệch hẳn khỏi vị trí gốc. Vị trí gốc (theo bản vẽ) sai cỡ 2–3 m, còn GPS giữa các tòa cao sai 10–20 m,
   * nên lệch ít hơn minMove thì giữ nguyên bản gốc. samples = [{la, lo}]. Trả về [lat, lon] hoặc null.
   */
  function learnedPos(samples, orig, minN = 4, maxSpread = 15, minMove = 30) {
    if (!samples || samples.length < minN) return null;
    const med = a => { const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
    const la = med(samples.map(s => s.la)), lo = med(samples.map(s => s.lo)), kx = Math.cos(la * Math.PI / 180) * 111320;
    const off = med(samples.map(s => Math.hypot((s.la - la) * KY, (s.lo - lo) * kx)));
    if (off > maxSpread) return null;
    return !orig || Math.hypot((la - orig[0]) * KY, (lo - orig[1]) * kx) >= minMove ? [la, lo] : null;
  }

  const api = {Router, moveStops, learnedPos, decode6};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VgpRouter = api;
})(typeof self !== 'undefined' ? self : this);
