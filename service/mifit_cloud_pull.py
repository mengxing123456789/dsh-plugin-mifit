#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小米运动健康云端全量拉取（心率 / 静息心率 / 睡眠 / 步数 / 血氧 / 压力 / 卡路里）

依赖同目录 mihlth.py（签名 + 调接口）。协议见 scripts/README.md「路线 I」。

用法：
    python -X utf8 mifit_cloud_pull.py                 # 默认近 400 天，全部 key
    python -X utf8 mifit_cloud_pull.py --days 400
    python -X utf8 mifit_cloud_pull.py --keys sleep,resting_heart_rate
    python -X utf8 mifit_cloud_pull.py --refresh       # 先续票（passToken 免扫码）

产物（都在 athlete/日志/导出/ 下）：
    cloud_raw/<key>.json          原始 data_list（去重后）
    cloud/<key>.csv               归一化 CSV
    cloud/_summary.json           各 key 条数 / 时间范围
    cloud/_health.md              人读汇总（静息心率、睡眠、步数按日）
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mihlth as M  # noqa: E402

# 数据根目录：插件拉起时注入 MIFIT_HOME；单独跑时用当前目录。
HOMEDIR = os.environ.get("MIFIT_HOME") or os.getcwd()

BASE = M.BASE
PATH_RAW = "/app/v1/data/get_fitness_data_by_time"
PATH_DAILY = "/app/v1/data/get_aggregated_fitness_data_by_time"

ALL_KEYS = [
    "heart_rate",
    "resting_heart_rate",
    "single_heart_rate",
    "sleep",
    "steps",
    "calories",
    "spo2",
    "stress",
    "abnormal_heart_beat",
]

TZ = timezone(timedelta(hours=8))


def log(msg: str) -> None:
    print(msg, flush=True)


def _ts(sec: int) -> str:
    return datetime.fromtimestamp(sec, TZ).strftime("%Y-%m-%d %H:%M:%S")


def _d(sec: int) -> str:
    return datetime.fromtimestamp(sec, TZ).strftime("%Y-%m-%d")


def pull_key(sess, key: str, start: int, end: int, page_limit: int = 200) -> tuple[list, dict]:
    """按 key 全量翻页。返回 (items, meta)。"""
    items: dict[str, dict] = {}
    watermark = None
    pages = 0
    raw_shape = None
    while pages < page_limit:
        data = {"key": key, "start_time": start, "end_time": end, "reverse": True}
        if watermark:
            data["watermark"] = watermark
        resp = M.api(PATH_RAW, data, sess)
        code = resp.get("code")
        if code != 0:
            return list(items.values()), {"error": resp.get("message"), "code": code, "pages": pages}
        res = resp.get("result") or {}
        lst = res.get("data_list") or []
        if pages == 0 and lst:
            raw_shape = sorted(lst[0].keys())
        for it in lst:
            # 去重键：sid + time + value
            k = "%s|%s|%s" % (it.get("sid"), it.get("time"), it.get("value"))
            items[k] = it
        pages += 1
        if not res.get("has_more"):
            break
        nk = res.get("next_key")
        if not nk or nk == watermark:
            break
        watermark = nk
    return list(items.values()), {"pages": pages, "shape": raw_shape}


def norm_value(it: dict) -> dict:
    v = it.get("value")
    if isinstance(v, str):
        try:
            return json.loads(v)
        except Exception:
            return {}
    return v or {}


def write_csv(path: str, header: list[str], rows: list[list]) -> None:
    # 与 activities.csv 统一：UTF-8 带 BOM，Excel 打开中文不乱码
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        f.write(",".join(header) + "\n")
        for r in rows:
            f.write(",".join("" if x is None else str(x) for x in r) + "\n")


