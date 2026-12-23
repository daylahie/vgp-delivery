#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Đưa các vị trí sảnh đã sửa trên điện thoại vào data/buildings.csv.

Cách chạy (từ thư mục gốc dự án), với file lấy từ app: Cài đặt → Nâng cao → Sao lưu ra file
    python3 pipeline/06_apply_learned.py giao-vgp-2026-12-23.json          # xem trước, chưa ghi
    python3 pipeline/06_apply_learned.py giao-vgp-2026-12-23.json --write  # ghi vào CSV
Sau đó chạy: sh pipeline/build_all.sh

Ghim tay được ưu tiên; không có thì lấy trung vị các lần bấm "Đã giao xong" (từ 4 lần, các lần cách nhau ít,
và lệch vị trí hiện tại từ 30 m – ít hơn thì chỉ là sai số GPS) – giống app.
"""

import argparse
import importlib.util
import json
import math
import os
import statistics as st

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location("s2", os.path.join(ROOT, "pipeline", "02_build_buildings.py"))
s2 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(s2)

MIN_N, MAX_SPREAD, MIN_MOVE, MAX_MOVE = 4, 15.0, 30.0, 300.0   # giống learnedPos trong app/router.js


def gap(a, b):
    p, q = s2.xy(a), s2.xy(b)
    return math.hypot(p[0] - q[0], p[1] - q[1])


def learned(samples):
    if len(samples) < MIN_N:
        return None
    c = (st.median(s["la"] for s in samples), st.median(s["lo"] for s in samples))
    return c if st.median(gap(c, (s["la"], s["lo"])) for s in samples) <= MAX_SPREAD else None


def main():
    ap = argparse.ArgumentParser(description="Đưa vị trí sảnh đã sửa trên điện thoại vào data/buildings.csv")
    ap.add_argument("file")
    ap.add_argument("--write", action="store_true", help="ghi vào CSV (mặc định chỉ xem trước)")
    a = ap.parse_args()
    with open(a.file, encoding="utf-8") as f:
        o = json.load(f)
    pins, stops, n = o.get("pins", {}), o.get("stops", {}), 0
    rows = s2.read_csv(s2.CSV_PATH)
    for r in rows:
        i = r["id"]
        p = (pins[i]["la"], pins[i]["lo"]) if i in pins else learned(stops.get(i, []))
        if not p:
            continue
        d = gap(p, (float(r["lobby_lat"]), float(r["lobby_lon"])))
        src = "ghim tay" if i in pins else f"{len(stops[i])} lần giao"
        if i not in pins and d < MIN_MOVE:
            continue
        if d > MAX_MOVE:
            print(f"BỎ QUA {i}: dời {d:.0f} m, quá xa ({src})")
            continue
        print(f"{i:8} dời {d:4.0f} m  ({src})")
        r.update(lobby_lat=f"{p[0]:.7f}", lobby_lon=f"{p[1]:.7f}", lobby_src="thu_cong", verified="1")
        if r["note"].startswith("Sảnh ước lượng"):
            r["note"] = ""
        n += 1
    if a.write and n:
        s2.write_csv(s2.CSV_PATH, rows)
    print(f"\n{n} tòa " + ("đã ghi vào data/buildings.csv. Chạy tiếp: sh pipeline/build_all.sh" if a.write
                          else "sẽ đổi. Thêm --write để ghi."))


if __name__ == "__main__":
    main()
