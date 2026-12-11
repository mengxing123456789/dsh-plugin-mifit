#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""按时间窗口倒推，把云端 heart_rate 全历史（1 分钟粒度）拉全。

关键：`get_fitness_data_by_time` **忽略 watermark**，只按 `end_time` 往前给
最近 N 条。所以翻页必须改成「拿完一批就把 end_time 挪到这批最早点之前」。

用法
----
    python scripts\\pull_hr_window.py --days 400
    python scripts\\pull_hr_window.py --days 400 --key spo2
"""

from __future__ import annotations

import argparse
import collections
import datetime as _dt
import json
import os
import statistics as st
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import mihlth as M  # noqa: E402

ROOT = os.path.dirname(HERE)
WORK = os.path.join(ROOT, "athlete", "日志", "导出", "work")


def pull_window(sess, key, days, limit, max_pages, sleep_s, verbose=True, since_ts=None):
    """按 end_time 倒推拉全。返回 {ts: value_dict}。"""
    now = int(time.time())
    floor = now - days * 86400
    end = now
    pts = {}
    pages = 0
    stall = 0
    while pages < max_pages and end > floor:
        p = {"key": key, "start_time": floor, "end_time": end,
             "reverse": True, "limit": limit}
        r = M.api("/app/v1/data/get_fitness_data_by_time", p, sess)
        if not isinstance(r, dict) or r.get("code") not in (0, None):
            if verbose:
                print("  [stop] page %d code=%s" % (pages + 1,
                      r.get("code") if isinstance(r, dict) else "?"))
            break
        res = r.get("result") or {}
        lst = res.get("data_list") or []
        if not lst:
            break
        pages += 1
        batch = []
        for it in lst:
            v = it.get("value")
            if isinstance(v, str):
                try:
                    v = json.loads(v)
                except json.JSONDecodeError:
                    continue
            if not isinstance(v, dict):
                continue
            t = v.get("time") or it.get("time")
            if not t:
                continue
            t = int(t)
            batch.append(t)
            if t not in pts:
                pts[t] = v
        if not batch:
            break
        oldest = min(batch)
        if oldest >= end:
            # 没有前进，避免死循环
            end = oldest - 1
            stall += 1
            if stall > 3:
                break
        else:
            end = oldest - 1
            stall = 0
        if verbose and (pages % 25 == 0 or pages <= 3):
            print("    第 %3d 页 累计 %6d 点，已回溯到 %s"
                  % (pages, len(pts),
                     _dt.datetime.fromtimestamp(end).strftime("%Y-%m-%d %H:%M")))
        if len(lst) < limit:
            # 这一批已经是窗口内的全部
            if oldest <= floor:
                break
        if since_ts and oldest <= int(since_ts):
            # 增量模式：已经接上本地已有的历史，别再往回翻
            if verbose:
                print("    [incremental] 第 %d 页接上本地历史（%s），停"
                      % (pages, _dt.datetime.fromtimestamp(int(since_ts)).strftime("%Y-%m-%d %H:%M")))
            break
        time.sleep(sleep_s)
    return pts, pages


def report(pts):
    if not pts:
        return {}
    ts = sorted(pts)
    days = collections.Counter(_dt.date.fromtimestamp(t).isoformat() for t in ts)
    gaps = [b - a for a, b in zip(ts, ts[1:])]
    gaps = [g for g in gaps if 0 < g < 7200]
    bpm = [pts[t].get("bpm") for t in ts if pts[t].get("bpm")]
    return {
        "n": len(ts), "days": len(days),
        "first": _dt.datetime.fromtimestamp(ts[0]).strftime("%Y-%m-%d %H:%M"),
        "last": _dt.datetime.fromtimestamp(ts[-1]).strftime("%Y-%m-%d %H:%M"),
        "gap_med": st.median(gaps) if gaps else None,
        "gap_p10": sorted(gaps)[max(0, len(gaps) // 10)] if gaps else None,
        "gap_p90": sorted(gaps)[min(len(gaps) - 1, len(gaps) * 9 // 10)] if gaps else None,
        "gap_min": min(gaps) if gaps else None,
        "le_60": round(sum(1 for g in gaps if g <= 60) / len(gaps) * 100, 1) if gaps else 0,
        "le_120": round(sum(1 for g in gaps if g <= 120) / len(gaps) * 100, 1) if gaps else 0,
        "per_day_med": st.median(days.values()) if days else None,
        "per_day_max": days.most_common(1)[0] if days else None,
        "bpm_min": min(bpm) if bpm else None,
        "bpm_med": st.median(bpm) if bpm else None,
        "bpm_max": max(bpm) if bpm else None,
        "top_days": days.most_common(6),
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--key", default="heart_rate")
    ap.add_argument("--days", type=int, default=400)
    ap.add_argument("--limit", type=int, default=300)
    ap.add_argument("--max-pages", type=int, default=3000)
    ap.add_argument("--sleep", type=float, default=0.1)
    ap.add_argument("--out", default="")
    a = ap.parse_args(argv)

    sess = M.load_hlth_session()
    if not sess:
        print("没有云端会话")
        return 2

    print("按窗口倒推拉 %s：%d 天，每页 %d" % (a.key, a.days, a.limit))
    t0 = time.time()
    pts, pages = pull_window(sess, a.key, a.days, a.limit, a.max_pages, a.sleep)
    print("\n完成：%d 页 / %d 点 / %.0f s" % (pages, len(pts), time.time() - t0))

    r = report(pts)
    if not r:
        print("无数据")
        return 1
    print("\n=== %s 采样特征 ===" % a.key)
    print("  覆盖 %d 天：%s → %s" % (r["days"], r["first"], r["last"]))
    print("  间隔 中位 %ss / p10 %ss / p90 %ss / 最小 %ss"
          % (r["gap_med"], r["gap_p10"], r["gap_p90"], r["gap_min"]))
    print("  ≤60s 占 %.1f%%，≤120s 占 %.1f%%" % (r["le_60"], r["le_120"]))
    print("  单日点数 中位 %s，最多 %s" % (r["per_day_med"], r["per_day_max"]))
    if r["bpm_min"]:
        print("  心率 min %d / 中位 %s / max %d" % (r["bpm_min"], r["bpm_med"], r["bpm_max"]))
    print("  点数最多 6 天：%s" % r["top_days"])

    out = a.out or os.path.join(WORK, "cloud_%s_window.json" % a.key)
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"pulled": int(time.time()), "days": a.days, "key": a.key,
                   "report": r, "points": sorted(pts.items())}, fh)
    print("\n[out] %s（%.2f MB）" % (out, os.path.getsize(out) / 1048576))
    return 0


if __name__ == "__main__":
    sys.exit(main())