def build_rows(key: str, items: list) -> tuple[list[str], list[list]]:
    items = sorted(items, key=lambda x: x.get("time") or 0)
    if key in ("heart_rate", "single_heart_rate"):
        hdr = ["time", "date", "clock", "bpm", "type", "sid"]
        rows = []
        for it in items:
            v = norm_value(it)
            t = int(v.get("time") or it.get("time") or 0)
            rows.append([t, _d(t), _ts(t)[11:], v.get("bpm"), v.get("type", ""), it.get("sid", "")])
        return hdr, rows

    if key == "resting_heart_rate":
        hdr = ["date", "bpm", "ts", "sid"]
        rows = [[_d(int(norm_value(it).get("date_time") or it.get("time") or 0)),
                 norm_value(it).get("bpm"),
                 int(norm_value(it).get("date_time") or it.get("time") or 0),
                 it.get("sid", "")] for it in items]
        return hdr, rows

    if key == "sleep":
        hdr = ["date_wake", "bedtime", "wake", "clock_in", "clock_out", "duration_min",
               "deep_min", "light_min", "rem_min", "awake_min", "sid"]
        rows = []
        for it in items:
            v = norm_value(it)
            bt = int(v.get("bedtime") or 0)
            wt = int(v.get("device_wake_up_time") or v.get("wake_up_time") or v.get("time") or it.get("time") or 0)
            if not wt:
                continue
            dur = (wt - bt) / 60.0 if bt else (int(v.get("sleep_duration") or 0) / 60.0)
            rows.append([
                _d(wt), bt, wt,
                _ts(bt)[11:] if bt else "", _ts(wt)[11:],
                round(dur, 1),
                round(int(v.get("sleep_deep_duration") or 0) / 60.0, 1),
                round(int(v.get("sleep_light_duration") or 0) / 60.0, 1),
                round(int(v.get("sleep_rem_duration") or 0) / 60.0, 1),
                round(int(v.get("sleep_awake_duration") or 0) / 60.0, 1),
                it.get("sid", ""),
            ])
        return hdr, rows

    if key in ("steps", "calories", "stress", "spo2", "abnormal_heart_beat"):
        hdr = ["time", "date", "clock", "steps", "distance_m", "calories", "spo2", "stress", "sid"]
        rows = []
        for it in items:
            v = norm_value(it)
            t = int(v.get("time") or it.get("time") or 0)
            rows.append([t, _d(t), _ts(t)[11:], v.get("steps", ""), v.get("distance", ""),
                         v.get("calories", ""), v.get("spo2", ""), v.get("stress", ""), it.get("sid", "")])
        return hdr, rows

    hdr = ["time", "date", "value", "sid"]
    return hdr, [[int(it.get("time") or 0), _d(int(it.get("time") or 0)), it.get("value"), it.get("sid", "")] for it in items]


def daily_report(sess, start: int, end: int, key: str, limit: int = 50) -> list:
    """日汇总（含当天静息心率/睡眠/步数等聚合值）。"""
    out, watermark = [], None
    for _ in range(200):
        data = {"tag": "daily_report", "key": key, "start_time": start, "end_time": end,
                "reverse": True, "limit": limit}
        if watermark:
            data["watermark"] = watermark
        resp = M.api(PATH_DAILY, data, sess)
        if resp.get("code") != 0:
            break
        res = resp.get("result") or {}
        lst = res.get("data_list") or []
        out.extend(lst)
        if not res.get("has_more"):
            break
        nk = res.get("next_key")
        if not nk or nk == watermark:
            break
        watermark = nk
    return out


