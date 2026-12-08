#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小米运动健康「日汇总」全量拉取 + 标准化 + 基线统计

日汇总是云端真正的历史数据源：按 watermark 递增翻页可拿到 2025-06 至今的
steps / calories / valid_stand / heart_rate / intensity / spo2 / sleep / stress。

用法：
    python -X utf8 mifit_health.py --pull          # 拉全量并落盘
    python -X utf8 mifit_health.py --stats         # 只重算统计（用已落盘 json）
    python -X utf8 mifit_health.py --pull --refresh

产物：
    athlete/日志/导出/cloud_raw/daily_all.json
    athlete/日志/导出/cloud/daily_sleep.csv
    athlete/日志/导出/cloud/daily_hr.csv
    athlete/日志/导出/cloud/daily_steps.csv ...
    athlete/健康基线-YYYY-MM-DD.md
"""
from __future__ import annotations

import argparse
import json
import os
import statistics as st
import sys
import time
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mihlth as M  # noqa: E402

# 数据根目录：插件拉起时注入 MIFIT_HOME；单独跑时用当前目录。
HOMEDIR = os.environ.get("MIFIT_HOME") or os.getcwd()

TZ = timezone(timedelta(hours=8))
OUT = os.path.join(HOMEDIR, "athlete", "日志", "导出")
RAW = os.path.join(OUT, "cloud_raw", "daily_all.json")
CSVDIR = os.path.join(OUT, "cloud")


def log(m: str) -> None:
    print(m, flush=True)


def d(sec) -> str:
    return datetime.fromtimestamp(int(sec), TZ).strftime("%Y-%m-%d")


def hm(sec) -> str:
    """时间点 → HH:MM（睡眠作息列用；d() 只有日期，切片会得到空串）。"""
    if not sec:
        return ""
    return datetime.fromtimestamp(int(sec), TZ).strftime("%H:%M")


def pull(sess, max_pages: int = 300) -> list:
    """拉日汇总。增量：以已有 daily_all.json 打底，反向翻页翻到没有新行就停。

    已有行不删：翻到的页会就地覆盖（接住上游对最近几天的修正），
    没翻到的历史原样保留。所以 3128 条不会因为增量变成 3120 条。
    """
    rows: dict[tuple, dict] = {}
    seeded = 0
    try:
        with open(RAW, "r", encoding="utf-8") as f:
            old = json.load(f) or []
        if isinstance(old, list):
            for it in old:
                if not isinstance(it, dict):
                    continue
                k = (it.get("key"), it.get("time"))
                if not k[0] or k[1] is None:
                    continue
                rows[k] = it
                seeded += 1
    except Exception:
        seeded = 0
    if seeded:
        log("[pull] 增量：本地已有 %d 条，只补新数据" % seeded)

    wm = 0
    pages = 0
    stale = 0
    while pages < max_pages:
        r = M.api("/app/v1/data/get_aggregated_fitness_data_by_watermark",
                 {"tag": "daily_report", "watermark": wm, "limit": 50, "reverse": True}, sess)
        if r.get("code") != 0:
            log("[pull] code=%s %s" % (r.get("code"), r.get("message")))
            break
        res = r.get("result") or {}
        lst = res.get("data_list") or []
        pages += 1
        new = 0
        mx = wm
        for it in lst:
            k = (it.get("key"), it.get("time"))
            if k not in rows:
                new += 1
            rows[k] = it          # 已有行就地覆盖：接住上游对最近数据的修正
            w = it.get("watermark") or 0
            if isinstance(w, int) and w > mx:
                mx = w
        if seeded and new == 0:
            log("[pull] 增量命中：这一页全是已有数据，停止翻页（pages=%d）" % pages)
            break
        if new == 0 or mx == wm:
            stale += 1
            wm = mx if mx != wm else wm + 1
            if stale >= 3:
                break
        else:
            stale = 0
            wm = mx
        if pages % 10 == 0:
            log("[pull] pages=%d rows=%d wm=%s" % (pages, len(rows), wm))
        if not res.get("has_more") and new == 0:
            break
    if seeded:
        log("[pull] 本次新增 %d 条，合计 %d 条" % (len(rows) - seeded, len(rows)))
    return list(rows.values())


def val(it) -> dict:
    v = it.get("value")
    if isinstance(v, str):
        try:
            return json.loads(v)
        except Exception:
            return {}
    return v or {}


def by_key(rows, key):
    out = {}
    for it in rows:
        if it.get("key") != key:
            continue
        ts = int(it.get("time") or 0)
        day = d(ts)
        v = val(it)
        # 同一天多条（不同 sid）→ 合并：睡眠取总时长最长，其它取均值
        prev = out.get(day)
        if prev is None:
            out[day] = v
        else:
            for k2, v2 in v.items():
                if isinstance(v2, (int, float)):
                    if key == "sleep":
                        prev[k2] = max(prev.get(k2, 0) or 0, v2)
                    else:
                        prev[k2] = v2
    return out


def wcsv(path, header, rows):
    # 与 activities.csv 统一：UTF-8 带 BOM，Excel 打开中文不乱码
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        f.write(",".join(header) + "\n")
        for r in rows:
            f.write(",".join("" if x is None else str(x) for x in r) + "\n")


def sleep_rows(sl: dict):
    rows = []
    for day in sorted(sl):
        v = sl[day]
        segs = v.get("segment_details") or []
        main = None
        for s in segs:
            if main is None or (s.get("duration") or 0) > (main.get("duration") or 0):
                main = s
        bt = (main or {}).get("bedtime") or 0
        wt = (main or {}).get("wake_up_time") or 0
        dur = (main or {}).get("duration") or v.get("total_duration") or 0
        rows.append([
            day,
            hm(bt),
            hm(wt),
            round(float(dur) / 60.0, 2),
            round(float(v.get("sleep_deep_duration") or 0) / 60.0, 1),
            round(float(v.get("sleep_light_duration") or 0) / 60.0, 1),
            round(float(v.get("sleep_rem_duration") or 0) / 60.0, 1),
            round(float(v.get("sleep_awake_duration") or 0) / 60.0, 1),
            v.get("sleep_score", ""),
            v.get("avg_hr", ""), v.get("min_hr", ""), v.get("avg_spo2", ""),
        ])
    return rows


def hr_rows(h: dict):
    rows = []
    for day in sorted(h):
        v = h[day]
        rows.append([
            day, v.get("avg_hr", ""), v.get("avg_rhr", ""), v.get("latest_hr", ""),
            v.get("fat_burning_hr_zone_duration", ""), v.get("aerobic_hr_zone_duration", ""),
            v.get("anaerobic_hr_zone_duration", ""), v.get("extreme_hr_zone_duration", ""),
            v.get("abnormal_hr_count", ""),
        ])
    return rows


def simple_rows(dd: dict, fields):
    rows = []
    for day in sorted(dd):
        v = dd[day]
        rows.append([day] + [v.get(f, "") for f in fields])
    return rows


def mean(vals):
    vals = [v for v in vals if isinstance(v, (int, float))]
    return (sum(vals) / len(vals)) if vals else None


def window(days: list, n: int) -> list:
    return days[-n:] if n < len(days) else days


def section_stats(rows, col, label, unit="", n_list=(7, 28, 90)):
    """rows: [[day, ...]]; col 索引。"""
    out = []
    for n in n_list:
        sub = rows[-n:]
        vals = []
        for r in sub:
            s = str(r[col])
            if s in ("", "None"):
                continue
            try:
                vals.append(float(s))
            except ValueError:
                continue
        if vals:
            out.append((label, n, mean(vals), min(vals), max(vals), len(vals)))
    return out


def err_text(e) -> str:
    if isinstance(e, FileNotFoundError):
        return "文件不存在：%s" % getattr(e, "filename", "")
    if isinstance(e, PermissionError):
        return "文件被占用或无权限：%s" % getattr(e, "filename", "")
    return str(e).strip()[:300] or type(e).__name__


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pull", action="store_true")
    ap.add_argument("--stats", action="store_true")
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args()

    try:
        if args.pull:
            sess = M.load_hlth_session(refresh=args.refresh)
            rows = pull(sess)
            if not rows:
                raise RuntimeError("云端返回 0 条日汇总；为保护已有数据，未覆盖 %s" % RAW)
            os.makedirs(os.path.dirname(RAW), exist_ok=True)
            tmp = RAW + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(rows, f, ensure_ascii=False, indent=1)
            os.replace(tmp, RAW)
            log("[pull] rows=%d → %s" % (len(rows), RAW))
        else:
            if not os.path.exists(RAW):
                raise RuntimeError(
                    "还没有日汇总文件：%s；先跑 python -X utf8 mifit_health.py --pull" % RAW)
            with open(RAW, "r", encoding="utf-8") as f:
                rows = json.load(f)
            if not isinstance(rows, list):
                raise RuntimeError("日汇总文件格式不对（顶层不是数组）：%s" % RAW)
    except Exception as e:  # noqa: BLE001
        sys.stderr.write("[err] 日汇总失败：%s\n" % err_text(e))
        sys.stderr.write("[next] token 过期先 POST /cloud/refresh；网络问题重试 --pull；"
                         "已有 CSV/MD 不会被这次失败覆盖。\n")
        return 2

    sl = by_key(rows, "sleep")
    hr = by_key(rows, "heart_rate")
    stp = by_key(rows, "steps")
    cal = by_key(rows, "calories")
    spo2 = by_key(rows, "spo2")
    stress = by_key(rows, "stress")
    inten = by_key(rows, "intensity")
    stand = by_key(rows, "valid_stand")

    s_rows = sleep_rows(sl)
    h_rows = hr_rows(hr)
    p_rows = simple_rows(stp, ["steps", "distance", "calories"])
    c_rows = simple_rows(cal, ["calories"])
    o_rows = simple_rows(spo2, ["avg_spo2", "min_spo2", "max_spo2"])
    st_rows = simple_rows(stress, ["avg_stress", "max_stress"])
    i_rows = simple_rows(inten, ["intensity", "total_intensity"])
    v_rows = simple_rows(stand, ["count"])

    os.makedirs(CSVDIR, exist_ok=True)
    wcsv(os.path.join(CSVDIR, "daily_sleep.csv"),
         ["date", "bedtime", "wake", "duration_h", "deep_h", "light_h", "rem_h", "awake_h",
          "score", "avg_hr", "min_hr", "avg_spo2"], s_rows)
    wcsv(os.path.join(CSVDIR, "daily_hr.csv"),
         ["date", "avg_hr", "avg_rhr", "latest_hr", "fat_burn_min", "aerobic_min",
          "anaerobic_min", "extreme_min", "abnormal_cnt"], h_rows)
    wcsv(os.path.join(CSVDIR, "daily_steps.csv"), ["date", "steps", "distance_m", "calories"], p_rows)
    wcsv(os.path.join(CSVDIR, "daily_calories.csv"), ["date", "calories"], c_rows)
    wcsv(os.path.join(CSVDIR, "daily_spo2.csv"), ["date", "avg", "min", "max"], o_rows)
    wcsv(os.path.join(CSVDIR, "daily_stress.csv"), ["date", "avg", "max"], st_rows)
    wcsv(os.path.join(CSVDIR, "daily_intensity.csv"), ["date", "intensity", "total"], i_rows)
    wcsv(os.path.join(CSVDIR, "daily_valid_stand.csv"), ["date", "count"], v_rows)

    log("[csv] sleep=%d hr=%d steps=%d spo2=%d stress=%d intensity=%d stand=%d"
        % (len(s_rows), len(h_rows), len(p_rows), len(o_rows), len(st_rows), len(i_rows), len(v_rows)))

    # ---- 基线统计 ----
    L = []
    L.append("# 健康基线（小米运动健康云端日汇总）")
    L.append("")
    L.append("生成：%s　数据源：`hlth.io.mi.com` 日汇总（by_watermark 全量翻页）" % datetime.now(TZ).strftime("%Y-%m-%d %H:%M"))
    L.append("")
    L.append("| 指标 | 天数 | 起 | 止 |")
    L.append("| --- | --- | --- | --- |")
    for name, rs in (("睡眠", s_rows), ("心率", h_rows), ("步数", p_rows), ("血氧", o_rows),
                     ("压力", st_rows), ("强度", i_rows), ("站立", v_rows)):
        if rs:
            L.append("| %s | %d | %s | %s |" % (name, len(rs), rs[0][0], rs[-1][0]))
    L.append("")

    def block(title, rs, col, unit, n_list=(7, 28, 90)):
        stats = section_stats(rs, col, title, n_list=n_list)
        if not stats:
            return
        L.append("## %s" % title)
        L.append("")
        L.append("| 窗口 | 均值 | 最低 | 最高 | 样本 |")
        L.append("| --- | --- | --- | --- | --- |")
        for _, n, m, lo, hi, c in stats:
            L.append("| 近 %d 天 | %.1f%s | %.1f | %.1f | %d |" % (n, m, unit, lo, hi, c))
        L.append("")

    block("静息心率（avg_rhr, bpm）", h_rows, 2, " bpm")
    block("睡眠时长（h）", s_rows, 3, " h")
    block("睡眠评分", s_rows, 8, "")
    block("日均步数", p_rows, 1, " 步")
    block("日均压力", st_rows, 1, "")

    # 最近 14 天明细
    L.append("## 最近 14 天（睡眠 / 静息心率 / 步数）")
    L.append("")
    L.append("| 日期 | 睡眠h | 深睡h | REM h | 评分 | 静息HR | 日均HR | 步数 |")
    L.append("| --- | --- | --- | --- | --- | --- | --- | --- |")
    hd = {r[0]: r for r in h_rows}
    pd = {r[0]: r for r in p_rows}
    for r in s_rows[-14:]:
        h2 = hd.get(r[0], [])
        p2 = pd.get(r[0], [])
        L.append("| %s | %s | %s | %s | %s | %s | %s | %s |" % (
            r[0], r[3], r[4], r[6], r[8],
            h2[2] if len(h2) > 2 else "", h2[1] if len(h2) > 1 else "",
            p2[1] if len(p2) > 1 else ""))

    # 简单判读
    L.append("")
    L.append("## 判读要点")
    L.append("")
    rhr7 = [float(r[2]) for r in h_rows[-7:] if str(r[2]) not in ("", "None")]
    rhr28 = [float(r[2]) for r in h_rows[-28:] if str(r[2]) not in ("", "None")]
    sl7 = [float(r[3]) for r in s_rows[-7:] if str(r[3]) not in ("", "None")]
    sl28 = [float(r[3]) for r in s_rows[-28:] if str(r[3]) not in ("", "None")]
    if rhr7 and rhr28:
        L.append("- 静息心率：近 7 天 %.1f，近 28 天 %.1f，差 %+.1f bpm（>+3 需警惕）。"
                 % (mean(rhr7), mean(rhr28), mean(rhr7) - mean(rhr28)))
    if sl7 and sl28:
        L.append("- 睡眠：近 7 天 %.2f h，近 28 天 %.2f h（<7h 为恢复不足区）。" % (mean(sl7), mean(sl28)))
    L.append("- 口径：日汇总取当天设备合并值；睡眠时长取最长段落（segment_details）的 duration。")

    txt = "\n".join(L) + "\n"
    out_md = os.path.join(HOMEDIR, "athlete", "健康基线-%s.md" % datetime.now(TZ).strftime("%Y-%m-%d"))
    with open(out_md, "w", encoding="utf-8") as f:
        f.write(txt)
    log("[md] %s" % out_md)
    print(txt[:2600])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())