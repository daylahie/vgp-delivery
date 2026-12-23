/*
 * Bản đồ vector tự vẽ bằng Canvas (không cần ảnh nền, chạy offline).
 * Lớp nền: ranh giới khu, đường, khối nhà, nhãn mã tòa.
 * Lớp lộ trình: tuyến theo thứ tự, mũi tên chiều đi, ghim đánh số, điểm xuất phát.
 * Vị trí GPS: chấm có vòng sai số, hình quạt chỉ hướng khi đang di chuyển, trượt đều giữa hai lần cập nhật,
 * chuyển xám khi mất tín hiệu. follow = camera đi liền theo chấm.
 * Cử chỉ: kéo 1 ngón (thả tay còn trôi nhẹ), chụm 2 ngón, chạm đúp để phóng to, cuộn chuột trên máy tính.
 * Để mượt: lớp nền (nhà, đường) vẽ sẵn ra một ảnh rộng hơn màn hình một chút; kéo bản đồ chỉ việc dời ảnh,
 * hết lề hoặc đổi mức phóng mới vẽ lại. Tuyến, ghim, nhãn, chấm GPS vẽ đè lên mỗi khung hình.
 */
(function () {
  'use strict';

  // Giải mã polyline (độ chính xác 1e-5)
  function decode(str) {
    const out = [];
    let i = 0, lat = 0, lon = 0;
    while (i < str.length) {
      for (let k = 0; k < 2; k++) {
        let b, shift = 0, res = 0;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
        const d = (res & 1) ? ~(res >> 1) : (res >> 1);
        if (k === 0) lat += d; else lon += d;
      }
      out.push([lat / 1e5, lon / 1e5]);
    }
    return out;
  }

  // Phép chiếu phẳng cục bộ (mét)
  let LAT0 = 10.84, LON0 = 106.84, KX = Math.cos(LAT0 * Math.PI / 180) * 111320, KY = 110540;
  function setOrigin(lat, lon) { LAT0 = lat; LON0 = lon; KX = Math.cos(lat * Math.PI / 180) * 111320; }
  const P = (lat, lon) => [(lon - LON0) * KX, (lat - LAT0) * KY];
  const PL = pts => pts.map(p => P(p[0], p[1]));

  let BASE = null;
  function prepareBase(map) {
    const [s, w, n, e] = map.bounds;
    setOrigin((s + n) / 2, (w + e) / 2);
    const blds = map.buildings.map(b => {
      const g = PL(decode(b.g));
      if (g.reduce((a, p, i) => { const q = g[(i + 1) % g.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) < 0) g.reverse();   // cùng chiều để tô gộp không bị thủng
      let cx = 0, cy = 0;
      g.forEach(p => { cx += p[0]; cy += p[1]; });
      return {id: b.id, g, c: [cx / g.length, cy / g.length]};
    });
    const lines = f => pathOf(map.roads.filter(f).map(r => PL(decode(r.g))));
    BASE = {
      bounds: [P(s, w), P(n, e)],
      boundary: pathOf([PL(decode(map.boundary))], true),
      walk: lines(r => r.c === 'w'), minor: lines(r => r.c !== 'w' && !r.k), major: lines(r => r.c !== 'w' && r.k),
      blocks: pathOf(blds.map(b => b.g), true),
      labels: blds.filter(b => b.id).map(b => ({id: b.id, c: b.c})),
    };
    return BASE;
  }
  // Gộp nhiều đường gấp khúc (mét) thành một Path2D
  function pathOf(lines, close) {
    const p = new Path2D();
    for (const g of lines) {
      for (let i = 0; i < g.length; i++) i ? p.lineTo(g[i][0], g[i][1]) : p.moveTo(g[i][0], g[i][1]);
      if (close) p.closePath();
    }
    return p;
  }
  const FONT = '"Be Vietnam Pro",system-ui,-apple-system,sans-serif';

  function css() {
    const st = getComputedStyle(document.documentElement), v = n => st.getPropertyValue(n).trim();
    return {
      bg: v('--map-bg'), road: v('--map-road'), edge: v('--map-road-edge'), major: v('--map-major'), walk: v('--map-walk'),
      bld: v('--map-bld'), bldEdge: v('--map-bld-edge'), lbl: v('--map-lbl'), bnd: v('--map-bnd'),
      route: v('--route'), done: v('--route-done'), depot: v('--depot'), card: v('--card'), fg: v('--fg'),
      pinText: v('--acc-fg'), gps: v('--gps'), mut: v('--mut'),
    };
  }

  class VgpMap {
    constructor(el, opts = {}) {
      this.el = el;
      this.interactive = opts.interactive !== false;   // bản đồ thu nhỏ: chỉ chạm để mở toàn màn hình
      this.onTap = opts.onTap || null;
      this.onUserMove = opts.onUserMove || null;   // người dùng tự kéo/chụm bản đồ
      this.cv = document.createElement('canvas');
      el.prepend(this.cv);
      this.ctx = this.cv.getContext('2d');
      this.cx = 0; this.cy = 0; this.s = 0.3;   // tâm (m) và tỉ lệ (px/m)
      this.route = null; this.gps = null; this.gpsStale = false; this.pointers = new Map(); this.lastTap = 0;
      this.camAnim = null; this.gpsAnim = null; this.fling = null;
      this.follow = false; this.paused = false;
      this.colors = css();
      if (document.fonts && document.fonts.load) document.fonts.load('600 12px "Be Vietnam Pro"').then(() => this.draw(), () => {});
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(el);
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { this.colors = css(); this.draw(); });
      if (this.interactive) this.bindGestures();
      else this.cv.addEventListener('click', () => this.onTap && this.onTap());
      this.resize();
      this.fitBase();
    }

    resize() {
      const r = this.el.getBoundingClientRect(), dpr = Math.min(3, window.devicePixelRatio || 1);
      this.shown = !!(r.width && r.height);   // đang ẩn (tab khác) thì khỏi vẽ
      if (!this.shown) return;
      const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
      this.w = r.width; this.h = r.height; this.dpr = dpr;
      if (!this.fitted) { this.fitted = true; this.fitTo(this.pendingFit || BASE.bounds); }
      if (this.cv.width === W && this.cv.height === H) return this.draw();
      this.cv.width = W; this.cv.height = H;   // đổi cỡ là canvas bị xoá trắng: vẽ lại ngay để không nháy
      if (!this.paused) this.render();
    }
    /** Tạm ngừng vẽ (bản đồ đang bị che); bật lại thì vẽ luôn trạng thái mới nhất. */
    pause(on) {
      this.paused = on;
      if (!on) this.resize();
      else if (this.buf) { this.buf.cv.width = this.buf.cv.height = 0; this.buf = null; }   // trả bộ nhớ ảnh nền
    }

    toScreen(p) { return [this.w / 2 + (p[0] - this.cx) * this.s, this.h / 2 - (p[1] - this.cy) * this.s]; }
    toWorld(x, y) { return [this.cx + (x - this.w / 2) / this.s, this.cy - (y - this.h / 2) / this.s]; }

    /** Đưa camera tới (cx, cy, s); animate = trượt mượt thay vì nhảy. */
    camTo(cx, cy, s, animate) {
      this.fling = null;
      if (!animate || !this.w) { this.camAnim = null; this.cx = cx; this.cy = cy; this.s = s; this.draw(); return; }
      this.camAnim = {cx0: this.cx, cy0: this.cy, s0: this.s, cx1: cx, cy1: cy, s1: s, t0: performance.now(), dur: 550};
      this.draw();
    }
    fitTo(b, pad = 36, animate = false) {
      if (!this.w) { this.pendingFit = b; return; }
      const [[x0, y0], [x1, y1]] = b;
      const s = Math.min((this.w - pad * 2) / Math.max(x1 - x0, 40), (this.h - pad * 2) / Math.max(y1 - y0, 40));
      this.camTo((x0 + x1) / 2, (y0 + y1) / 2, Math.max(0.05, Math.min(s, 4)), animate);
    }
    fitBase() { this.fitTo(BASE.bounds, 10); }
    /** Vừa khung với cả lộ trình; nếu lộ trình có `focus` (chặng đang đi) thì chỉ vừa chặng đó và vị trí của mình. */
    fitRoute(animate = false) {
      if (!this.route) return this.fitBase();
      const R = this.route;
      const pts = R.focus ? R.focus.concat(this.gps ? [this.gps.target] : []) : R.legs.flatMap(l => l.g).concat(R.stops.map(s => s.p));
      if (!pts.length) return this.fitBase();
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      pts.forEach(([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
      this.fitTo([[x0, y0], [x1, y1]], 40, animate);
    }
    /** Chấm GPS ra gần mép khung thì vừa lại khung (dùng cho bản đồ nhỏ không tự bám theo). */
    keepGpsInView() {
      if (!this.gps || !this.w) return;
      const [x, y] = this.toScreen(this.gps.target);
      if (x < 30 || y < 30 || x > this.w - 30 || y > this.h - 30) this.fitRoute(true);
    }
    /** Đặt một điểm vào giữa bản đồ (giữ mức phóng hiện tại, tối thiểu minScale). */
    centerOn(lat, lon, minScale, animate = false) {
      const [x, y] = P(lat, lon);
      this.camTo(x, y, minScale ? Math.max(this.s, minScale) : this.s, animate);
    }
    /** Camera đi liền theo chấm GPS. Lúc mới bật thì trượt tới chấm rồi mới bám. */
    setFollow(on, minScale, animate = true) {
      this.follow = on;
      if (on && this.gps) this.camTo(this.gps.p[0], this.gps.p[1], Math.max(this.s, minScale || 0), animate);
    }

    /** route = {legs:[[[lat,lon],...]...], legState:['done'|'next'|'todo'], stops:[{lat,lon,label,kind}], focus?:[[lat,lon],...]} */
    setRoute(r) {
      this.route = r ? {
        legs: r.legs.map(l => { const g = PL(l); return {g, path: pathOf([g])}; }), legState: r.legState || [],
        stops: r.stops.map(s => Object.assign({}, s, {p: P(s.lat, s.lon)})),
        focus: r.focus && r.focus.length ? PL(r.focus) : null,
      } : null;
      this.draw();
    }
    /** g = {lat, lon, acc, heading?} hoặc null. Chấm trượt mượt từ chỗ cũ sang chỗ mới. */
    setGps(g) {
      if (!g) { this.gps = null; this.gpsAnim = null; this.draw(); return; }
      const now = performance.now(), to = P(g.lat, g.lon), first = !this.gps, from = first ? to : this.gps.p;
      // trượt đều trong đúng khoảng thời gian giữa hai lần định vị, để chấm chạy liền mạch thay vì giật từng nhịp
      const gap = first ? 0 : now - this.gpsAt; this.gpsAt = now;
      const jump = Math.hypot(to[0] - from[0], to[1] - from[1]) > 60;
      this.gps = Object.assign({}, g, {p: from, target: to});
      this.gpsStale = false;
      this.gpsAnim = {from, to, t0: now, dur: jump ? 400 : Math.max(300, Math.min(1500, gap * 1.05))};
      if (first && this.follow) this.setFollow(true, 1.2);
      this.draw();
    }
    setGpsStale(on) { if (this.gpsStale !== on) { this.gpsStale = on; this.draw(); } }

    /** Tiến các hiệu ứng trượt (camera, chấm GPS); còn chạy thì xin vẽ tiếp. */
    step(now) {
      const ease = t => 1 - Math.pow(1 - t, 3);
      let more = false, slow = true;   // slow: chỉ có chấm GPS đang nhích, vẽ 30 khung/giây là đủ mượt và đỡ tốn pin
      const g = this.gpsAnim;
      if (g && this.gps) {
        const t = Math.min(1, (now - g.t0) / g.dur);
        this.gps.p = [g.from[0] + (g.to[0] - g.from[0]) * t, g.from[1] + (g.to[1] - g.from[1]) * t];
        if (t >= 1) this.gpsAnim = null; else more = true;
      }
      const a = this.camAnim;
      if (a) {
        const t = Math.min(1, (now - a.t0) / a.dur), e = ease(t);
        this.s = a.s0 * Math.pow(a.s1 / a.s0, e);
        if (a.at) this.anchor(a.at);   // phóng quanh một điểm trên màn hình
        else {
          const [x1, y1] = this.follow && this.gps ? this.gps.p : [a.cx1, a.cy1];
          this.cx = a.cx0 + (x1 - a.cx0) * e; this.cy = a.cy0 + (y1 - a.cy0) * e;
        }
        if (t >= 1) this.camAnim = null; else more = true;
        slow = false;
      } else if (this.follow && this.gps) [this.cx, this.cy] = this.gps.p;
      const f = this.fling;
      if (f) {   // trôi tiếp theo đà sau khi thả tay
        const dt = Math.min(40, now - f.t); f.t = now;
        this.cx -= f.vx * dt / this.s; this.cy += f.vy * dt / this.s;
        const k = Math.exp(-dt / 280); f.vx *= k; f.vy *= k;
        if (Math.hypot(f.vx, f.vy) < .02) this.fling = null; else more = true;
        slow = false;
      }
      this.clamp();
      this.slow = more && slow && !this.pointers.size;
      return more;
    }
    /** Không cho kéo bản đồ ra hẳn ngoài khu đô thị. */
    clamp() {
      const [[x0, y0], [x1, y1]] = BASE.bounds;
      this.cx = Math.max(x0, Math.min(x1, this.cx)); this.cy = Math.max(y0, Math.min(y1, this.cy));
    }

    draw() {
      if (this.raf || !this.w || this.paused || this.shown === false) return;
      const tick = now => {
        if (this.slow && this.lastDraw && now - this.lastDraw < 30) { this.raf = requestAnimationFrame(tick); return; }
        this.raf = 0; this.lastDraw = now;
        const more = this.step(now); this.render(); if (more) this.draw();
      };
      this.raf = requestAnimationFrame(tick);
    }

    // Bút vẽ theo mét: độ rộng nét và nét đứt tính bằng điểm ảnh ở mức phóng s
    pen(c, s) {
      c.lineJoin = 'round'; c.lineCap = 'round';
      return (p, color, px, dash) => { c.strokeStyle = color; c.lineWidth = px / s; c.setLineDash(dash ? dash.map(v => v / s) : []); c.stroke(p); };
    }
    /** Vẽ lớp nền ra ảnh đệm, rộng hơn màn hình 25% mỗi phía, quanh vị trí camera hiện tại. */
    renderBase() {
      const C = this.colors, s = this.s, d = this.dpr, k = d * s, W = Math.round(this.w * 1.5 * d), H = Math.round(this.h * 1.5 * d);
      const cv = this.buf ? this.buf.cv : document.createElement('canvas');
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      const c = cv.getContext('2d', {alpha: false}), line = this.pen(c, s);
      this.buf = {cv, C, s, d, cx: this.cx, cy: this.cy};
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.fillStyle = C.bg; c.fillRect(0, 0, W, H);
      c.setTransform(k, 0, 0, -k, W / 2 - this.cx * k, H / 2 + this.cy * k);   // mét → điểm ảnh
      line(BASE.boundary, C.bnd, 2, [8, 6]);
      c.fillStyle = C.bld; c.fill(BASE.blocks);
      if (s > 0.5) line(BASE.blocks, C.bldEdge, 1);
      // đường: viền rồi lòng đường
      const wMinor = Math.max(1.5, 8 * s), wMajor = Math.max(2.5, 14 * s);
      line(BASE.minor, C.edge, wMinor + 2); line(BASE.major, C.edge, wMajor + 2);
      line(BASE.walk, C.walk, Math.max(1, 2 * s), [4, 4]);
      line(BASE.minor, C.road, wMinor); line(BASE.major, C.major, wMajor);
    }
    /** Đưa ảnh nền lên màn hình. Đang chụm/phóng thì tạm co giãn ảnh cũ, dừng tay mới vẽ lại cho nét. */
    blitBase() {
      const c = this.ctx, s = this.s, d = this.dpr, B0 = this.buf;
      let r = B0 ? s / B0.s : 0;
      const covers = B0 && Math.abs(this.cx - B0.cx) + this.w / 2 / s <= B0.cv.width / 2 / (d * B0.s) + .01 && Math.abs(this.cy - B0.cy) + this.h / 2 / s <= B0.cv.height / 2 / (d * B0.s) + .01;
      const same = Math.abs(r - 1) < 1e-3, scaling = this.pinch || this.camAnim;
      if (!covers || B0.C !== this.colors || B0.d !== d || !(same || scaling && r > .5 && r < 2)) { this.renderBase(); r = 1; }
      this.blurry = Math.abs(r - 1) >= 1e-3;
      const B = this.buf, w = B.cv.width * r, h = B.cv.height * r;
      const x = d * (this.w / 2 + (B.cx - this.cx) * s) - w / 2, y = d * (this.h / 2 - (B.cy - this.cy) * s) - h / 2;
      c.setTransform(1, 0, 0, 1, 0, 0);
      if (this.blurry) c.drawImage(B.cv, x, y, w, h); else c.drawImage(B.cv, Math.round(x), Math.round(y));
    }

    render() {
      const c = this.ctx, C = this.colors, s = this.s, d = this.dpr, k = d * s;
      this.blitBase();
      if (this.route) {
        c.setTransform(k, 0, 0, -k, d * (this.w / 2 - this.cx * s), d * (this.h / 2 + this.cy * s));
        this.renderLegs(this.pen(c, s));
      }
      c.setLineDash([]);
      c.setTransform(d, 0, 0, d, 0, 0);
      if (this.route) this.renderArrows();
      // nhãn mã tòa
      if (s > 0.45) {
        c.font = `600 ${s > 1.2 ? 13 : 11}px ${FONT}`;
        c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = C.lbl;
        // tòa đã có ghim trên tuyến thì không in nhãn nền nữa (tránh trùng chữ)
        const pinned = new Set(this.route ? this.route.stops.map(st => st.id).filter(Boolean) : []);
        for (const b of BASE.labels) {
          if (pinned.has(b.id)) continue;
          const [x, y] = this.toScreen(b.c);
          if (x > -40 && y > -20 && x < this.w + 40 && y < this.h + 20) c.fillText(b.id, x, y);
        }
      }
      if (this.route) this.renderPins();
      if (this.gps) this.renderGps();
    }

    renderGps() {
      const c = this.ctx, C = this.colors, g = this.gps, col = this.gpsStale ? C.mut : C.gps;
      const [x, y] = this.toScreen(g.p), r = Math.max(10, (g.acc || 0) * this.s);
      c.globalAlpha = .14; c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); c.globalAlpha = 1;   // vòng sai số
      if (g.heading != null && !this.gpsStale) {                                                                           // hình quạt chỉ hướng
        const a = (g.heading - 90) * Math.PI / 180, R = 38, grad = c.createRadialGradient(x, y, 6, x, y, R);
        grad.addColorStop(0, col); grad.addColorStop(1, 'transparent');
        c.globalAlpha = .55; c.fillStyle = grad;
        c.beginPath(); c.moveTo(x, y); c.arc(x, y, R, a - Math.PI / 6, a + Math.PI / 6); c.closePath(); c.fill(); c.globalAlpha = 1;
      }
      c.beginPath(); c.arc(x, y, 9, 0, Math.PI * 2); c.fillStyle = C.card; c.fill();                                      // viền trắng/be
      c.beginPath(); c.arc(x, y, 6.5, 0, Math.PI * 2); c.fillStyle = col; c.fill();
    }

    // Duyệt các chặng theo thứ tự vẽ: còn lại (nhạt) → đã đi (xám) → chặng kế tiếp (đậm)
    eachLeg(fn) {
      const R = this.route;
      for (const st of ['todo', 'done', 'next']) R.legs.forEach((leg, i) => { if ((R.legState[i] || 'todo') === st && leg.g.length > 1) fn(leg, st); });
    }
    renderLegs(line) {
      const c = this.ctx, C = this.colors, R = this.route;
      this.eachLeg((leg, st) => {
        c.globalAlpha = .9; line(leg.path, C.card, st === 'next' ? 10 : 8);
        c.globalAlpha = st === 'todo' && R.legState.length ? .55 : 1;
        line(leg.path, st === 'done' ? C.done : C.route, st === 'next' ? 7 : 5);
        c.globalAlpha = 1;
      });
    }
    renderArrows() { this.eachLeg((leg, st) => { if (st !== 'done') this.arrows(leg.g, st === 'next' ? 70 : 110); }); }

    renderPins() {
      const c = this.ctx, C = this.colors, R = this.route;
      c.textAlign = 'center'; c.textBaseline = 'middle';
      const stops = R.stops.slice().sort((a, b) => (a.kind === 'next') - (b.kind === 'next'));
      for (const st of stops) {
        const [x, y] = this.toScreen(st.p);
        if (st.kind === 'depot') {
          // điểm xuất phát: tròn đậm có hình ngôi nhà
          c.fillStyle = C.depot; c.strokeStyle = C.card; c.lineWidth = 3;
          c.beginPath(); c.arc(x, y, 15, 0, Math.PI * 2); c.fill(); c.stroke();
          c.fillStyle = C.card; c.beginPath();
          c.moveTo(x, y - 7); c.lineTo(x + 7, y - 1); c.lineTo(x + 5, y - 1); c.lineTo(x + 5, y + 6);
          c.lineTo(x - 5, y + 6); c.lineTo(x - 5, y - 1); c.lineTo(x - 7, y - 1); c.closePath(); c.fill();
          continue;
        }
        const big = st.kind === 'next', r = big ? 17 : 13;
        if (big) { c.beginPath(); c.arc(x, y, r + 8, 0, Math.PI * 2); c.globalAlpha = .25; c.fillStyle = C.route; c.fill(); c.globalAlpha = 1; }
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2);
        c.fillStyle = st.kind === 'done' ? C.done : C.route; c.fill();
        c.lineWidth = 3; c.strokeStyle = C.card; c.stroke();
        c.fillStyle = C.pinText; c.font = `700 ${big ? 15 : 12}px ${FONT}`;
        c.fillText(st.label, x, y + .5);
        if (this.s > 0.35 && st.id) {
          c.font = `700 12px ${FONT}`; c.lineWidth = 4; c.strokeStyle = C.card;
          c.strokeText(st.id, x, y - r - 9); c.fillStyle = C.fg; c.fillText(st.id, x, y - r - 9);
        }
      }
    }

    arrows(leg, every) {
      const c = this.ctx, pts = leg.map(p => this.toScreen(p));
      // đếm từ cuối chặng, để mũi tên đứng yên trên đường khi phần đã đi bị cắt dần ở đầu chặng
      let L = 0;
      for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      let acc = (L + every / 2) % every;
      c.fillStyle = this.colors.card;
      c.beginPath();
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], d = Math.hypot(x1 - x0, y1 - y0);
        let t = acc;
        while (t < d) {
          const ux = (x1 - x0) / d, uy = (y1 - y0) / d, x = x0 + ux * t, y = y0 + uy * t;
          t += every;
          if (x < -8 || y < -8 || x > this.w + 8 || y > this.h + 8) continue;
          const at = (a, b) => [x + ux * a - uy * b, y + uy * a + ux * b];
          c.moveTo(...at(4, 0)); c.lineTo(...at(-3, -3.5)); c.lineTo(...at(-1.5, 0)); c.lineTo(...at(-3, 3.5)); c.closePath();
        }
        acc = t - d;
      }
      c.fill();
    }

    /** Dời camera sao cho điểm thế giới (wx, wy) nằm đúng chỗ (x, y) trên màn hình. */
    anchor({x, y, wx, wy}) { this.cx = wx - (x - this.w / 2) / this.s; this.cy = wy + (y - this.h / 2) / this.s; }
    /** Phóng quanh điểm (x, y) trên màn hình; đang bám theo vị trí thì phóng quanh tâm để vẫn bám. */
    zoomAt(x, y, f, animate = false) {
      if (this.follow && this.gps) { x = this.w / 2; y = this.h / 2; }
      const [wx, wy] = this.toWorld(x, y), at = {x, y, wx, wy}, s = Math.max(0.05, Math.min(this.s * f, 8));
      this.fling = null;
      if (animate) this.camAnim = {s0: this.s, s1: s, at: this.follow && this.gps ? null : at, cx0: this.cx, cy0: this.cy, cx1: this.cx, cy1: this.cy, t0: performance.now(), dur: 260};
      else { this.camAnim = null; this.s = s; this.anchor(at); }
      this.draw();
    }

    bindGestures() {
      const el = this.cv;
      const pos = e => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      el.addEventListener('pointerdown', e => {
        this.camAnim = null; this.fling = null; this.slow = false;
        el.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, pos(e));
        if (this.pointers.size === 1) { this.moved = false; this.down = pos(e); this.trail = []; }
        if (this.pointers.size === 2) { const [a, b] = [...this.pointers.values()]; this.pinch = {d: Math.hypot(a[0] - b[0], a[1] - b[1])}; }
      });
      el.addEventListener('pointermove', e => {
        if (!this.pointers.has(e.pointerId)) return;
        const prev = this.pointers.get(e.pointerId), cur = pos(e);
        this.pointers.set(e.pointerId, cur);
        if (this.pointers.size === 1) {
          if (!this.moved) {   // ngón tay rung vài điểm ảnh lúc chạm thì chưa tính là kéo
            if (Math.hypot(cur[0] - this.down[0], cur[1] - this.down[1]) < 6) { this.pointers.set(e.pointerId, prev); return; }
            this.moved = true; this.onUserMove && this.onUserMove(); return;   // bắt đầu kéo từ đây, không nhảy cóc
          }
          this.trail.push([e.timeStamp, cur[0], cur[1]]); if (this.trail.length > 6) this.trail.shift();
          this.cx -= (cur[0] - prev[0]) / this.s; this.cy += (cur[1] - prev[1]) / this.s; this.clamp(); this.draw();
        } else if (this.pointers.size === 2 && this.pinch) {
          this.moved = true; this.trail = [];
          const [a, b] = [...this.pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
          const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
          // dịch theo trung điểm rồi phóng
          const pm = this.pinch.m;
          if (pm) { this.cx -= (mx - pm[0]) / this.s; this.cy += (my - pm[1]) / this.s; }
          this.zoomAt(mx, my, d / this.pinch.d);
          this.pinch = {d, m: [mx, my]};
        }
      });
      const up = e => {
        this.pointers.delete(e.pointerId);
        if (this.pointers.size < 2) { this.pinch = null; if (this.blurry) this.draw(); }
        const T = this.trail || [], a = T[0], z = T[T.length - 1];
        if (this.moved && !this.pointers.size && T.length > 2 && e.type === 'pointerup' && e.timeStamp - z[0] < 60) {
          const dt = Math.max(1, z[0] - a[0]), vx = (z[1] - a[1]) / dt, vy = (z[2] - a[2]) / dt;
          if (Math.hypot(vx, vy) > .15) { this.fling = {vx, vy, t: performance.now()}; this.draw(); }
        }
        if (!this.moved && e.type === 'pointerup') {
          const now = Date.now(), p = pos(e);
          if (now - this.lastTap < 320) { this.zoomAt(p[0], p[1], 2, true); this.lastTap = 0; }
          else this.lastTap = now;
        }
      };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('wheel', e => { e.preventDefault(); const p = pos(e); this.zoomAt(p[0], p[1], Math.exp(-e.deltaY / 300)); }, {passive: false});
    }
  }

  window.VgpMapLib = {VgpMap, prepareBase, decode};
})();
