// Kiểm thử theo dõi vị trí: node tests/track.test.js
'use strict';
const path = require('path');
const T = require(path.join(__dirname, '..', 'app', 'track.js'));

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'LỖI  ') + msg); if (!cond) fails++; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// Đường chữ L ở vĩ độ ~10.84: 200 m đi đông rồi 100 m đi bắc
const LAT = 10.84, LON = 106.84, KX = Math.cos(LAT * Math.PI / 180) * 111320, KY = 110540;
const at = (east, north) => [LAT + north / KY, LON + east / KX];
const L = [at(0, 0), at(200, 0), at(200, 100)];

ok(near(T.distance(at(0, 0), at(30, 40)), 50, 0.5), 'distance: tam giác 30-40-50');
ok(near(T.bearing(at(0, 0), at(0, 50)), 0, 0.5) && near(T.bearing(at(0, 0), at(50, 0)), 90, 0.5)
  && near(T.bearing(at(0, 0), at(0, -50)), 180, 0.5) && near(T.bearing(at(0, 0), at(-50, 0)), 270, 0.5), 'bearing: bắc 0, đông 90, nam 180, tây 270');

let pr = T.project(L, at(50, 10));
ok(near(pr.total, 300, 0.5), 'project: tổng chiều dài 300 m');
ok(near(pr.dist, 10, 0.2) && near(pr.along, 50, 0.5) && pr.seg === 0, 'project: điểm cách đường 10 m, đã đi 50 m ở đoạn đầu');
pr = T.project(L, at(210, 60));
ok(near(pr.dist, 10, 0.2) && near(pr.along, 260, 0.5) && pr.seg === 1, 'project: ở đoạn thứ hai, đã đi 260 m');
pr = T.project(L, at(-30, 0));
ok(near(pr.along, 0, 0.5) && near(pr.dist, 30, 0.2), 'project: trước điểm đầu thì kẹp về 0 m');
pr = T.project(L, at(200, 400));
ok(near(pr.along, 300, 0.5) && near(pr.dist, 300, 0.5), 'project: quá điểm cuối thì kẹp về cuối đường');

// đi dọc đường: along tăng dần, dist luôn ≈ 0
let prev = -1, mono = true;
for (let s = 0; s <= 300; s += 15) {
  const p = s <= 200 ? at(s, 0) : at(200, s - 200), r = T.project(L, p);
  if (r.along < prev - 0.01 || r.dist > 0.2) mono = false;
  prev = r.along;
}
ok(mono, 'project: đi dọc đường thì along tăng đều và dist ≈ 0');

// split: hai nửa cộng lại đúng tổng chiều dài, nối đúng tại điểm chiếu
const pj = T.project(L, at(120, 5)), sp = T.split(L, pj);
const len = pts => pts.slice(1).reduce((s, q, i) => s + T.distance(pts[i], q), 0);
ok(near(len(sp.done) + len(sp.rest), 300, 0.5) && near(len(sp.done), 120, 0.5), 'split: phần đã đi 120 m, tổng 300 m');
ok(sp.done[sp.done.length - 1] === sp.rest[0], 'split: hai nửa chung điểm chiếu');
ok(T.split(L, T.project(L, at(200, 50))).rest.length === 2, 'split: ở đoạn cuối chỉ còn điểm chiếu và điểm cuối');

// đường suy biến
ok(T.project([at(5, 5)], at(0, 0)).total === 0 && near(T.project([at(5, 5)], at(0, 0)).dist, Math.hypot(5, 5), 0.2), 'project: đường chỉ một điểm không gây lỗi');
ok(near(T.project([at(0, 0), at(0, 0)], at(3, 4)).dist, 5, 0.1), 'project: đường dài 0 m không chia cho 0');

