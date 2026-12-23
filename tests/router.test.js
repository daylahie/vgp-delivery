// Kiểm thử tìm đường trên máy: node tests/router.test.js
'use strict';
const path = require('path'), fs = require('fs');
const R = require(path.join(__dirname, '..', 'app', 'router.js'));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'LỖI  ') + m); if (!c) fails++; };
const D = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'data', 'data.json'), 'utf8'));
const pts = D.buildings.map(b => [b.lat, b.lon]), n = pts.length;
const kx = Math.cos(10.84 * Math.PI / 180) * 111320, m = (a, b) => Math.hypot((a[0] - b[0]) * 110540, (a[1] - b[1]) * kx);
const len = p => p.slice(1).reduce((s, q, i) => s + m(p[i], q), 0);

const rings = D.map.buildings.map(b => R.decode6(b.g).map(p => [p[0] * 10, p[1] * 10]));   // khối nhà mã hoá độ chính xác 1e-5
const rt = new R.Router(D.modes.moto.graph, rings);
// 1) Khớp ma trận dựng bằng Python (hai cài đặt độc lập)
const sn = pts.map(p => rt.snapStop(p));
let same = 0, tot = 0, worst = 0, pathOk = 0;
for (let i = 0; i < n; i++) {
  const t = rt.tree(sn[i]);
  for (let j = 0; j < n; j++) if (i !== j) {
    const r = rt.reach(t, sn[j]), e = Math.abs(r.d - D.modes.moto.dist[i][j]);
    tot++; if (e <= 3) same++; else worst = Math.max(worst, e);
    if (Math.abs(len(r.path) - r.d) < 3) pathOk++;
  }
}
ok(same >= tot * 0.99, `Xe máy: khớp ma trận Python ${same}/${tot} cặp (lệch ≤ 3 m; lệch lớn nhất ${Math.round(worst)} m)`);
ok(pathOk === tot, `Hình dạng tuyến dài đúng bằng quãng đường khai báo: ${pathOk}/${tot}`);

// 2) Cây ngược = đi xuôi từ từng điểm
{
  const i = 5, back = rt.tree(sn[i], true); let good = 0;
  for (let j = 0; j < n; j++) if (j !== i) if (Math.abs(rt.reach(back, sn[j]).d - rt.reach(rt.tree(sn[j]), sn[i]).d) < 0.01) good++;
  ok(good === n - 1, `Cây ngược cho cùng kết quả với đi xuôi: ${good}/${n - 1}`);
}
// 3) Đường một chiều: không đi ngược, và hướng chạy chọn đúng làn
{
  const e = rt.edges.filter(x => x.one && x.len > 60)[0], u = rt.nodes[e.u], v = rt.nodes[e.v];
  const at = f => [u[0] + (v[0] - u[0]) * f, u[1] + (v[1] - u[1]) * f];
  ok(Math.abs(rt.route(at(.2), at(.8)).d - e.len * .6) < 1, 'Một chiều: xuôi chiều đi thẳng');
  ok(rt.route(at(.8), at(.2)).d > e.len, 'Một chiều: ngược chiều phải đi vòng');
  const brg = (Math.atan2((v[1] - u[1]) * kx, (v[0] - u[0]) * 110540) * 180 / Math.PI + 360) % 360;
  ok(rt.snap(at(.5), brg).e === e, 'Gắn đúng làn khi chạy xuôi chiều');
}
// 4) moveStops chỉ đổi hàng/cột của tòa được sửa
{
  const mode = {dist: D.modes.moto.dist.map(r => r.slice()), path: D.modes.moto.path.map(r => r.slice())}, i = 10, p2 = pts.slice();
  p2[i] = [pts[i][0] + 0.0003, pts[i][1]];
  R.moveStops(rt, mode, p2, [i]);
  let other = 0; for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (a !== i && b !== i && mode.dist[a][b] !== D.modes.moto.dist[a][b]) other++;
  ok(other === 0 && Array.isArray(mode.path[i][0]) && mode.dist[i][0] > 0, 'moveStops: chỉ hàng và cột của tòa đó thay đổi');
}
// 5) Học vị trí
{
  const c = [10.8411, 106.8374], s = (dn, de) => ({la: c[0] + dn / 110540, lo: c[1] + de / kx});
  const far = [c[0] + 60 / 110540, c[1]], near = [c[0] + 18 / 110540, c[1]];
  ok(R.learnedPos([s(0, 0), s(3, 3), s(1, 1)], far) === null, 'learnedPos: chưa đủ 4 mẫu thì chưa dùng');
  ok(R.learnedPos([s(2, 0), s(-2, 1), s(0, -2), s(1, 1)], near) === null, 'learnedPos: lệch 18 m (cỡ sai số GPS) thì giữ vị trí gốc');
  const p = R.learnedPos([s(2, 0), s(-2, 1), s(0, -2), s(120, 90)], far);
  ok(p && m(p, c) < 6, 'learnedPos: một mẫu bấm nhầm ở xa không kéo lệch kết quả');
  ok(R.learnedPos([s(0, 0), s(80, 0), s(0, 80), s(-80, 0), s(0, -80)], far) === null, 'learnedPos: mẫu tản mát thì không dùng');
}
const t0 = Date.now(); for (let k = 0; k < 20; k++) rt.tree(rt.snap(pts[k]));
console.log(`     Một lần tìm đường: ${((Date.now() - t0) / 20).toFixed(1)} ms trên máy này`);
console.log(fails ? `\nCÓ ${fails} LỖI` : '\nTẤT CẢ ĐẠT');
process.exit(fails ? 1 : 0);
