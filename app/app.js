/* Giao VGP – giao diện. Dữ liệu: data/data.json (sinh bởi pipeline/04_build_matrix.py) */
(function () {
  'use strict';
  const APP_VERSION = '1.7.0';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd')
    .toUpperCase().replace(/[^A-Z0-9]/g, '');
  const {VgpMap, prepareBase, decode} = window.VgpMapLib;
  const HOME_ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3 2 12h3v8h5v-5h4v5h5v-8h3z"/></svg>';

  // ---------- Lưu trên máy ----------
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('vgp.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('vgp.' + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem('vgp.' + k); } catch (e) {} },
  };

  let D = null, IDX = {};
  // Cổng ra vào hầm xe (dùng chung giữa các tòa). Tắt "tự chọn" thì chỉ dùng điểm xuất phát mặc định.
  // Đi xe máy: miệng dốc hầm ("Hầm S3.03"); đi bộ: sảnh ("S3.03").
  const gatesOf = mode => !D.gates ? [D.depot] : Array.isArray(D.gates) ? D.gates : D.gates[mode];
  const gateList = mode => S.settings.autoGate ? gatesOf(mode) : gatesOf(mode).slice(0, 1);
  const gateName = id => id.replace(/^Hầm /, '');
  const gateText = (a, b) => (a = gateName(a), b = gateName(b), a === b ? `Ra và về ${a}` : `Ra ${a} · về ${b}`);
  const isTower = b => b.type !== 'ham' && b.id !== D.depot;   // tòa chọn được để giao
  const S = {
    mode: LS.get('mode', 'moto'),
    sel: new Set(LS.get('sel', [])),
    presets: LS.get('presets', []),
    settings: LS.get('settings', null),
    route: LS.get('route', null),   // {mode, sel, order, cost, exact, ms}
    trip: LS.get('trip', null),     // {mode, order, done, started, plan}
    history: LS.get('history', []),
    pins: LS.get('pins', {}),       // sảnh tự ghim: {id: {la, lo, a, t}}
    stops: LS.get('stops', {}),     // vị trí lúc bấm "Đã giao xong": {id: [{la, lo, a, t, trip}]}
    open: new Set(),
  };

  // ---------- Định dạng ----------
  const fmtDist = m => m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`;
  function fmtMin(min) {
    min = Math.max(1, Math.round(min));
    if (min < 60) return `${min} phút`;
    const m = min % 60;
    return `${Math.floor(min / 60)} giờ${m ? ' ' + m + ' phút' : ''}`;
  }
  // quãng đường đang chạy: làm tròn 10 m để số không nhảy liên tục
  const fmtLive = m => fmtDist(m > 100 ? Math.round(m / 10) * 10 : m);
  const travelMin = (m, mode) => m / 1000 / S.settings.speed[mode] * 60;
  const B = id => D.buildings[IDX[id]];
  const dist = (mode, a, b) => D.modes[mode].dist[IDX[a]][IDX[b]];

  function toast(msg, ms = 2400, act) {   // act = {label, fn}: nút bấm ngay trong thông báo, vd. Hoàn tác
    const t = $('toast'); t.textContent = msg; t.classList.toggle('act', !!act); t.classList.add('on');
    if (act) {
      const b = document.createElement('button'); b.textContent = act.label;
      b.onclick = () => { t.classList.remove('on'); act.fn(); };
      t.appendChild(b);
    }
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms);
  }
  function sheet(html, mount) { $('toast').classList.remove('on'); $('sheet').innerHTML = html; $('modal').classList.add('on'); if (mount) mount($('sheet')); }
  const closeSheet = () => $('modal').classList.remove('on');
  $('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeSheet(); });
  function ask(title, msg, okText, onOk) {
    sheet(`<h3>${esc(title)}</h3><p class="mut">${esc(msg)}</p>
      <button class="btn" id="mOk">${esc(okText)}</button><button class="btn ghost" id="mNo">Thôi</button>`, el => {
      el.querySelector('#mNo').onclick = closeSheet;
      el.querySelector('#mOk').onclick = () => { closeSheet(); onOk(); };
    });
  }

  // ---------- Bộ giải trong Web Worker ----------
  let worker = null, reqId = 0;
  const pending = new Map();
  try {
    worker = new Worker('solver.worker.js');
    worker.onmessage = e => {
      const p = pending.get(e.data.id); if (!p) return;
      pending.delete(e.data.id);
      e.data.ok ? p.res(Object.assign(e.data.result, {ms: e.data.ms})) : p.rej(new Error(e.data.error));
    };
    worker.onerror = () => { worker = null; };
  } catch (e) { worker = null; }
  function runSolver(op, a) {
    if (!worker) {
      const t0 = Date.now(), S = window.VGPSolver;
      const r = op === 'gates' ? S.solveGates(a.dist, a.gates, a.stops) : S.solveRoute(a.dist, a.start, a.end, a.stops);
      return Promise.resolve(Object.assign(r, {ms: Date.now() - t0}));
    }
    return new Promise((res, rej) => {
      const id = ++reqId;
      pending.set(id, {res, rej});
      worker.postMessage(Object.assign({id, op}, a));
    });
  }
  const ixs = ids => ids.map(i => IDX[i]), idOf = i => D.buildings[i].id;
  // Một cặp cổng cố định. Điểm giao trùng cổng vẫn nằm trong thứ tự (giao ngay tại cổng).
  async function solve(mode, start, end, stops) {
    const r = await runSolver('route', {dist: D.modes[mode].dist, start: IDX[start], end: IDX[end], stops: ixs(stops)});
    return {order: r.order.map(idOf), cost: r.cost, exact: r.exact, ms: r.ms};
  }
  // Các tòa dùng chung hầm: thử mọi cặp (cổng đi, cổng về), chọn cặp tiện nhất.
  async function solveGates(mode, stops) {
    const r = await runSolver('gates', {dist: D.modes[mode].dist, gates: ixs(gateList(mode)), stops: ixs(stops)});
    const out = a => ({start: idOf(a.start), end: idOf(a.end), cost: a.cost, exact: a.exact, order: a.order.map(idOf)});
    return {alts: r.alts.map(out), pick: out(r.pick), ms: r.ms};
  }

  // ---------- Vị trí sảnh thật ----------
  // Dữ liệu gốc chỉ ước lượng vị trí sảnh. App sửa dần bằng GPS: tự ghim tại chỗ, hoặc học từ các lần bấm "Đã giao xong"
  // (từ 4 lần, và chỉ khi lệch hẳn khỏi vị trí theo bản vẽ). Chỉ lưu trên máy; ma trận khoảng cách được tính lại ngay trên máy.
  const routers = {};
  const router = mode => routers[mode] || (D.modes[mode].graph ? (routers[mode] = new VgpRouter.Router(D.modes[mode].graph, D.map.buildings.map(b => decode(b.g)))) : null);
  const truePos = id => S.pins[id] ? [S.pins[id].la, S.pins[id].lo] : VgpRouter.learnedPos(S.stops[id], B(id).orig || [B(id).lat, B(id).lon]);
  function applyPos(ids) {
    const moved = [];
    ids.forEach(id => {
      const p = id in IDX && truePos(id); if (!p) return;
      const b = B(id);
      if (!b.orig) b.orig = [b.lat, b.lon];
      if (VgpTrack.distance([b.lat, b.lon], p) < 3) return;
      [b.lat, b.lon] = p; moved.push(IDX[id]);
    });
    if (!moved.length) return;
    const pts = D.buildings.map(b => [b.lat, b.lon]);
    for (const m of Object.keys(D.modes)) if (router(m)) VgpRouter.moveStops(router(m), D.modes[m], pts, moved);
  }
  function recordStop(id) {
    const g = VgpTrack.steady(fixes, Date.now());
    if (!g || g.acc > 30) return;
    if (VgpTrack.distance([g.lat, g.lon], B(id).orig || [B(id).lat, B(id).lon]) > 150) return;   // bấm muộn khi đã đi xa
    const a = S.stops[id] || (S.stops[id] = []);
    a.push({la: +g.lat.toFixed(6), lo: +g.lon.toFixed(6), a: Math.round(g.acc), t: Date.now(), trip: S.trip.started});
    S.stops[id] = a.slice(-12); LS.set('stops', S.stops);
  }
  function unrecordStop(id) {
    const a = S.stops[id];
    if (a && a.length && a[a.length - 1].trip === S.trip.started) { a.pop(); LS.set('stops', S.stops); }
  }

  // ---------- Điều hướng ----------
  // Mỗi tab nhớ chỗ đang cuộn; chạm lại tab đang mở thì cuộn lên đầu.
  const scroller = document.querySelector('main'), scrolls = {};
  let tab = 's-pick';
  function show(sid, top) {
    if (sid !== tab) scrolls[tab] = scroller.scrollTop;
    const same = sid === tab; tab = sid;
    document.body.classList.toggle('pick', sid === 's-pick');
    document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === sid));
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.s === sid));
    if (sid === 's-go') renderGo();
    if (sid === 's-set') renderSettings();
    if (top || !same) scroller.scrollTop = top ? 0 : scrolls[sid] || 0;
  }
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
    if (b.dataset.s === tab) scroller.scrollTo({top: 0, behavior: 'smooth'}); else show(b.dataset.s);
  });

  // ---------- Bản đồ ----------
  const mini = {};
  let full = null, fullData = null;

  // ---------- Vị trí trực tiếp (GPS) ----------
  // GPS chỉ chạy khi đang giao hoặc khi bản đồ toàn màn hình đang bám theo; hết cần thì tắt ngay để đỡ tốn pin.
  // Chấm xanh hiện trên mọi bản đồ: có hướng khi đang di chuyển, xám khi mất tín hiệu.
  // Bản đồ toàn màn hình tự bám theo khi đang giao; kéo hoặc chụm bản đồ bằng tay thì thoát chế độ bám theo.
  // Khi đang giao: khoảng cách còn lại tính theo đường đi thật, phần đã đi của chặng tô xám,
  // lệch tuyến thì gợi ý tính lại, tới gần sảnh thì nút "Đã giao xong" sáng lên.
  const OFF_ROUTE_M = 40, NEAR_M = 25, STALE_MS = 15000;
  let gpsWatch = null, gpsPos = null, gpsShown = null, fixes = [], gpsAnchor = null, follow = false, staleTimer = null, wakeLock = null;
  let tripRd = null, live = null, nearKey = null;   // dữ liệu tuyến chuyến đang giao; tình trạng so với tuyến
  const offWatch = new VgpTrack.OffRoute(OFF_ROUTE_M, 10000);
  const allMaps = () => Object.values(mini).concat(full ? [full] : []);
  const fullOpen = () => $('full').classList.contains('on');
  const needGps = () => !!S.trip || (follow && fullOpen());
  const syncGps = () => needGps() ? startGps() : stopGps();

  function startGps() {
    if (gpsWatch !== null || !('geolocation' in navigator)) return;
    watchGps();
    staleTimer = setInterval(() => {
      if (gpsPos) allMaps().forEach(m => m.setGpsStale(Date.now() - gpsPos.t > STALE_MS));
      gpsFlag();
    }, 3000);
  }
  function watchGps() {
    if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
    gpsWatch = navigator.geolocation.watchPosition(onFix, err => {
      // Mất tín hiệu tạm thời (giữa các tòa cao, trong hầm) thì cứ chờ, máy sẽ tự cập nhật lại.
      if (err.code !== 1) return;
      stopGps();
      toast('Chưa cho phép định vị. Vào Cài đặt của máy → trình duyệt → Vị trí để bật.', 4000);
    }, {enableHighAccuracy: true, maximumAge: 1000});
  }
  // Nhãn nhỏ trên bản đồ, chỉ hiện khi vị trí không đáng tin
  function gpsFlag() {
    const old = gpsPos && Date.now() - gpsPos.t > STALE_MS;
    const txt = !S.trip || gpsWatch === null || !gpsPos ? '' : old ? 'Mất tín hiệu GPS' : gpsPos.acc > 35 ? `GPS yếu · sai số ${Math.round(gpsPos.acc)} m` : '';
    document.querySelectorAll('.gps').forEach(e => { e.classList.toggle('on', !!txt); if (txt && e.textContent !== txt) e.textContent = txt; });
  }
  function stopGps() {
    if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
    clearInterval(staleTimer);
    gpsWatch = staleTimer = null; gpsPos = gpsShown = gpsAnchor = null; fixes = []; follow = false; if (full) full.setFollow(false); gpsFlag(); live = null; offWatch.reset();
    $('fullLocate').classList.remove('follow');
    allMaps().forEach(m => m.setGps(null));
    refreshTripUi();
  }
  function onFix(p) {
    const c = p.coords, now = Date.now(), here = [c.latitude, c.longitude];
    // Bỏ qua lần định vị kém hẳn ngay sau một lần tốt hơn (GPS thỉnh thoảng nhảy khi ở giữa các tòa cao)
    if (gpsPos && c.accuracy > 60 && c.accuracy > gpsPos.acc && now - gpsPos.t < 10000) return;
    // Hướng: lấy của máy khi đang chạy; không có thì suy ra từ quãng đã đi; đứng yên quá 8 giây thì bỏ hướng
    let heading = gpsPos ? gpsPos.heading : null, moved = gpsPos ? gpsPos.moved : now;
    if (c.heading != null && !isNaN(c.heading) && c.speed != null && c.speed > 0.8) { heading = c.heading; moved = now; gpsAnchor = here; }
    else if (!gpsAnchor) gpsAnchor = here;
    else if (VgpTrack.distance(gpsAnchor, here) >= Math.max(6, Math.min(20, c.accuracy * .8))) { heading = VgpTrack.bearing(gpsAnchor, here); moved = now; gpsAnchor = here; }
    else if (now - moved > 8000) heading = null;
    const first = !gpsPos;
    gpsPos = {lat: c.latitude, lon: c.longitude, acc: c.accuracy, heading, moved, t: now};
    fixes = fixes.filter(f => now - f.t < 20000).concat([gpsPos]);
    updateLive(first);
    gpsFlag();
  }
  function setFollow(on) {
    follow = on;
    $('fullLocate').classList.toggle('follow', on);
    if (full) full.setFollow(on, 1.2);
    if (on && !gpsPos) toast('Đang tìm vị trí…');
    syncGps(); updateWake();
  }
  $('fullLocate').onclick = () => setFollow(!follow);

  // Giữ sáng màn hình khi xem bản đồ lúc đang giao (máy không hỗ trợ thì bỏ qua)
  async function updateWake() {
    const want = fullOpen() && !!S.trip;
    try {
      if (want && !wakeLock && 'wakeLock' in navigator) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!want && wakeLock) { const w = wakeLock; wakeLock = null; await w.release(); }
    } catch (e) { wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    updateWake();
    // iPhone hay ngừng định vị khi app chạy nền: mở lại mà vị trí đã cũ thì xin định vị lại từ đầu
    if (gpsWatch !== null && (!gpsPos || Date.now() - gpsPos.t > 6000)) watchGps();
    checkApp();
  });

  // So vị trí với chặng đang đi
  function updateLive(first) {
    live = null; gpsShown = gpsPos;
    if (S.trip && gpsPos && tripRd) {
      const st = tripState(), k = tripRd.legState.indexOf('next'), here = [gpsPos.lat, gpsPos.lon];
      const target = B(st.next || S.trip.end), toTarget = VgpTrack.distance(here, [target.lat, target.lon]);
      // chiếu lên chặng đang đi, nối tiếp từ lần trước (tuyến chạy qua một chỗ hai lần cũng không bị nhảy nhánh)
      const last = tripRd.at, hint = last && last.k === k && gpsPos.t - last.t < 30000 ? {along: last.along, slack: 20 + (gpsPos.t - last.t) / 1000 * 15} : null;
      const pr = k >= 0 && tripRd.legs[k].length > 1 ? VgpTrack.project(tripRd.legs[k], here, hint) : null;
      const onRoute = !!pr && pr.dist <= OFF_ROUTE_M;
      tripRd.at = onRoute ? {k, along: pr.along, t: gpsPos.t} : null;
      if (onRoute) gpsShown = VgpTrack.match(gpsPos, pr, tripRd.legs[k], S.trip.mode === 'moto' ? 30 : 15);
      live = {
        proj: onRoute ? pr : null,
        // trên tuyến: phần còn lại của chặng; ngoài tuyến: tìm đường mới từ chỗ đang đứng (không có mạng đường thì chim bay)
        remain: onRoute ? Math.max(0, pr.total - pr.along) : routedDist(here, [target.lat, target.lon], toTarget),
        toTarget, near: toTarget <= Math.max(NEAR_M, Math.min(gpsPos.acc, 40)),   // GPS kém thì nới vùng "tới nơi"
        off: offWatch.update(pr ? pr.near : 0, gpsPos.t) && toTarget > 60,   // xa tuyến liên tục, và chưa tới nơi
      };
    } else offWatch.reset();
    allMaps().forEach(m => m.setGps(gpsShown));
    refreshTripUi(first);
  }
  function routedDist(a, b, fallback) {
    const rt = router(S.trip.mode), d = rt ? rt.route(a, b, gpsPos.heading).d : -1;
    return d >= 0 ? d : fallback;
  }
  // Phần đã đi của chặng đang đi tô xám
  function progressData() {
    if (!tripRd || !live || !live.proj) return tripRd;
    const k = tripRd.legState.indexOf('next'), sp = VgpTrack.split(tripRd.legs[k], live.proj);
    const legs = tripRd.legs.slice(), state = tripRd.legState.slice();
    legs.splice(k, 1, sp.done, sp.rest); state.splice(k, 1, 'done', 'next');
    return Object.assign({}, tripRd, {legs, legState: state});
  }
  function refreshTripUi(first) {
    if (!S.trip || !tripRd) { renderNextPill(); return; }
    const st = tripState(), pd = progressData();
    if ($('tDist')) $('tDist').textContent = live ? fmtLive(live.remain) : fmtDist(legDist(st));
    $('bOff').style.display = live && live.off ? 'block' : 'none';
    const key = (st.next || 'end') + ':' + S.trip.done.length, near = !!(live && live.near);
    $('bDone').classList.toggle('near', near);
    $('fullDone').textContent = st.next ? `Đã giao ${st.next}` : 'Kết thúc chuyến';
    $('fullDone').classList.toggle('on', near);
    if (near && nearKey !== key) { nearKey = key; if (navigator.vibrate) navigator.vibrate(60); }
    else if (!near && live && live.toTarget > NEAR_M * 2.5) nearKey = null;
    fullData = pd;
    if (mini.trip) { mini.trip.setRoute(pd); if (first) mini.trip.fitRoute(true); else mini.trip.keepGpsInView(); }
    if (full && fullOpen()) full.setRoute(pd);
    renderNextPill();
  }

  // Ô nhỏ "Tiếp theo" ở bản đồ toàn màn hình (chỉ khi đang giao)
  function renderNextPill() {
    const pill = $('fullNext'), id = fullData && fullData.nextId;
    if (!id || !fullOpen()) { pill.classList.remove('on'); return; }
    if (live && live.off) {
      pill.innerHTML = '<span class="lbl">Lệch tuyến</span><b>Tính lại</b>'; pill.dataset.off = '1';
    } else {
      pill.dataset.off = '';
      const d = live ? live.remain : fullData.nextLeg;
      pill.innerHTML = `<span class="lbl">Tiếp theo</span><b>${esc(id)}</b>${d != null ? `<span class="d">${fmtLive(d)}</span>` : ''}`;
    }
    pill.classList.add('on');
  }
  $('fullNext').onclick = () => {
    if ($('fullNext').dataset.off) return replanFromGps();
    const id = fullData && fullData.nextId; if (!id || !full) return;
    setFollow(false); full.centerOn(B(id).lat, B(id).lon, 1.2, true);
  };
  function routeData(mode, seq, nextId, doneSet) {
    const P = D.modes[mode].path, legs = [];
    for (let i = 0; i < seq.length - 1; i++) {
      const enc = P[IDX[seq[i]]][IDX[seq[i + 1]]];
      legs.push(enc ? (typeof enc === 'string' ? decode(enc) : enc) : [[B(seq[i]).lat, B(seq[i]).lon], [B(seq[i + 1]).lat, B(seq[i + 1]).lon]]);
    }
    const nextIdx = nextId === undefined ? -1 : (nextId ? seq.indexOf(nextId, 1) : seq.length - 1);
    const stops = seq.slice(0, -1).map((id, i) => ({lat: B(id).lat, lon: B(id).lon, id: i ? id : '', label: String(i),
      kind: i === 0 ? 'depot' : doneSet && doneSet.has(id) ? 'done' : id === nextId ? 'next' : 'stop'}));
    const end = seq[seq.length - 1];
    if (end !== seq[0]) stops.push({lat: B(end).lat, lon: B(end).lon, id: '', label: '', kind: 'depot'});   // cổng về khác cổng đi
    return {
      legs,
      legState: nextIdx < 0 ? [] : legs.map((_, i) => i + 1 < nextIdx ? 'done' : i + 1 === nextIdx ? 'next' : 'todo'),
      stops,
    };
  }
  function showMini(key, elId, data) {
    if (!mini[key]) {
      const el = $(elId);
      mini[key] = new VgpMap(el, {interactive: false, onTap: () => openFull(fullData)});
      el.insertAdjacentHTML('beforeend', '<div class="hint"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg></div>');
    }
    fullData = data;
    const m = mini[key];
    m.setRoute(data);
    if (!gpsPos) m.setGps(null);
    if (!m.w || key === 'plan') { m.resize(); m.fitRoute(); }   // bản đồ chuyến đang giao tự canh khung trong refreshTripUi
  }
  function openFull(data) {
    if (!data) return;
    $('full').classList.add('on');
    if (!full) full = new VgpMap($('full'), {interactive: true, onUserMove: () => { if (follow) setFollow(false); }});
    Object.values(mini).forEach(m => m.pause(true));   // bản đồ nhỏ đang bị che thì khỏi vẽ
    full.pause(false);
    full.setRoute(data);
    full.setGps(gpsShown);
    history.pushState({full: 1}, '');
    full.fitRoute();
    if (S.trip) setFollow(true);   // đang giao: tự bám theo vị trí của mình
    updateWake();
    renderNextPill();
  }
  function closeFull() {
    $('full').classList.remove('on'); $('fullNext').classList.remove('on');
    follow = false; $('fullLocate').classList.remove('follow');
    if (full) { full.setFollow(false); full.pause(true); }
    Object.values(mini).forEach(m => m.pause(false));
    syncGps(); updateWake();
  }
  $('fullClose').onclick = () => { closeFull(); if (history.state && history.state.full) history.back(); };
  window.addEventListener('popstate', closeFull);

  // ---------- Chọn tòa ----------
  function zonesOf() {
    const z = new Map();
    D.zones.forEach(n => z.set(n, []));
    D.buildings.forEach(b => {
      if (!isTower(b)) return;
      const k = b.zone || 'Khác';
      if (!z.has(k)) z.set(k, []);
      z.get(k).push(b);
    });
    return [...z].filter(([, v]) => v.length);
  }
  const matchQ = q => b => !q || norm(b.id).includes(q) || norm(b.name).includes(q) || b.aliases.some(a => norm(a).includes(q));
  function renderPick() {
    const q = norm($('q').value);
    let html = '';
    for (const [zone, list] of zonesOf()) {
      const items = list.filter(matchQ(q));
      if (!items.length) continue;
      const nSel = list.filter(b => S.sel.has(b.id)).length;
      const allOn = items.every(b => S.sel.has(b.id));
      const open = q || S.open.has(zone);
      html += `<div class="zone${open ? '' : ' closed'}" data-z="${esc(zone)}">
        <div class="zone-h"><span class="car"></span>${esc(zone)}<span class="cnt${nSel ? ' has' : ''}">${nSel ? nSel + ' / ' : ''}${list.length}</span></div>
        <div class="items"><div>` +
        items.map(b => `<div class="item${S.sel.has(b.id) ? ' on' : ''}" data-id="${esc(b.id)}"><span class="ck"></span>
          <div><div class="id">${esc(b.id)}</div>${b.name && b.name !== 'Tòa ' + b.id ? `<div class="nm">${esc(b.name)}</div>` : ''}</div></div>`).join('') +
        `<button class="all">${allOn ? 'Bỏ chọn cả khu' : 'Chọn cả khu'}</button></div></div></div>`;
    }
    $('zones').innerHTML = html || '<div class="empty"><b>Không tìm thấy</b>Thử gõ mã khác, vd. S3.03</div>';
    syncPick();
  }
  // Cập nhật phần đổi khi chọn/bỏ chọn, không dựng lại danh sách: dòng đang chạm không bị nhảy chỗ
  function syncPick() {
    for (const [zone, list] of zonesOf()) {
      const z = document.querySelector(`.zone[data-z="${CSS.escape(zone)}"]`); if (!z) continue;
      const rows = [...z.querySelectorAll('.item')], k = list.filter(b => S.sel.has(b.id)).length, cnt = z.querySelector('.cnt');
      rows.forEach(r => r.classList.toggle('on', S.sel.has(r.dataset.id)));
      cnt.textContent = (k ? k + ' / ' : '') + list.length; cnt.classList.toggle('has', !!k);
      z.querySelector('.all').textContent = rows.every(r => S.sel.has(r.dataset.id)) ? 'Bỏ chọn cả khu' : 'Chọn cả khu';
    }
    const n = S.sel.size;
    $('selInfo').textContent = n ? `Đã chọn ${n} tòa` : 'Chưa chọn tòa nào';
    $('selActs').style.visibility = n ? 'visible' : 'hidden';
    $('selTray').innerHTML = [...S.sel].sort((a, b) => IDX[a] - IDX[b])
      .map(id => `<button class="chip" data-id="${esc(id)}" aria-label="Bỏ chọn ${esc(id)}">${esc(id)}<span class="x">×</span></button>`).join('');
    $('bSolve').disabled = !n;
    $('bSolve').textContent = n ? `Tính lộ trình · ${n} tòa` : 'Tính lộ trình';
    renderPresets();
  }
  $('zones').addEventListener('click', e => {
    const z = e.target.closest('.zone'); if (!z) return;
    const zone = z.dataset.z;
    if (e.target.closest('.all')) {
      const list = zonesOf().find(([n]) => n === zone)[1].filter(matchQ(norm($('q').value)));
      const allOn = list.every(b => S.sel.has(b.id));
      list.forEach(b => allOn ? S.sel.delete(b.id) : S.sel.add(b.id));
    } else if (e.target.closest('.item')) {
      const id = e.target.closest('.item').dataset.id;
      S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id);
    } else if (e.target.closest('.zone-h')) {
      S.open.has(zone) ? S.open.delete(zone) : S.open.add(zone);
    } else return;
    if (e.target.closest('.zone-h')) { if (!norm($('q').value)) z.classList.toggle('closed', !S.open.has(zone)); return; }
    LS.set('sel', [...S.sel]);
    syncPick();
    const tray = $('selTray'), id = (e.target.closest('.item') || {dataset: {}}).dataset.id, c = id && S.sel.has(id) && tray.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (c) tray.scrollTo({left: c.offsetLeft - tray.clientWidth / 2 + c.offsetWidth / 2, behavior: 'smooth'});
  });
  $('selTray').addEventListener('click', e => {
    const c = e.target.closest('.chip'); if (!c) return;
    S.sel.delete(c.dataset.id); LS.set('sel', [...S.sel]); syncPick();
  });
  $('q').addEventListener('input', renderPick);
  $('bClear').onclick = () => {
    const old = [...S.sel]; S.sel.clear(); LS.set('sel', []); syncPick();
    toast(`Đã bỏ chọn ${old.length} tòa`, 4000, {label: 'Hoàn tác', fn: () => { S.sel = new Set(old.concat([...S.sel])); LS.set('sel', [...S.sel]); syncPick(); }});
  };

  function renderPresets() {
    const chips = S.presets.map((p, i) => `<button class="chip" data-p="${i}">${esc(p.name)}</button>`);
    $('presets').innerHTML = chips.join('');
    $('presets').style.display = chips.length ? 'flex' : 'none';
  }
  $('presets').addEventListener('click', e => {
    const c = e.target.closest('.chip'); if (!c) return;
    if (c.dataset.p != null) {
      const p = S.presets[+c.dataset.p];
      S.sel = new Set(p.ids.filter(id => id in IDX && isTower(B(id))));
      LS.set('sel', [...S.sel]); syncPick(); toast(`Đã chọn nhóm “${p.name}”`);
    }
  });
  $('pAdd').onclick = () => {
      sheet(`<h3>Lưu nhóm ${S.sel.size} tòa</h3><p class="mut">Lần sau chỉ cần chạm một lần để chọn lại.</p>
        <input type="text" id="pName" placeholder="Tên nhóm, vd. Ca sáng" maxlength="30" style="margin-bottom:14px">
        <button class="btn" id="mOk">Lưu</button><button class="btn ghost" id="mNo">Thôi</button>`, el => {
        const inp = el.querySelector('#pName');
        el.querySelector('#mNo').onclick = closeSheet;
        el.querySelector('#mOk').onclick = () => {
          const name = inp.value.trim() || `Nhóm ${S.presets.length + 1}`;
          S.presets = S.presets.filter(p => p.name !== name).concat([{name, ids: [...S.sel].sort()}]);
          LS.set('presets', S.presets); closeSheet(); renderPresets(); toast('Đã lưu nhóm');
        };
      });
  };

  async function computeRoute(mode, ids) {
    try {
      const r = await solveGates(mode, ids), p = r.pick;
      S.route = {mode, sel: ids, start: p.start, end: p.end, order: p.order, cost: p.cost, exact: p.exact, ms: r.ms, alts: r.alts};
      LS.set('route', S.route);
    } catch (err) { toast('Không tính được: ' + err.message); }
  }
  $('bSolve').onclick = () => {
    const ids = [...S.sel].filter(id => id in IDX).sort();
    if (!ids.length) return;
    const go = async () => {
      if (S.trip) finishTrip();
      $('bSolve').disabled = true; $('bSolve').textContent = 'Đang tính…';
      await computeRoute(S.mode, ids);
      renderPick(); show('s-go', true);
    };
    if (S.trip && S.trip.done.length < S.trip.order.length) ask('Đang có chuyến giao dở', 'Tính lộ trình mới sẽ kết thúc chuyến hiện tại.', 'Tính lộ trình mới', go);
    else go();
  };

  // ---------- Giao hàng ----------
  function renderGo() {
    const hasTrip = !!S.trip, hasPlan = !hasTrip && !!S.route;
    $('goEmpty').style.display = hasTrip || hasPlan ? 'none' : 'block';
    $('plan').style.display = hasPlan ? 'block' : 'none';
    $('trip').style.display = hasTrip ? 'block' : 'none';
    $('tripDot').classList.toggle('on', hasTrip);
    if (hasTrip) $('tripDot').textContent = S.trip.order.length - S.trip.done.length || '✓';
    if (hasPlan) renderPlan();
    if (hasTrip) renderTrip();
  }

  function stopRow(id, i, last, leg, cls) {
    const b = B(id);
    const num = (i === 0 || last) ? `<span class="num home">${HOME_ICON}</span>` : `<span class="num${cls === 'done' ? ' done' : ''}">${i}</span>`;
    const sub = i === 0 ? 'Xuất phát' : last ? 'Quay về' : esc(b.zone);
    return `<div class="stop ${cls || ''}">${num}<div><div class="id">${esc(id)}</div><div class="z">${sub}</div></div>
      ${leg != null ? `<span class="leg">${fmtDist(leg)}</span>` : ''}</div>`;
  }

  // Vuốt trái một dòng để hiện nút "Bỏ" (chạm vào nút thì bỏ tòa đó)
  const SWIPE_W = 84;
  const swipeRow = (rowHtml, id) => `<div class="swipe"${id ? ` data-id="${esc(id)}"` : ''}>${id ? '<button class="swipe-act">Bỏ</button>' : ''}${rowHtml}</div>`;
  function bindSwipe(root, onRemove) {
    let g = null;
    const closeAll = except => root.querySelectorAll('.swipe.open').forEach(w => { if (w !== except) w.classList.remove('open'); });
    root.addEventListener('pointerdown', e => {
      const w = e.target.closest('.swipe[data-id]');
      if (!w || e.target.closest('.swipe-act')) return;
      closeAll(w);
      g = {w, row: w.querySelector('.stop'), x0: e.clientX, y0: e.clientY, base: w.classList.contains('open') ? -SWIPE_W : 0, drag: false, off: 0, pid: e.pointerId};
    });
    root.addEventListener('pointermove', e => {
      if (!g || e.pointerId !== g.pid) return;
      const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      if (!g.drag) {
        if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) return;
        g.drag = true; g.row.style.transition = 'none'; g.row.setPointerCapture(e.pointerId);
      }
      g.off = Math.max(-SWIPE_W - 24, Math.min(0, g.base + dx));
      g.row.style.transform = `translateX(${g.off}px)`;
    });
    const end = e => {
      if (!g || e.pointerId !== g.pid) return;
      const {w, row, drag, off, base} = g; g = null;
      row.style.transition = ''; row.style.transform = '';
      if (drag) w.classList.toggle('open', off < -SWIPE_W / 2);
      else if (base) w.classList.remove('open');   // chạm vào dòng đang mở thì đóng lại
    };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);
    root.addEventListener('click', e => { const a = e.target.closest('.swipe-act'); if (!a) return;
      const w = a.closest('.swipe'); if (w.classList.contains('gone')) return;
      w.style.height = w.offsetHeight + 'px'; w.offsetHeight; w.classList.add('gone');   // dòng co lại rồi mới bỏ
      setTimeout(() => onRemove(w.dataset.id), 200);
    });
  }

  function renderPlan() {
    const R = S.route;
    if (![R.start, R.end, ...R.order].every(id => id in IDX)) { S.route = null; LS.del('route'); return renderGo(); }
    document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.m === R.mode));
    const n = R.order.length, seq = [R.start, ...R.order, R.end];
    // vị trí sảnh có thể đã được sửa sau khi tính: cập nhật lại quãng đường
    const costOf = a => [...a.order, a.end].reduce((s, id, i) => s + dist(R.mode, i ? a.order[i - 1] : a.start, id), 0);
    R.cost = costOf(R); (R.alts || []).forEach(a => a.cost = costOf(a));
    $('gateRow').style.display = R.alts && R.alts.length > 1 ? 'flex' : 'none';
    $('gateTxt').textContent = gateText(R.start, R.end);
    $('pDist').textContent = fmtDist(R.cost);
    $('pMeta').textContent = `· khoảng ${fmtMin(travelMin(R.cost, R.mode) + n * S.settings.stopMin)} · ${n} tòa`;
    $('planList').innerHTML = seq.map((id, i) => {
      const last = i === seq.length - 1;
      return swipeRow(stopRow(id, i, last, i ? dist(R.mode, seq[i - 1], id) : null), i && !last ? id : null);
    }).join('');
    showMini('plan', 'mapPlan', routeData(R.mode, seq));
  }
  async function removeFromPlan(id) {
    const R = S.route; if (!R || editing) return;
    editing = true;
    S.sel.delete(id); LS.set('sel', [...S.sel]);
    const ids = R.sel.filter(x => x !== id);
    if (ids.length) await computeRoute(R.mode, ids); else { S.route = null; LS.del('route'); }
    editing = false;
    renderGo(); renderPick(); toast(`Đã bỏ ${id}`);
  }
  bindSwipe($('planList'), removeFromPlan);
  $('modeSeg').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || !S.route || b.dataset.m === S.route.mode) return;
    S.mode = b.dataset.m; LS.set('mode', S.mode);
    document.querySelectorAll('#modeSeg button').forEach(x => x.classList.toggle('on', x === b));
    await computeRoute(S.mode, S.route.sel);
    renderPlan();
  });
  $('bGate').onclick = () => {
    const R = S.route, alts = R.alts.slice().sort((a, b) => a.cost - b.cost);
    sheet(`<h3>Đổi cổng ra vào hầm</h3><p class="mut">Các tòa dùng chung hầm xe nên không tính đoạn đi giữa hai cổng.</p>` +
      alts.map((a, i) => `<button class="opt${a.start === R.start && a.end === R.end ? ' on' : ''}" data-i="${i}">
        <span>${esc(gateText(a.start, a.end))}</span><span class="mut">${i === 0 ? 'ngắn nhất · ' : ''}${fmtDist(a.cost)}</span></button>`).join('') +
      '<button class="btn ghost" id="mNo" style="margin-top:6px">Đóng</button>', el => {
      el.querySelector('#mNo').onclick = closeSheet;
      el.querySelectorAll('.opt').forEach(b => b.onclick = () => {
        const a = alts[+b.dataset.i];
        Object.assign(S.route, {start: a.start, end: a.end, order: a.order, cost: a.cost, exact: a.exact});
        LS.set('route', S.route); closeSheet(); renderPlan();
      });
    });
  };
  $('bStart').onclick = () => {
    S.trip = {mode: S.route.mode, order: S.route.order.slice(), done: [], started: Date.now(), plan: S.route.cost,
      start: S.route.start, end: S.route.end};
    LS.set('trip', S.trip); renderGo(); scroller.scrollTop = 0;
    syncGps();
  };

  function tripState() {
    const T = S.trip, done = new Set(T.done), left = T.order.filter(id => !done.has(id));
    const next = left[0] || null;
    // leg: chặng đang đi được tính lại từ chỗ đang đứng (chỉ đúng cho lần giao này và tòa này)
    const leg = T.from && T.from.n === T.done.length && T.from.id === (next || T.end) ? T.from : null;
    return {T, done, left, next, leg, cur: T.done.length ? T.done[T.done.length - 1] : T.start};
  }
  const legDist = st => st.leg ? st.leg.d : dist(st.T.mode, st.cur, st.next || st.T.end);
  function remaining(st) {
    const seq = [...st.left, st.T.end];
    return seq.reduce((d, id, i) => d + (i ? dist(st.T.mode, seq[i - 1], id) : legDist(st)), 0);
  }
  function renderTrip() {
    const st = tripState(), T = st.T, n = T.order.length, k = T.done.length;
    const cardKey = st.next || 'end', card = $('tNext');
    if (card.dataset.k && card.dataset.k !== cardKey) { card.classList.remove('swap'); card.offsetWidth; card.classList.add('swap'); }
    card.dataset.k = cardKey;
    $('tProg').textContent = `${k}/${n}`;
    $('tBar').style.width = (n ? k / n * 100 : 0) + '%';
    $('bFix').style.display = router(T.mode) && (st.next || k) ? '' : 'none';
    if (st.next) {
      const b = B(st.next), note = truePos(st.next) && /^Sảnh ước lượng/.test(b.note) ? '' : b.note;
      $('tNext').innerHTML = `<div class="lbl">Tòa tiếp theo</div><div class="big">${esc(st.next)}</div>
        <div class="sub">${esc(b.zone)} · <span id="tDist">${fmtDist(legDist(st))}</span></div>
        ${note ? `<div class="note">${esc(note)}</div>` : ''}`;
      $('bDone').textContent = 'Đã giao xong';
    } else {
      $('tNext').innerHTML = `<div class="lbl">Đã giao hết ${n} tòa</div><div class="big">Về ${esc(gateName(T.end))}</div>
        <div class="sub"><span id="tDist">${fmtDist(legDist(st))}</span></div>`;
      $('bDone').textContent = 'Kết thúc chuyến';
    }
    $('bUndo').style.display = k ? '' : 'none';
    $('bReplan').style.display = st.left.length > 1 ? '' : 'none';
    const seq = [T.start, ...T.order, T.end];
    $('tripList').innerHTML = seq.map((id, i) => {
      const last = i === seq.length - 1, isDone = i > 0 && !last && st.done.has(id);
      const cls = isDone ? 'done' : (id === st.next && i > 0 && !last) || (!st.next && last) ? 'cur' : '';
      return swipeRow(stopRow(id, i, last, i ? (i === k + 1 ? legDist(st) : dist(T.mode, seq[i - 1], id)) : null, cls), i && !last && !isDone ? id : null);
    }).join('');
    const sk = (T.skipped || []).filter(id => id in IDX);
    $('skipSec').style.display = $('skipList').style.display = sk.length ? '' : 'none';
    $('skipList').innerHTML = sk.map(id => `<div class="stop"><span class="num">–</span><div><div class="id">${esc(id)}</div><div class="z">${esc(B(id).zone)}</div></div>
      <button class="link" data-add="${esc(id)}" style="margin-left:auto">Thêm lại</button></div>`).join('');
    const rd = routeData(T.mode, seq, st.next, st.done);
    rd.nextId = st.next; rd.nextLeg = st.next ? legDist(st) : null;
    const li = rd.legState.indexOf('next');
    if (li >= 0 && st.leg) rd.legs[li] = st.leg.path;   // đã tính lại từ chỗ đang đứng
    rd.focus = li >= 0 ? rd.legs[li] : null;   // bản đồ nhỏ chỉ hiện chặng đang đi
    tripRd = rd;
    showMini('trip', 'mapTrip', rd);
    updateLive(true);
  }
  // Bỏ hoặc thêm tòa khi đang giao. Tòa đang giao giữ nguyên ở đầu; các tòa còn lại sắp lại cho ngắn nhất rồi về cổng.
  let editing = false;
  async function editTrip({remove = [], add = []}) {
    if (editing || !S.trip) return;
    editing = true;
    try {
      const st = tripState(), T = st.T, before = remaining(st);
      const skipped = (T.skipped || []).filter(id => !add.includes(id));
      remove.forEach(id => { if (!skipped.includes(id)) skipped.push(id); });
      const left = st.left.filter(id => !remove.includes(id)).concat(add.filter(id => !st.left.includes(id) && !T.done.includes(id)));
      const keep = left.includes(st.next) ? st.next : null;
      const r = keep ? await solve(T.mode, keep, T.end, left.filter(id => id !== keep)) : await solve(T.mode, st.cur, T.end, left);
      T.order = [...T.done, ...(keep ? [keep] : []), ...r.order]; T.skipped = skipped;
      LS.set('trip', T); offWatch.reset(); renderGo();
      const after = remaining(tripState());
      toast((remove.length ? `Đã bỏ ${remove.join(', ')}` : `Đã thêm ${add.join(', ')}`) +
        (after < before - 5 ? ` · ngắn hơn ${fmtDist(before - after)}` : ` · còn ${fmtDist(after)}`));
    } catch (err) { toast('Không tính được: ' + err.message); }
    editing = false;
  }
  bindSwipe($('tripList'), id => editTrip({remove: [id]}));
  $('skipList').addEventListener('click', e => { const b = e.target.closest('[data-add]'); if (b) editTrip({add: [b.dataset.add]}); });
  $('bAdd').onclick = () => {
    const have = new Set(S.trip.order), pick = new Set();
    const cand = D.buildings.filter(b => isTower(b) && !have.has(b.id));
    sheet(`<h3>Thêm tòa vào chuyến</h3>
      <input type="search" id="aQ" placeholder="Tìm tòa, vd. S3.03" autocomplete="off" autocorrect="off" autocapitalize="characters" style="margin-bottom:10px">
      <div class="pickl" id="aList"></div>
      <button class="btn" id="mOk" disabled>Thêm</button><button class="btn ghost" id="mNo">Đóng</button>`, el => {
      const list = el.querySelector('#aList'), ok = el.querySelector('#mOk'), q = el.querySelector('#aQ');
      const draw = () => {
        list.innerHTML = cand.filter(matchQ(norm(q.value))).map(b => `<div class="item${pick.has(b.id) ? ' on' : ''}" data-id="${esc(b.id)}"><span class="ck"></span>
          <div><div class="id">${esc(b.id)}</div><div class="nm">${esc(b.zone)}</div></div></div>`).join('') || '<div class="mut small" style="padding:14px 4px">Không có tòa phù hợp</div>';
        ok.disabled = !pick.size; ok.textContent = pick.size ? `Thêm ${pick.size} tòa` : 'Thêm';
      };
      q.addEventListener('input', draw);
      list.addEventListener('click', e => {
        const it = e.target.closest('.item'); if (!it) return;
        pick.has(it.dataset.id) ? pick.delete(it.dataset.id) : pick.add(it.dataset.id); draw();
      });
      el.querySelector('#mNo').onclick = closeSheet;
      ok.onclick = () => { closeSheet(); editTrip({add: [...pick]}); };
      draw();
    });
  };
  let doneAt = 0;
  function markDone() {
    if (Date.now() - doneAt < 700) return;   // lỡ chạm hai lần liền thì chỉ tính một tòa
    const st = tripState();
    if (!st.next) { if (fullOpen()) $('fullClose').onclick(); return endTrip(); }
    doneAt = Date.now();
    recordStop(st.next);
    S.trip.done.push(st.next); LS.set('trip', S.trip);
    if (navigator.vibrate) navigator.vibrate(30);
    renderGo();
    toast(`Đã giao ${st.next}`, 4000, {label: 'Hoàn tác', fn: undoDone});
  }
  function undoDone() {
    if (!S.trip || !S.trip.done.length) return;
    doneAt = 0;
    const id = S.trip.done.pop(); unrecordStop(id); LS.set('trip', S.trip); renderGo(); toast(`Đã trả lại ${id}`);
  }
  $('bDone').onclick = $('fullDone').onclick = markDone;
  $('bUndo').onclick = undoDone;
  $('bReplan').onclick = () => {
    const st = tripState();
    sheet(`<h3>Tính lại đường</h3><p class="mut">Sắp xếp lại ${st.left.length} tòa còn lại cho ngắn nhất.</p>
      <button class="btn" id="rGps">Từ chỗ tôi đang đứng</button>
      <button class="btn ghost" id="rLast">Từ ${esc(st.cur)}</button>
      <button class="btn ghost" id="mNo">Thôi</button>`, el => {
      el.querySelector('#mNo').onclick = closeSheet;
      el.querySelector('#rLast').onclick = () => { closeSheet(); replanFrom(st.cur); };
      el.querySelector('#rGps').onclick = () => { closeSheet(); replanFromGps(); };
    });
  };
  // Tính lại từ đúng chỗ đang đứng (dữ liệu cũ chưa có mạng đường thì lấy tòa gần nhất)
  async function replanFromPoint(p, heading) {
    const st = tripState(), T = st.T, rt = router(T.mode), M = D.modes[T.mode];
    const tree = rt.tree(rt.snap(p, heading)), to = id => rt.reach(tree, rt.snapStop([B(id).lat, B(id).lon]));
    const row = D.buildings.map(b => { const d = to(b.id).d; return d < 0 ? 1e7 : Math.round(d); });
    const r = await runSolver('route', {dist: M.dist.concat([row]), start: M.dist.length, end: IDX[T.end], stops: ixs(st.left)});
    T.order = [...T.done, ...r.order.map(idOf)];
    const first = T.order[T.done.length] || T.end, leg = to(first);
    T.from = leg.d < 0 ? null : {n: T.done.length, id: first, d: Math.round(leg.d), path: leg.path.map(q => [+q[0].toFixed(6), +q[1].toFixed(6)])};
    LS.set('trip', T); offWatch.reset(); renderGo();
    toast(`Đã tính lại từ chỗ bạn đứng · còn ${fmtDist(remaining(tripState()))}`);
  }
  function replanFromGps() {
    if (!('geolocation' in navigator)) return toast('Máy không hỗ trợ định vị');
    const go = (la, lo, heading) => {
      if (router(S.trip.mode)) return replanFromPoint([la, lo], heading);
      const kx = Math.cos(la * Math.PI / 180);
      let best = D.depot, bd = Infinity;
      D.buildings.forEach(b => { const d = Math.hypot(b.lat - la, (b.lon - lo) * kx); if (d < bd) { bd = d; best = b.id; } });
      replanFrom(best);
    };
    if (gpsPos && Date.now() - gpsPos.t < 30000) { const g = gpsShown || gpsPos; return go(g.lat, g.lon, gpsPos.heading); }
    toast('Đang tìm vị trí…');
    navigator.geolocation.getCurrentPosition(p => go(p.coords.latitude, p.coords.longitude),
      () => toast('Không lấy được vị trí. Hãy cho phép định vị trong Cài đặt của máy.', 3500),
      {enableHighAccuracy: true, timeout: 10000, maximumAge: 10000});
  }
  $('bOff').onclick = replanFromGps;
  async function replanFrom(startId) {
    const st = tripState(), before = remaining(st);
    const r = await solve(st.T.mode, startId, st.T.end, st.left);
    S.trip.order = [...S.trip.done, ...r.order]; S.trip.from = null;
    LS.set('trip', S.trip); offWatch.reset(); renderGo();
    const after = remaining(tripState());
    toast(after < before - 5 ? `Đã sắp xếp lại · ngắn hơn ${fmtDist(before - after)}` : 'Đã sắp xếp lại đường đi');
  }
  // Ghim lại sảnh ngay tại chỗ đang đứng: tòa đang giao, hoặc tòa vừa giao xong
  $('bFix').onclick = () => {
    const st = tripState(), prev = st.T.done[st.T.done.length - 1], ids = [st.next, prev].filter(Boolean);
    const here = () => VgpTrack.steady(fixes, Date.now()), g0 = here(), fresh = !!g0, ok = fresh && g0.acc <= 30;
    const away = (id, g = g0) => VgpTrack.distance([g.lat, g.lon], [B(id).lat, B(id).lon]);
    const near = ok ? ids.filter(id => away(id) <= 300) : [];
    sheet(`<h3>Sửa vị trí sảnh</h3><p class="mut">${!fresh ? 'Chưa có tín hiệu GPS. Ra chỗ thoáng rồi thử lại.'
      : !ok ? `GPS đang sai số ${Math.round(g0.acc)} m. Ra chỗ thoáng, chờ vài giây rồi thử lại.`
      : !near.length ? 'Bạn đang ở xa tòa này. Tới đúng sảnh rồi ghim.'
      : away(near[0]) < Math.max(12, g0.acc) ? `Vị trí ${esc(near[0])} hiện chỉ cách bạn ${Math.round(away(near[0]))} m, trong sai số GPS (khoảng ${Math.round(g0.acc)} m). Nhiều khả năng đã đúng, không cần ghim lại.`
      : `Đứng yên ở sảnh hoặc chỗ dừng xe khoảng 10 giây rồi ghim. Từ nay app dẫn tới đúng chỗ này. GPS sai số khoảng ${Math.round(g0.acc)} m.`}</p>` +
      near.map((id, i) => `<button class="btn${i ? ' ghost' : ''}" data-pin="${esc(id)}">Ghim ${esc(id)}${id === prev ? ' (vừa giao)' : ''} ở đây</button>`).join('') +
      `<button class="btn ghost" id="mNo">Đóng</button>`, el => {
      el.querySelector('#mNo').onclick = closeSheet;
      el.querySelectorAll('[data-pin]').forEach(b => b.onclick = () => {
        const id = b.dataset.pin, g = here() || g0, d = away(id, g);
        S.pins[id] = {la: +g.lat.toFixed(6), lo: +g.lon.toFixed(6), a: Math.round(g.acc), t: Date.now()}; LS.set('pins', S.pins);
        if (S.trip.from && S.trip.from.id === id) S.trip.from = null;
        applyPos([id]); LS.set('trip', S.trip); closeSheet(); renderGo();
        toast(`Đã ghim ${id} · dời ${fmtDist(d)}`);
      });
    });
  };
  function finishTrip() {
    const T = S.trip;
    applyPos(T.done);
    S.history.unshift({at: Date.now(), mode: T.mode, n: T.order.length, done: T.done.length, plan: T.plan,
      mins: Math.round((Date.now() - T.started) / 60000)});
    S.history = S.history.slice(0, 20); LS.set('history', S.history);
    S.trip = null; LS.del('trip');
    tripRd = live = null; nearKey = null; $('bDone').classList.remove('near'); $('bOff').style.display = 'none';
    syncGps(); updateWake();
  }
  function endTrip() {
    const left = S.trip.order.length - S.trip.done.length;
    const go = () => { finishTrip(); renderGo(); toast('Đã kết thúc chuyến'); };
    if (left) ask('Kết thúc chuyến?', `Còn ${left} tòa chưa giao.`, 'Kết thúc', go); else go();
  }
  $('bEnd').onclick = endTrip;

  // ---------- Cài đặt ----------
  function renderSettings() {
    $('spMoto').value = S.settings.speed.moto;
    $('spWalk').value = S.settings.speed.walk;
    $('stopMin').value = S.settings.stopMin;
    $('gateSet').style.display = gatesOf('moto').length > 1 ? '' : 'none';
    $('gateOnly').textContent = 'Chỉ ' + D.depot;
    $('gateSeg').querySelectorAll('button').forEach(b => b.classList.toggle('on', (b.dataset.g === '1') === S.settings.autoGate));
    $('presetList').innerHTML = S.presets.length ? S.presets.map((p, i) => `<div class="stop"><div style="flex:1;min-width:0">
      <div class="id">${esc(p.name)}</div><div class="z" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.ids.join(', '))}</div></div>
      <button class="link" data-d="${i}" style="color:var(--bad)">Xoá</button></div>`).join('')
      : '<div class="mut small" style="padding:14px 0">Chưa có. Chọn tòa rồi bấm “Lưu nhóm”.</div>';
    const fx = D.buildings.filter(b => truePos(b.id));
    $('fixSec').style.display = $('fixList').style.display = fx.length ? '' : 'none';
    $('fixList').innerHTML = fx.map(b => `<div class="stop"><div><div class="id">${esc(b.id)}</div>
      <div class="z">${S.pins[b.id] ? 'Bạn ghim' : `Học từ ${S.stops[b.id].length} lần giao`} · dời ${fmtDist(VgpTrack.distance(b.orig || [b.lat, b.lon], truePos(b.id)))}</div></div>
      <button class="link" data-f="${esc(b.id)}" style="margin-left:auto;color:var(--bad)">Bỏ</button></div>`).join('');
    const nT = D.buildings.filter(b => b.type === 'thap_tang').length;
    $('dataInfo').textContent = `Dữ liệu ${D.version} · ${D.buildings.filter(b => b.type !== 'ham').length} điểm${nT ? ` (${nT} dãy thấp tầng)` : ''} · App ${APP_VERSION}`;
    $('history').innerHTML = S.history.length ? S.history.slice(0, 8).map(h => `<div style="padding:4px 0">
      ${new Date(h.at).toLocaleDateString('vi-VN', {day: '2-digit', month: '2-digit'})} · ${h.mode === 'moto' ? 'Xe máy' : 'Đi bộ'} ·
      ${h.done}/${h.n} tòa · ${fmtDist(h.plan || 0)} · ${fmtMin(h.mins)}</div>`).join('') : 'Chưa có.';
  }
  $('fixList').addEventListener('click', e => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    ask(`Bỏ vị trí đã sửa của ${b.dataset.f}?`, 'App quay lại dùng vị trí gốc của bản đồ.', 'Bỏ', () => {
      delete S.pins[b.dataset.f]; delete S.stops[b.dataset.f]; LS.set('pins', S.pins); LS.set('stops', S.stops); location.reload();
    });
  });
  $('presetList').addEventListener('click', e => {
    const b = e.target.closest('[data-d]'); if (!b) return;
    const p = S.presets[+b.dataset.d];
    ask(`Xoá nhóm “${p.name}”?`, `${p.ids.length} tòa trong nhóm sẽ không bị ảnh hưởng.`, 'Xoá', () => {
      S.presets.splice(+b.dataset.d, 1); LS.set('presets', S.presets); renderSettings(); renderPresets();
    });
  });
  function bindNum(id, set) {
    $(id).addEventListener('change', e => {
      const v = parseFloat(String(e.target.value).replace(',', '.'));
      if (!isFinite(v) || v < 0) return renderSettings();
      set(v); LS.set('settings', S.settings); toast('Đã lưu');
    });
  }
  $('gateSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    S.settings.autoGate = b.dataset.g === '1'; LS.set('settings', S.settings); renderSettings();
    toast('Áp dụng từ lần tính lộ trình sau');
  });
  bindNum('spMoto', v => S.settings.speed.moto = Math.max(1, v));
  bindNum('spWalk', v => S.settings.speed.walk = Math.max(0.5, v));
  bindNum('stopMin', v => S.settings.stopMin = v);
  $('bBench').onclick = async () => {
    $('benchOut').textContent = 'Đang đo…';
    const all = D.buildings.filter(isTower).map(b => b.id), out = [];
    for (const m of ['moto', 'walk']) {
      const t0 = performance.now(); await solve(m, D.depot, D.depot, all);
      out.push(`${m === 'moto' ? 'Xe máy' : 'Đi bộ'}: ${all.length} tòa trong ${(Math.round(performance.now() - t0) / 1000).toFixed(1).replace('.', ',')} giây`);
    }
    $('benchOut').innerHTML = out.map(esc).join('<br>') + '<br><br>';
  };
  $('bExport').onclick = async () => {
    const blob = new Blob([JSON.stringify({app: 'giao-vgp', presets: S.presets, settings: S.settings, pins: S.pins, stops: S.stops}, null, 2)], {type: 'application/json'});
    const name = `giao-vgp-${new Date().toISOString().slice(0, 10)}.json`;
    try {
      const f = new File([blob], name, {type: 'application/json'});
      if (navigator.canShare && navigator.canShare({files: [f]})) { await navigator.share({files: [f], title: 'Giao VGP'}); return; }
    } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  };
  $('bImport').onclick = () => $('fImport').click();
  $('fImport').onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    f.text().then(t => {
      const o = JSON.parse(t);
      if (!Array.isArray(o.presets)) throw new Error('file không đúng');
      const names = new Set(o.presets.map(p => p.name));
      S.presets = S.presets.filter(p => !names.has(p.name)).concat(o.presets.filter(p => p.name && Array.isArray(p.ids)));
      if (o.settings && o.settings.speed) S.settings = Object.assign({}, S.settings, o.settings);
      Object.assign(S.pins, o.pins || {});
      for (const id in o.stops || {}) if (!(S.stops[id] || []).length) S.stops[id] = o.stops[id];
      LS.set('presets', S.presets); LS.set('settings', S.settings); LS.set('pins', S.pins); LS.set('stops', S.stops);
      applyPos(D.buildings.map(b => b.id));
      renderPresets(); renderSettings(); toast(`Đã khôi phục ${o.presets.length} nhóm`);
    }).catch(err => toast('Không khôi phục được: ' + err.message));
    e.target.value = '';
  };
  $('bReset').onclick = () => ask('Xoá dữ liệu trên máy?', 'Xoá nhóm đã lưu, chuyến đang giao, lịch sử, cài đặt và các vị trí sảnh đã sửa.', 'Xoá hết', () => {
    ['mode', 'sel', 'presets', 'settings', 'route', 'trip', 'history', 'pins', 'stops'].forEach(LS.del); location.reload();
  });

  // ---------- Cập nhật dữ liệu ----------
  // Bản app mới đã tải xong ở nền: mời chạm để dùng ngay, không phải đóng mở lại app
  let swReg = null, checkedAt = 0;
  function checkApp() { if (swReg && navigator.onLine && Date.now() - checkedAt > 3600e3) { checkedAt = Date.now(); swReg.update().catch(() => {}); } }
  function registerApp() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    let had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!had) { had = true; return; }   // lần cài đầu tiên
      const bar = $('update');
      bar.textContent = 'Có bản mới · chạm để cập nhật'; bar.classList.add('on'); bar.onclick = () => location.reload();
    });
    navigator.serviceWorker.register('sw.js').then(r => { swReg = r; checkedAt = Date.now(); }).catch(() => {});
  }
  async function checkUpdate() {
    if (!navigator.onLine || !('caches' in window)) return;
    try {
      const resp = await fetch('data/data.json?check=' + Date.now(), {cache: 'no-store'});
      if (!resp.ok) return;
      const txt = await resp.text(), v = (txt.match(/"version":"([^"]+)"/) || [])[1];
      if (!v || v === D.version) return;
      const bar = $('update');
      bar.textContent = 'Có bản đồ mới · chạm để cập nhật';
      bar.classList.add('on');
      bar.onclick = async () => {
        const c = await caches.open('vgp-data');
        await c.put(new URL('data/data.json', location.href).href, new Response(txt, {headers: {'Content-Type': 'application/json'}}));
        location.reload();
      };
    } catch (e) { /* không có mạng */ }
  }

  // ---------- Khởi động ----------
  async function init() {
    try { D = await (await fetch('data/data.json')).json(); }
    catch (e) { $('zones').innerHTML = '<div class="empty"><b>Chưa tải được dữ liệu</b>Mở app khi có mạng một lần để cài đặt.</div>'; return; }
    D.buildings.forEach((b, i) => IDX[b.id] = i);
    prepareBase(D.map);
    applyPos(D.buildings.map(b => b.id));
    S.settings = Object.assign({speed: Object.assign({}, D.defaults.speed_kmh), stopMin: D.defaults.stop_min, autoGate: true}, S.settings || {});
    [...S.sel].forEach(id => { if (!(id in IDX) || !isTower(B(id))) S.sel.delete(id); });
    for (const o of [S.route, S.trip]) if (o) { o.start = o.start || D.depot; o.end = o.end || D.depot; }   // lộ trình lưu từ bản cũ
    if (S.trip && ![S.trip.start, S.trip.end, ...S.trip.order].every(id => id in IDX)) { S.trip = null; LS.del('trip'); }
    if (S.trip && S.trip.skipped) S.trip.skipped = S.trip.skipped.filter(id => id in IDX);
    renderPick();
    $('tripDot').classList.toggle('on', !!S.trip);
    if (S.trip) { $('tripDot').textContent = S.trip.order.length - S.trip.done.length || '✓'; show('s-go'); syncGps(); }
    registerApp();
    setTimeout(checkUpdate, 1500);
  }
  init();
})();