// steady: trung bình khi đứng yên, bỏ lần đang đi tới, lần sai số nhỏ nặng ký hơn
{
  const f = (e, n, acc, t) => ({lat: at(e, n)[0], lon: at(e, n)[1], acc, t}), d = (g, e, n) => T.distance([g.lat, g.lon], at(e, n));
  const g = T.steady([f(-90, 0, 5, 1000), f(6, 0, 10, 9000), f(-6, 0, 10, 10000), f(0, 5, 10, 11000), f(0, -5, 10, 12000)], 12500);
  ok(g.n === 4 && d(g, 0, 0) < 1, 'steady: 4 lần quanh sảnh cho đúng tâm, bỏ lần còn ở xa');
  ok(d(T.steady([f(0, 0, 5, 1000), f(12, 0, 20, 2000)], 2500), 0, 0) < 2, 'steady: lần định vị tốt nặng ký hơn');
  ok(T.steady([f(0, 0, 5, 1000)], 60000) === null && T.steady([], 0) === null, 'steady: tín hiệu cũ hoặc chưa có thì trả null');
}

// hint: tuyến đi vào ngõ rồi quay ra (hai nhánh cách nhau 6 m), điểm chiếu không được nhảy sang nhánh kia
{
  const loop = [at(0, 0), at(300, 0), at(300, 6), at(0, 6)], p = at(100, 4);   // GPS lệch về phía nhánh quay ra
  ok(near(T.project(loop, p).along, 506, 2), 'project: không có hint thì lấy nhánh gần nhất (nhánh ra)');
  const h = T.project(loop, p, {along: 95, slack: 25});
  ok(near(h.along, 100, 2) && near(h.near, 2, .1), 'project: có hint thì giữ nhánh đang đi');
  ok(near(T.project(loop, at(300, 3), {along: 298, slack: 25}).along, 303, 3), 'project: đi tới chỗ quay đầu thì sang nhánh ra bình thường');
  const far = T.project([at(0, 0), at(1000, 0)], at(900, 0), {along: 10, slack: 20});
  ok(near(far.along, 900, 1), 'project: mất tín hiệu lâu rồi hiện ở xa thì vẫn bắt kịp');
}

// match: bám chấm vào tuyến khi ở sát tuyến
{
  const f = (e, n, acc, heading) => ({lat: at(e, n)[0], lon: at(e, n)[1], acc, heading}), m = (fix, max) => T.match(fix, T.project(L, [fix.lat, fix.lon]), L, max);
  const a = m(f(100, 12, 10, 80));
  ok(a.matched && T.distance([a.lat, a.lon], at(100, 0)) < .5 && near(a.heading, 90, .5), 'match: cách tuyến 12 m thì đặt chấm lên đường, mũi tên dọc theo đường');
  ok(!m(f(100, 35, 10)).matched && !m(f(100, 25, 10)).matched, 'match: xa hơn sai số GPS thì giữ nguyên vị trí');
  ok(m(f(100, 25, 20)).matched && !m(f(100, 18, 20), 15).matched, 'match: GPS kém thì nới, đi bộ thì siết');
  ok(near(m(f(100, 5, 10, 270)).heading, 270, .1), 'match: chạy ngược chiều tuyến thì giữ hướng thật');
}

// OffRoute: phải xa liên tục đủ lâu; quay lại gần đường thì xoá
const w = new T.OffRoute(40, 10000);
ok(!w.update(60, 0) && !w.update(60, 9000), 'OffRoute: xa 9 giây chưa báo');
ok(w.update(60, 10000), 'OffRoute: xa đủ 10 giây thì báo');
ok(!w.update(10, 11000) && !w.update(60, 12000) && !w.update(60, 21000), 'OffRoute: về gần đường thì đếm lại từ đầu');
ok(w.update(60, 22000), 'OffRoute: lại xa đủ 10 giây thì báo lại');
ok(!new T.OffRoute().update(NaN, 0), 'OffRoute: khoảng cách không hợp lệ không báo');

console.log(fails ? `\nCÓ ${fails} LỖI` : '\nTẤT CẢ ĐẠT');
process.exit(fails ? 1 : 0);
