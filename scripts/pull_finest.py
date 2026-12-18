#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把云端能拿到的「最细」数据全量落成 CSV：
  1. heart_rate         —— 1 分钟粒度全历史（按窗口倒推）
  2. resting_heart_rate —— 每日静息心率
  3. sleep              —— 每晚 + 每个 segment_details（含分段心率/血氧）
  4. spo2 / stress      —— 10 分钟粒度
  5. steps / calories / intensity —— 1 分钟粒度（数据量大，默认只拉 90 天）
  6. vo2_max / training_load / vitality / valid_stand —— 每日粒度全历史

用法
----
    python scripts\\pull_finest.py --all
    python scripts\\pull_finest.py --only sleep --days 400
    python scripts\\pull_finest.py --only steps --days 90
    python scripts\\pull_finest.py --extra          # 只补第 5、6 类（steps/calories/...）
"""

from __future__ import annotations

import argparse
import collections
import csv
import datetime as _dt
import io
import json
import os
import statistics as st
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
# 插件自带布局：mihlth.py 在 ../service/；数据根布局：同目录。
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "service"))

import mihlth as M  # noqa: E402
from pull_hr_window import pull_window, report  # noqa: E402


def _export_dir() -> str:
    env = os.environ.get("MIFIT_EXPORT")
    if env:
        return env
    home = os.environ.get("MIFIT_HOME")
    if home:
        return os.path.join(home, "athlete", "日志", "导出")
    return os.path.join(os.getcwd(), "athlete", "日志", "导出")


EXPORT = _export_dir()
OUT = os.path.join(EXPORT, "cloud_finest")
WORK = os.path.join(EXPORT, "work")

# 1 分钟粒度的 key：全量 400 天会有几十万行，默认只拉 90 天
MINUTE_KEYS = ("steps", "calories", "intensity")
# 每日粒度的 key：数据量小，拉全历史
DAILY_KEYS = ("vo2_max", "training_load", "vitality", "valid_stand")
# 云端全部 13 个可用 key（其余 67 个服务端返回空数组）
ALL_KEYS = ("heart_rate", "resting_heart_rate", "sleep", "spo2", "stress",
            "single_heart_rate") + MINUTE_KEYS + DAILY_KEYS


def ensure(d):
    if not os.path.isdir(d):
        os.makedirs(d)


def ts2s(t):
    try:
        return _dt.datetime.fromtimestamp(int(t)).strftime("%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError, OSError):
        return ""


def write_csv(path, header, rows):
    ensure(os.path.dirname(path))
    with io.open(path, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        w.writerows(rows)
    return len(rows)


def merge_rows(path, rows, key_idx):
    """把新拉到的窗口与已有 CSV 合并（按 key 去重，新值覆盖旧值）。

    2026-12-11 修：do_sleep 以前直接整文件覆盖——用 --days 30 增量拉一次，
    会把 400 天的睡眠历史截成 30 天（实测 530 晚 → 61 晚）。这里按
    (night, bedtime, wake) / (night, start, end) 合并，窗口外的旧行原样保留。
    """
    if not os.path.exists(path):
        return sorted(rows, key=lambda r: (str(r[0]) if r else "", str(r[1]) if len(r) > 1 else ""))
    try:
        with io.open(path, "r", encoding="utf-8-sig", newline="") as fh:
            old = list(csv.reader(fh))[1:]
    except Exception:
        return rows

    def k(r):
        return tuple(str(r[i]) if i < len(r) else "" for i in key_idx)

    fresh = {k(r) for r in rows}
    kept = [r for r in old if k(r) not in fresh]
    out = kept + rows
    out.sort(key=lambda r: (str(r[0]) if r else "", str(r[1]) if len(r) > 1 else ""))
    return out


# ---------------- 1. 心率 1 分钟 ----------------
def read_hr_csv(path):
    """读已有 CSV，返回 {ts: [time, ts, bpm, type]}。"""
    out = {}
    if not os.path.exists(path):
        return out
    try:
        with io.open(path, encoding="utf-8-sig", newline="") as fh:
            rd = csv.reader(fh)
            next(rd, None)
            for row in rd:
                if len(row) >= 4 and row[1].isdigit():
                    out[int(row[1])] = row
    except (OSError, ValueError):
        return out
    return out


def do_hr(sess, days, sleep_s, incremental=False):
    print("\n=== heart_rate（1 分钟）===")
    p = os.path.join(OUT, "heart_rate_1min.csv")
    old = read_hr_csv(p) if incremental else {}
    since = max(old) - 3600 if old else None   # 留 1 小时重叠，补上间断
    if since:
        print("  增量模式：本地已有 %d 点，最新 %s，只补之后的"
              % (len(old), ts2s(since)))
    pts, pages = pull_window(sess, "heart_rate", days, 300, 4000, sleep_s, since_ts=since)
    merged = dict(old)
    for t, v in sorted(pts.items()):
        merged[t] = [ts2s(t), str(int(t)), "" if v.get("bpm") is None else str(int(v.get("bpm"))),
                     v.get("type", "") or ""]
    rows = [merged[t] for t in sorted(merged)]
    n = write_csv(p, ["time", "ts", "bpm", "type"], rows)
    r = report(pts)
    print("  %d 行 → %s%s" % (n, p, "（含本地合并）" if old else ""))
    print("  本次新增 %d 点；全量覆盖 %d 天 %s → %s，间隔中位 %ss，≤60s 占 %.1f%%"
          % (len(pts), r["days"], r["first"], r["last"], r["gap_med"], r["le_60"]))
    return {"n": n, "report": r}


# ---------------- 2. 静息心率 ----------------
def do_rhr(sess, days, sleep_s):
    print("\n=== resting_heart_rate（每日）===")
    pts, pages = pull_window(sess, "resting_heart_rate", days, 300, 400, sleep_s)
    rows = []
    for t, v in sorted(pts.items()):
        bpm = v.get("bpm")
        dt = v.get("date_time") or t
        rows.append([ts2s(dt)[:10], ts2s(dt), bpm])
    p = os.path.join(OUT, "resting_heart_rate.csv")
    rows = merge_rows(p, rows, (1,))
    # 合并后历史行是 CSV 读回来的字符串，新行是 int —— 混在一起 min() 会抛
    # TypeError: '<' not supported between 'int' and 'str'（2026-12-18 实测）。
    # 统一成 int 再写、再统计，保证文件里不会出现两种类型。
    norm = []
    for r in rows:
        try:
            r = [r[0], r[1], int(float(r[2]))]
        except (TypeError, ValueError, IndexError):
            r = [r[0] if r else "", r[1] if len(r) > 1 else "", None]
        norm.append(r)
    rows = norm
    n = write_csv(p, ["date", "time", "bpm"], rows)
    vals = [r[2] for r in rows if isinstance(r[2], (int, float))]
    print("  %d 行 → %s" % (n, p))
    if vals:
        print("  %d 天，min %d / 中位 %s / max %d"
              % (len(vals), min(vals), st.median(vals), max(vals)))
    return {"n": n, "days": len(vals)}


# ---------------- 3. 睡眠（含 segment_details） ----------------
def do_sleep(sess, days, sleep_s):
    print("\n=== sleep（每晚 + 分期 items）===")
    pts, pages = pull_window(sess, "sleep", days, 300, 600, sleep_s)
    nights, segs = [], []
    STATE = {1: "清醒?", 2: "深睡", 3: "浅睡", 4: "REM", 5: "清醒"}
    for t, v in sorted(pts.items()):
        bt = v.get("bedtime") or v.get("device_bedtime")
        wt = v.get("device_wake_up_time") or v.get("wake_up_time")
        night = ts2s(wt)[:10] if wt else ts2s(t)[:10]
        items = v.get("items") or []
        nights.append([
            night, ts2s(bt), ts2s(wt),
            v.get("sleep_deep_duration"), v.get("sleep_light_duration"),
            v.get("sleep_rem_duration"), v.get("sleep_awake_duration"),
            v.get("duration"), v.get("avg_hr"), v.get("min_hr"), v.get("max_hr"),
            v.get("avg_spo2"), v.get("min_spo2"), v.get("max_spo2"),
            v.get("awake_count"), len(items),
            "" if not v.get("is_uncomplete") else "uncomplete",
        ])
        for s in items:
            sb, se = s.get("start_time"), s.get("end_time")
            try:
                secs = int(se) - int(sb)
            except (TypeError, ValueError):
                secs = None
            segs.append([
                night, ts2s(sb), ts2s(se), secs,
                s.get("state"), STATE.get(s.get("state"), "?"),
            ])
    p1 = os.path.join(OUT, "sleep_nights_cloud.csv")
    nights_all = merge_rows(p1, nights, (0, 1, 2))
    n1 = write_csv(p1, ["night", "bedtime", "wake", "deep_min", "light_min",
                        "rem_min", "awake_min", "duration_min", "avg_hr",
                        "min_hr", "max_hr", "avg_spo2", "min_spo2", "max_spo2",
                        "awake_count", "stage_count", "flag"], nights_all)
    p2 = os.path.join(OUT, "sleep_stages_cloud.csv")
    segs_all = merge_rows(p2, segs, (0, 1, 2))
    n2 = write_csv(p2, ["night", "start", "end", "seconds", "state_code",
                        "state"], segs_all)
    print("  每晚 %d 行（本次 %d + 历史 %d）→ %s" % (n1, len(nights), n1 - len(nights), p1))
    print("  分期 %d 行（本次 %d + 历史 %d）→ %s" % (n2, len(segs), n2 - len(segs), p2))
    staged = sum(1 for r in nights_all if len(r) > 15 and r[15])
    print("  带分期 %d 晚 / 共 %d 条" % (staged, n1))
    return {"nights": n1, "stages": n2, "staged_nights": staged}


# ---------------- 4. 血氧 / 压力 / 步数 / 卡路里 / 强度 ----------------
def do_key(sess, key, days, sleep_s):
    print("\n=== %s ===" % key)
    pts, pages = pull_window(sess, key, days, 300, 4000, sleep_s)
    rows = []
    for t, v in sorted(pts.items()):
        val = v.get(key) if key in v else None
        if val is None:
            for k in ("spo2", "stress", "value", "bpm", "steps", "calories",
                      "intensity", "vo2_max", "training_load", "vitality"):
                if k in v:
                    val = v[k]
                    break
        # steps 的 value 是 dict：{time, steps, distance, calories}
        if isinstance(val, dict):
            val = val.get("steps") or val.get("calories") or val.get("value")
        # valid_stand 的 value 是 {start_time, end_time}：记时长分钟
        if isinstance(val, dict):
            val = None
        extra = ""
        if isinstance(v, dict):
            if "distance" in v:
                extra = v.get("distance")
            elif "end_time" in v and "start_time" in v:
                try:
                    extra = round((int(v["end_time"]) - int(v["start_time"])) / 60)
                except (TypeError, ValueError):
                    extra = ""
        rows.append([ts2s(t), int(t), val, extra])
    p = os.path.join(OUT, "%s.csv" % key)
    rows = merge_rows(p, rows, (0,))
    n = write_csv(p, ["time", "ts", "value", "extra"], rows)
    vals = [r[2] for r in rows if isinstance(r[2], (int, float))]
    print("  %d 行 → %s" % (n, p))
    if vals:
        print("  min %s / 中位 %s / max %s" % (min(vals), st.median(vals), max(vals)))
    return {"n": n}


# ---------------- 5. 每日粒度的 key（VO2max / 负荷 / 活力 / 站立） ----------------
def do_daily(sess, key, days, sleep_s):
    print("\n=== %s（每日）===" % key)
    pts, pages = pull_window(sess, key, days, 300, 400, sleep_s)
    rows = []
    for t, v in sorted(pts.items()):
        if key in v:
            val = v[key]
        elif "value" in v:
            val = v["value"]
        else:
            val = None
        if isinstance(val, dict):
            val = val.get(key) or val.get("value")
        # training_load 的 value 是 {current_day_train_load, current_train_load_level, wtl_sum}
        lvl = v.get("current_train_load_level") if isinstance(v, dict) else ""
        if isinstance(val, dict):
            lvl = val.get("current_train_load_level", lvl)
            val = val.get("current_day_train_load", val)
        if lvl is None:
            lvl = ""
        rows.append([ts2s(t)[:10], ts2s(t), val, lvl])
    p = os.path.join(OUT, "%s.csv" % key)
    rows = merge_rows(p, rows, (1,))
    n = write_csv(p, ["date", "time", "value", "level"], rows)
    vals = [r[2] for r in rows if isinstance(r[2], (int, float))]
    print("  %d 行 → %s" % (n, p))
    if vals:
        print("  min %s / 中位 %s / max %s" % (min(vals), st.median(vals), max(vals)))
    return {"n": n}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--extra", action="store_true",
                    help="只补 steps/calories/intensity + vo2_max/training_load/vitality/valid_stand")
    ap.add_argument("--only", default="")
    ap.add_argument("--days", type=int, default=400)
    ap.add_argument("--minute-days", type=int, default=90,
                    help="steps/calories/intensity 的拉取天数（1 分钟粒度，量大）")
    ap.add_argument("--sleep", type=float, default=0.06)
    ap.add_argument("--incremental", action="store_true",
                    help="心率增量：读已有 CSV 的最新时间，只补之后的（几秒级）")

    a = ap.parse_args(argv)

    sess = M.load_hlth_session()
    if not sess:
        print("没有云端会话")
        return 2

    ensure(OUT)
    result = {}
    if a.only:
        todo = [k.strip() for k in a.only.split(",") if k.strip()]
    elif a.extra:
        todo = list(MINUTE_KEYS) + list(DAILY_KEYS)
    elif a.all:
        todo = list(ALL_KEYS)
    else:
        todo = ["heart_rate"]

    for k in todo:
        if k == "heart_rate":
            result[k] = do_hr(sess, a.days, a.sleep, a.incremental)
        elif k == "resting_heart_rate":
            result[k] = do_rhr(sess, a.days, a.sleep)
        elif k == "sleep":
            result[k] = do_sleep(sess, a.days, a.sleep)
        elif k in DAILY_KEYS:
            result[k] = do_daily(sess, k, a.days, a.sleep)
        else:
            d = a.minute_days if (k in MINUTE_KEYS or k in ("spo2", "stress")) else a.days
            result[k] = do_key(sess, k, d, a.sleep)

    p = os.path.join(OUT, "_summary.json")
    old = {}
    if os.path.exists(p):
        try:
            with io.open(p, encoding="utf-8") as fh:
                old = json.load(fh).get("result") or {}
        except (OSError, ValueError):
            old = {}
    old.update(result)
    with io.open(p, "w", encoding="utf-8") as fh:
        json.dump({"pulled": int(time.time()), "days": a.days, "result": old},
                  fh, ensure_ascii=False, indent=2)
    print("\n[summary] " + p)
    return 0


if __name__ == "__main__":
    sys.exit(main())