def summary_markdown(key_stats: dict, sleep_rows: list, rest_rows: list, step_rows: list) -> str:
    lines = ["# 小米运动健康 · 云端健康数据汇总", ""]
    lines.append("生成时间：%s（容器/本地一致，Asia/Shanghai）" % datetime.now(TZ).strftime("%Y-%m-%d %H:%M"))
    lines.append("")
    lines.append("## 各指标条数")
    lines.append("")
    lines.append("| key | 条数 | 时间范围 |")
    lines.append("| --- | --- | --- |")
    for k, st in key_stats.items():
        lines.append("| %s | %s | %s |" % (k, st.get("count", 0), st.get("range", "-")))

    if rest_rows:
        lines += ["", "## 静息心率（每日，bpm）", ""]
        lines.append("| 日期 | 静息心率 |")
        lines.append("| --- | --- |")
        for r in rest_rows[-30:]:
            lines.append("| %s | %s |" % (r[0], r[1]))
        vals = [int(r[1]) for r in rest_rows if str(r[1]).isdigit()]
        if vals:
            lines += ["", "样本 %d 天：均值 **%.1f**，最低 %d，最高 %d。"
                      % (len(vals), sum(vals) / len(vals), min(vals), max(vals))]

    if sleep_rows:
        lines += ["", "## 睡眠（最近 21 晚）", ""]
        lines.append("| 醒来日期 | 入睡 | 醒来 | 时长(h) | 深睡(min) | 浅睡(min) | REM(min) | 清醒(min) |")
        lines.append("| --- | --- | --- | --- | --- | --- | --- | --- |")
        for r in sleep_rows[-21:]:
            lines.append("| %s | %s | %s | %.2f | %s | %s | %s | %s |"
                         % (r[0], r[3], r[4], (r[5] or 0) / 60.0, r[6], r[7], r[8], r[9]))
        durs = [r[5] for r in sleep_rows if r[5]]
        if durs:
            lines += ["", "样本 %d 晚：平均 **%.2f 小时**，最短 %.2f，最长 %.2f。"
                      % (len(durs), sum(durs) / len(durs) / 60.0, min(durs) / 60.0, max(durs) / 60.0)]

    if step_rows:
        by_day: dict[str, int] = {}
        for r in step_rows:
            if r[3] not in ("", None):
                by_day[r[1]] = by_day.get(r[1], 0) + int(r[3])
        if by_day:
            days = sorted(by_day)[-21:]
            lines += ["", "## 步数（最近 21 天，按日累加）", ""]
            lines.append("| 日期 | 步数 |")
            lines.append("| --- | --- |")
            for d in days:
                lines.append("| %s | %d |" % (d, by_day[d]))
            avg = sum(by_day[d] for d in days) / len(days)
            lines.append("")
            lines.append("最近 %d 天日均 **%.0f 步**。" % (len(days), avg))
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=400)
    ap.add_argument("--keys", default=",".join(ALL_KEYS))
    ap.add_argument("--refresh", action="store_true")
    ap.add_argument("--full", action="store_true", help="忽略上次同步时间，整窗重拉")
    ap.add_argument("--out", default=os.path.join(HOMEDIR, "athlete", "日志", "导出"))
    args = ap.parse_args()

    if args.days < 1 or args.days > 3650:
        sys.stderr.write("[err] --days 必须在 1..3650 之间（收到 %s）\n" % args.days)
        sys.stderr.write("[next] 例如 python -X utf8 mifit_cloud_pull.py --days 30\n")
        return 2
    try:
        sess = M.load_hlth_session(refresh=args.refresh)
    except Exception as e:  # noqa: BLE001
        sys.stderr.write("[err] 云端会话不可用：%s\n" % str(e).strip()[:300])
        sys.stderr.write("[next] token 过期先 POST /cloud/refresh，或重新短信登录；"
                         "已有 cloud/*.csv 不会被覆盖。\n")
        return 2
    log("[session] userId=%s ssecurity=%s..." % (sess.get("userId"), str(sess.get("ssecurity"))[:8]))

    end = int(time.time())
    window_start = end - args.days * 86400

    raw_dir = os.path.join(args.out, "cloud_raw")
    csv_dir = os.path.join(args.out, "cloud")
    os.makedirs(raw_dir, exist_ok=True)
    os.makedirs(csv_dir, exist_ok=True)

    # 增量：只补上次成功同步之后的部分（回看 2 天接住补录/时区边界）。
    # 落盘前与已有 JSON 合并，所以磁盘上仍是完整 --days 窗口，档案不缩水。
    state_path = os.path.join(raw_dir, "_sync_state.json")
    last_end = 0
    if not args.full:
        try:
            with open(state_path, "r", encoding="utf-8") as f:
                last_end = int(json.load(f).get("last_end") or 0)
        except Exception:
            last_end = 0
    start = max(window_start, last_end - 2 * 86400) if last_end else window_start
    log("[range] %s → %s（%d 天窗口%s）" % (
        _d(start), _d(end), args.days, "，增量" if start > window_start else "，全量"))

    keys = [k.strip() for k in args.keys.split(",") if k.strip()]
    key_stats: dict[str, dict] = {}
    data: dict[str, list] = {}
    fail_count = 0

    # 13 个 key 的请求是相互独立的网络往返，串行就是把各自的时延加在一起。
    # 先并发拉回来（只读，不落盘），再在主线程里按固定顺序合并写盘，避免并发写同一目录。
    from concurrent.futures import ThreadPoolExecutor

    def _fetch(one_key: str):
        t0 = time.time()
        try:
            items, meta = pull_key(sess, one_key, start, end)
        except Exception as ex:  # noqa: BLE001  单个 key 失败不拖垮其它 key
            items, meta = [], {"error": str(ex).strip()[:200] or type(ex).__name__,
                               "code": "exception", "pages": 0}
        return one_key, items, meta, time.time() - t0

    fetched_map: dict[str, tuple] = {}
    workers = max(1, min(6, len(keys)))
    if len(keys) > 1:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            for one_key, items, meta, cost in pool.map(_fetch, keys):
                fetched_map[one_key] = (items, meta, cost)
    else:
        for one_key in keys:
            one_key, items, meta, cost = _fetch(one_key)
            fetched_map[one_key] = (items, meta, cost)

    for key in keys:
        items, meta, fetch_secs = fetched_map.get(key, ([], {"pages": 0}, 0.0))
        t0 = time.time() - fetch_secs
        fetched = len(items)
        # 与已有 JSON 合并（按 sid|time|value 去重，剔除窗口外），增量拉取但存完整窗口
        old_path = os.path.join(raw_dir, key + ".json")
        try:
            with open(old_path, "r", encoding="utf-8") as f:
                prev = json.load(f) or []
        except Exception:
            prev = []
        merged: dict[str, dict] = {}
        for it in list(prev) + list(items):
            if not isinstance(it, dict):
                continue
            t = int(it.get("time") or 0)
            if t and t < window_start:
                continue
            merged["%s|%s|%s" % (it.get("sid"), it.get("time"), it.get("value"))] = it
        items = sorted(merged.values(), key=lambda x: int(x.get("time") or 0))
        data[key] = items
        with open(old_path, "w", encoding="utf-8") as f:
            json.dump(items, f, ensure_ascii=False, indent=1)
        if meta.get("error"):
            fail_count += 1
            key_stats[key] = {"count": 0, "range": "ERR %s %s" % (meta.get("code"), meta.get("error"))}
            log("[%s] FAILED code=%s %s" % (key, meta.get("code"), meta.get("error")))
            continue
        if items:
            times = [int(it.get("time") or 0) for it in items if it.get("time")]
            rng = "%s → %s" % (_d(min(times)), _d(max(times))) if times else "-"
        else:
            rng = "-"
        key_stats[key] = {"count": len(items), "range": rng, "pages": meta.get("pages"),
                          "fetched": fetched}
        log("[%s] 窗口 %d 条（本次 +%d）%s  (%.1fs, %s 页)"
            % (key, len(items), fetched, rng, time.time() - t0, meta.get("pages")))

        if items:
            hdr, rows = build_rows(key, items)
            write_csv(os.path.join(csv_dir, key + ".csv"), hdr, rows)
        else:
            # 0 条不覆盖已有 CSV：接口正常返回空（限流/时区边界）时保住旧数据
            log("[%s] 0 条，保留已有 CSV 不覆盖" % key)

    # 日汇总（保留原始，便于后续对齐）——固定拉完整窗口，只有一页左右，不值得增量
    try:
        rep = daily_report(sess, window_start, end, "sleep")
        with open(os.path.join(raw_dir, "_daily_report_sleep.json"), "w", encoding="utf-8") as f:
            json.dump(rep, f, ensure_ascii=False, indent=1)
        log("[daily_report] sleep %d 条" % len(rep))
    except Exception as ex:  # 汇总失败不影响主表
        log("[daily_report] ERR %s" % str(ex)[:120])

    with open(os.path.join(csv_dir, "_summary.json"), "w", encoding="utf-8") as f:
        json.dump(key_stats, f, ensure_ascii=False, indent=2)

    sleep_rows = build_rows("sleep", data.get("sleep", []))[1]
    rest_rows = build_rows("resting_heart_rate", data.get("resting_heart_rate", []))[1]
    step_rows = build_rows("steps", data.get("steps", []))[1]
    md = summary_markdown(key_stats, sleep_rows, rest_rows, step_rows)
    md_path = os.path.join(args.out, "cloud", "_health.md")
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(md)
    log("[done] 汇总 → %s" % md_path)
    if fail_count == len(keys):
        sys.stderr.write("[err] 所有 key 都拉取失败（token 过期或网络不可用）\n")
        sys.stderr.write("[next] 先 POST /cloud/refresh 续票；仍有问题检查网络/代理。"
                         "这次没有覆盖已有 CSV。\n")
        return 2
    # 记下本次成功点位，下次只补这之后的数据；有 key 失败就不推进，下次自动重补这段
    if fail_count == 0:
        try:
            with open(state_path, "w", encoding="utf-8") as f:
                json.dump({"last_end": end, "window_days": args.days,
                           "ts": datetime.now(TZ).strftime("%Y-%m-%d %H:%M:%S")},
                          f, ensure_ascii=False, indent=1)
        except Exception as ex:  # noqa: BLE001
            log("[state] 写增量状态失败（不影响本次数据）：%s" % str(ex)[:120])
    else:
        log("[state] %d 个 key 失败，本次不推进增量点位，下次会重补这段" % fail_count)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
