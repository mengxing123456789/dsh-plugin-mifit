#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
mifit_mcp.py —— 把「本机小米运动健康数据」做成一个端到端接口：MCP 服务 + HTTP 服务

两种接入方式，同一份数据
    MCP（给 DSH 等 agent 用）   python mifit_mcp.py            # stdio JSON-RPC 2.0
    HTTP（给脚本/网页/别的程序）python mifit_mcp.py --http 8788

数据来源（不依赖任何登录）
    本机 Androws 安卓虚拟机的 ext4 镜像
        C:\\Program Files\\Tencent\\Androws\\Image\\data.vhd
    → /data/com.mi.health/files/fitness/<uid>/sport/p32/<epoch>_<mode>_record
    → 30 字节头 + N*13 字节（N = 秒），逐秒心率/步频/步幅

数据权威源
    athlete/日志/导出/activities.csv 是云端权威表（BOM + UTF-8，237 行）。
    所有列表/汇总/单条接口都以这份 CSV 为准；本机镜像只用于补逐秒细节（分段、区间）。
    镜像读不到时接口仍可用，只是 detail_* 字段给出中文降级原因与下一步。

可选云端（要登录，手机号 + 短信验证码，见 mifit_cloud.py）
    云端 token 存在时，云端记录会与本机记录按 (日期,类型,距离) 合并去重。

MCP 工具一览
    mifit_activities     运动记录列表（含配速/心率/步频/步幅与每公里分段）
    mifit_activity       单次记录详情（分段表 + 逐秒序列采样）
    mifit_series         逐秒序列（默认每 5 秒一点，可调）
    mifit_summary        周汇总：跑量、时长、均心、强度占比、负荷趋势
    mifit_refresh        重新扫镜像（有新跑就调它），并回写本地 CSV
    mifit_cloud_status   云端是否已登录
    mifit_cloud_login    手机号 + 短信验证码登录（分两步：先发码，再交码）
    mifit_cloud_fetch    从云端拉记录并合并
    mifit_health         服务自检：镜像路径、可读性、记录数、最近一次扫描耗时

设计约束
    · 纯标准库，不装任何依赖；单文件可复制
    · 只读镜像，绝不写 VHD（运行中的 VHD 挂载/写入会损坏虚拟机）
    · CSV 按 (mtime,size) 做进程内缓存，文件一改就失效
    · 所有失败路径都给中文 message + hint，HTTP 响应始终是 JSON
"""

import argparse
import contextlib
import csv
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import mifit_local as ML          # noqa: E402  复用 VHD/ext4 适配与记录解析
import mifit_cloud as MC          # noqa: E402  复用云端 token 与记录拉取

SERVER_NAME = "mifit"
SERVER_VERSION = "1.1.0"
PROTOCOL = "2024-11-05"
DEFAULT_PORT = 8788
CSV_PATH = ML.OUT_DEFAULT
CSV_ENCODING = "utf-8-sig"
EXPORT_DIR = os.path.dirname(CSV_PATH)
LOCAL_CSV = os.path.join(EXPORT_DIR, "local", "activities_local.csv")
SERIES_DIR = os.path.join(EXPORT_DIR, "series")          # 原来的 ../系列 是错目录
CLOUD_DIR = os.path.join(EXPORT_DIR, "cloud")
SESS_JSON = os.path.join(EXPORT_DIR, "work", "hlth_session.json")

# token 超过 7 天一律视为需要续票（小米 serviceToken 本身没有明确 TTL，
# 但实测超过一周后 hlth 接口会开始返回 401；保守取 7 天）
TOKEN_TTL_S = 7 * 86400

# 单位注释：给前端/脚本一个稳定的字段含义表，避免把 m:ss 当秒数用
UNITS = {
    "distance_km": "km",
    "duration_s": "s",
    "pace_s_per_km": "s/km",
    "pace": "m:ss",
    "avg_hr": "bpm",
    "max_hr": "bpm",
    "cadence": "spm",
    "stride_cm": "cm",
    "calories": "kcal",
    "total_km": "km",
    "hours": "h",
    "samples": "count",
    "count": "count",
    "pct": "%",
}


class ServiceError(Exception):
    """带 HTTP 状态、中文说明与下一步的领域错误。"""

    def __init__(self, status, message, hint=None, code="error"):
        super().__init__(message)
        self.status = status
        self.message = message
        self.hint = hint
        self.code = code


VHD_HINT = "先退出 Androws 与「小米运动健康」释放镜像，再 POST /refresh；已有云端 CSV 不受影响"


# ---------------------------------------------------------------- 数据层

_CACHE = {"key": None, "data": None, "scan_ms": 0}


def _vhd_key(path):
    try:
        st = os.stat(path)
        return (path, st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _read_record(fs, path, ts, mode):
    node = fs.resolve(path)
    buf = fs.file_bytes(node)
    dur, dist, hnote = ML.parse_header(buf[:4096])
    hr, cad, step, snote = ML.parse_samples(buf, dur)
    # 分块记录（2026-11-30 发现）：文件头的 dur/dist 只描述第一块，
    # 用样本总数还原全程时长，距离按第一块配速等比放大。
    if hr and dur and len(hr) != dur:
        scale = len(hr) / float(dur)
        if dist:
            dist = int(round(dist * scale))
        dur = len(hr)
        hnote = (hnote + " / 距离按时长等比放大") if hnote else "分块估算"
    return {
        "ts": ts,
        "mode": mode,
        "type": ML.SPORT.get(mode, "type%d" % mode),
        "duration_s": dur,
        "distance_m": dist,
        "pace_s_per_km": int(round(dur * 1000.0 / dist)) if (dur and dist) else None,
        "hr": hr, "cadence": cad, "stride_cm": step,
        "note": {"header": hnote, "samples": snote},
    }


def scan(vhd=None, force=False):
    """扫镜像，返回记录列表（含逐秒数组）。按 VHD 指纹缓存。"""
    path = ML.find_vhd(vhd)
    if not path or not os.path.exists(path):
        raise ServiceError(503, "找不到 Androws 镜像：%s" % path, VHD_HINT, "vhd_missing")
    key = _vhd_key(path)
    if not force and _CACHE["key"] == key and _CACHE["data"] is not None:
        return _CACHE["data"], path

    t0 = time.time()
    recs = []
    # vhd_carve / ext4_read 会 print 到 stdout，必须转走：stdio 模式下 stdout 只留给 JSON-RPC
    with contextlib.redirect_stdout(sys.stderr):
        vhd = ML.DynamicVHD(path)
        fs = ML.Ext4(vhd, 0x200)
        files = ML.pick_live(fs)
    try:
        for full, fname, sub in files:
            meta = ML.parse_record_name(fname)
            if not meta:
                continue
            try:
                recs.append(_read_record(fs, full, meta[0], meta[1]))
            except Exception as e:  # noqa: BLE001
                recs.append({"ts": meta[0], "mode": meta[1], "error": str(e)})
    finally:
        try:
            vhd.f.close()
        except Exception:  # noqa: BLE001
            pass
    recs.sort(key=lambda r: r["ts"])
    _CACHE.update(key=key, data=recs, scan_ms=int((time.time() - t0) * 1000))
    return recs, path


def _valid(seq, lo):
    return [x for x in seq if x is not None and x > lo]


def splits(rec, max_km=60):
    """用 步频×步幅 积分还原每公里分段，并按头的距离等比缩放。"""
    hr, cad, st = rec.get("hr"), rec.get("cadence"), rec.get("stride_cm")
    if not hr or not cad or not st:
        return []
    n = min(len(hr), len(cad), len(st))
    v = [((cad[i] / 60.0) * (st[i] / 100.0)) if (cad[i] and st[i]) else 0.0 for i in range(n)]
    tot = sum(v)
    if tot <= 0 or not rec.get("distance_m"):
        return []
    k = rec["distance_m"] / tot
    out, dist, km, start = [], 0.0, 1, 0
    for i in range(n):
        dist += v[i] * k
        if dist >= km * 1000:
            seg = slice(start, i + 1)
            h = _valid(hr[seg], 40)
            c = _valid(cad[seg], 40)
            s = _valid(st[seg], 20)
            sec = i + 1 - start
            out.append({
                "km": km,
                "sec": sec,
                "pace": _fmt_pace(sec),
                "avg_hr": int(round(sum(h) / len(h))) if h else None,
                "cadence": int(round(sum(c) / len(c))) if c else None,
                "stride_cm": int(round(sum(s) / len(s))) if s else None,
            })
            start, km = i + 1, km + 1
            if km > max_km:
                break
    return out


# 档案值：设备实测 HRmax = 190（fitness_user.db -> user_info_profile.record_max_hrm.hrm）
# 分区必须用这个固定参照，不能用「本次最大心率」——否则轻松跑会把 155 当成 100%，
# 报出「Z5 占 75%」这种自相矛盾的结论（2026-12-11 实测踩到）。
REF_HRMAX = int(os.environ.get("MIFIT_HRMAX", "190") or 190)


def zones(rec, ref=None):
    valid = _valid(rec.get("hr") or [], 40)
    if not valid:
        return None
    sess = max(valid)
    mx = ref or REF_HRMAX or sess
    bands = [(0.0, 0.6), (0.6, 0.7), (0.7, 0.8), (0.8, 0.9), (0.9, 1.01)]
    names = ["Z1 <60%", "Z2 60-70%", "Z3 70-80%", "Z4 80-90%", "Z5 >90%"]
    res = {}
    for (lo, hi), nm in zip(bands, names):
        cnt = sum(1 for x in valid if lo * mx <= x < hi * mx)
        res[nm] = {"sec": cnt, "pct": round(cnt * 100.0 / len(valid), 1)}
    res["ref_max_hr"] = mx
    res["ref_kind"] = "hr_max_profile" if mx != sess else "session_max"
    res["session_max_hr"] = sess
    res["session_max_pct"] = round(sess * 100.0 / mx, 1)
    res["avg_hr"] = int(round(sum(valid) / len(valid)))
    res["avg_pct"] = round(sum(valid) / len(valid) * 100.0 / mx, 1)
    return res


def _row_of(rec):
    h = _valid(rec.get("hr") or [], 40)
    c = _valid(rec.get("cadence") or [], 40)
    dt = datetime.fromtimestamp(rec["ts"])
    return {
        "date": dt.strftime("%Y-%m-%d"),
        "time": dt.strftime("%H:%M:%S"),
        "type": rec["type"],
        "distance_km": round(rec["distance_m"] / 1000.0, 3) if rec.get("distance_m") else None,
        "duration_s": rec.get("duration_s"),
        "pace_s_per_km": rec.get("pace_s_per_km"),
        "pace": _fmt_pace(rec.get("pace_s_per_km")),
        "avg_hr": int(round(sum(h) / len(h))) if h else None,
        "max_hr": max(h) if h else None,
        "cadence": int(round(sum(c) / len(c))) if c else None,
        "calories": None,
        "source": "vhd",
    }


def vhd_rows(days=0, vhd=None):
    """镜像记录 → CSV 形状的行（用于 /refresh 与 /cloud/check）。"""
    recs, path = scan(vhd)
    cutoff = time.time() - days * 86400 if days else 0
    rows = []
    for r in recs:
        if r.get("error") or r["ts"] < cutoff:
            continue
        rows.append(_row_of(r))
    return rows, path


def _zh_reason(e):
    """把底层异常翻译成人类可读的中文原因。"""
    if isinstance(e, ServiceError):
        return e.message
    if isinstance(e, FileNotFoundError):
        return "找不到 Androws 镜像文件"
    if isinstance(e, PermissionError):
        return "Androws 镜像被其他程序独占（虚拟机或小米运动健康正在写）"
    if isinstance(e, UnicodeDecodeError):
        return "文件不是 UTF-8 编码（可能是 Excel 另存的 ANSI CSV）"
    txt = str(e).strip() or type(e).__name__
    return txt[:300]


def _to_float(v):
    if v is None:
        return None
    s = str(v).strip()
    if not s:
        return None
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def _to_int(v):
    f = _to_float(v)
    if f is None:
        return None
    try:
        return int(round(f))
    except (ValueError, OverflowError):
        return None


def _fmt_pace(sec):
    """秒 → m:ss 字符串；0/None → None。"""
    n = _to_int(sec)
    if n is None or n < 0:
        return None
    m, s = divmod(n, 60)
    return "%d:%02d" % (m, s)


def _pace_sec(v):
    """'5:15' / '5:15/km' / 315 / '315' → 315 秒。"""
    if v is None:
        return None
    s = str(v).strip().replace("/km", "").strip()
    if not s:
        return None
    if ":" in s:
        parts = s.split(":")
        if len(parts) < 2:
            return None
        try:
            return int(parts[0]) * 60 + int(float(parts[1]))
        except (TypeError, ValueError):
            return None
    f = _to_float(s)
    return int(round(f)) if f is not None else None


def _norm_row(raw):
    """把 CSV 原始字符串行统一成强类型；pace 同时给 m:ss。"""
    date = str(raw.get("date") or "").strip()
    time_s = str(raw.get("time") or "").strip()[:8]
    typ = str(raw.get("type") or "").strip()
    dist = _to_float(raw.get("distance_km"))
    dur = _to_int(raw.get("duration_s"))
    pace_s = _pace_sec(raw.get("pace_s_per_km"))
    if pace_s is None and dur and dist:
        pace_s = int(round(dur * 1000.0 / dist))
    return {
        "date": date,
        "time": time_s,
        "end_time": str(raw.get("end_time") or "").strip()[:8],
        "type": typ or "运动",
        "distance_km": dist,
        "duration_s": dur,
        "pace_s_per_km": pace_s,
        "pace": _fmt_pace(pace_s),
        "avg_hr": _to_int(raw.get("avg_hr")),
        "max_hr": _to_int(raw.get("max_hr")),
        "min_hr": _to_int(raw.get("min_hr")),
        "cadence": _to_int(raw.get("cadence")),
        "max_cadence": _to_int(raw.get("max_cadence")),
        "stride_cm": _to_int(raw.get("stride_cm")),
        "calories": _to_int(raw.get("calories")),
        # 官方导出包独有的 60 字段里，云端聚合没给的那几个
        "total_cal": _to_int(raw.get("total_cal")),
        "steps": _to_int(raw.get("steps")),
        "train_effect": _to_float(raw.get("train_effect")),
        "anaerobic_train_effect": _to_float(raw.get("anaerobic_train_effect")),
        "train_load": _to_int(raw.get("train_load")),
        "train_load_level": _to_int(raw.get("train_load_level")),
        "recover_time": _to_int(raw.get("recover_time")),
        "vo2_max": _to_int(raw.get("vo2_max")),
        "vo2_max_level": _to_int(raw.get("vo2_max_level")),
        "vitality": _to_int(raw.get("vitality")),
        "training_experience": _to_int(raw.get("training_experience")),
        "max_pace": _to_int(raw.get("max_pace")),
        "min_pace": _to_int(raw.get("min_pace")),
        "goal_m": _to_int(raw.get("goal_m")),
        "goal_s": _to_int(raw.get("goal_s")),
        # GPX 轨迹（导出包下载后由 merge_gpx.py 折算）
        "has_gpx": _to_int(raw.get("has_gpx")) or 0,
        "gpx_points": _to_int(raw.get("gpx_points")),
        "gps_km": _to_float(raw.get("gps_km")),
        "gps_diff_pct": _to_float(raw.get("gps_diff_pct")),
        "zones": {
            "warmup": _to_int(raw.get("z_warmup")),
            "fatburn": _to_int(raw.get("z_fatburn")),
            "aerobic": _to_int(raw.get("z_aerobic")),
            "anaerobic": _to_int(raw.get("z_anaerobic")),
            "extreme": _to_int(raw.get("z_extreme")),
        },
        "source": str(raw.get("source") or "").strip(),
    }


def _merge_key(r):
    dist = r.get("distance_km")
    d = "%.3f" % dist if isinstance(dist, (int, float)) else ""
    return (str(r.get("date") or ""), str(r.get("time") or "")[:8],
            str(r.get("type") or ""), d)


def _row_key(r):
    return "%s %s" % (str(r.get("date") or ""), str(r.get("time") or "")[:8])


def _row_key_ts(ts):
    dt = datetime.fromtimestamp(int(ts))
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _unlink_quiet(path):
    try:
        os.remove(path)
    except FileNotFoundError:
        pass
    except OSError:
        pass


# ---- CSV 缓存：key = (路径, mtime_ns, size)，文件一变就重读
_CSV_CACHE = {"key": None, "rows": None, "parse_ms": 0, "mtime": None}


def load_csv(path=None, force=False):
    """读权威 CSV（utf-8-sig），返回 (typed rows, meta)。按 mtime/size 缓存。"""
    target = os.path.abspath(path or CSV_PATH)
    if not os.path.exists(target):
        raise ServiceError(
            404, "数据文件不存在：%s" % target,
            "先 POST /refresh（扫本机镜像）或 POST /cloud/sync（拉云端），再重试",
            "csv_missing")
    key = _vhd_key(target)
    if not force and _CSV_CACHE["key"] == key and _CSV_CACHE["rows"] is not None:
        rows = _CSV_CACHE["rows"]
        return rows, {"path": target, "rows": len(rows), "hit": True,
                      "parse_ms": _CSV_CACHE["parse_ms"], "mtime": _CSV_CACHE["mtime"]}

    t0 = time.perf_counter()
    try:
        with open(target, "r", encoding=CSV_ENCODING, newline="") as f:
            raw_rows = list(csv.DictReader(f))
    except PermissionError as e:
        raise ServiceError(503, "CSV 被占用，读不出来：%s" % target,
                           "关闭正在写该文件的 Excel/同步脚本后重试", "csv_locked") from e
    except UnicodeDecodeError as e:
        raise ServiceError(500, "CSV 不是 UTF-8 编码：%s" % target,
                           "用 Excel「另存为 → CSV UTF-8」后重试", "csv_encoding") from e

    rows = []
    for raw in raw_rows:
        clean = {}
        for k, v in raw.items():
            if k is None:
                continue
            clean[str(k).strip().lstrip("\ufeff")] = v
        row = _norm_row(clean)
        if row["date"]:
            rows.append(row)

    parse_ms = int((time.perf_counter() - t0) * 1000)
    mtime = int(os.path.getmtime(target))
    _CSV_CACHE.update(key=key, rows=rows, parse_ms=parse_ms, mtime=mtime)
    return rows, {"path": target, "rows": len(rows), "hit": False,
                  "parse_ms": parse_ms, "mtime": mtime}


def csv_window(rows, days):
    """按日期截最近 N 天；days<=0 表示全部。"""
    if not days or days <= 0:
        return list(rows)
    cutoff = (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")
    return [r for r in rows if r["date"] >= cutoff]


def _sum_decimal(rows, key="distance_km"):
    """Decimal 精确求和：不做中间 round，避免 237 行累加误差。"""
    total = Decimal("0")
    for r in rows:
        v = r.get(key)
        if v is None:
            continue
        try:
            total += Decimal(str(v))
        except (InvalidOperation, ValueError):
            continue
    return float(total)


def write_csv(rows, target=LOCAL_CSV):
    """把行合并进本地 CSV：utf-8-sig 读写、原子替换、去重、pace 统一成整数秒。"""
    target = os.path.abspath(target)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    cols = ML.COLS
    old = []
    if os.path.exists(target):
        with open(target, "r", encoding=CSV_ENCODING, newline="") as f:
            for raw in csv.DictReader(f):
                clean = {}
                for k, v in raw.items():
                    if k is None:
                        continue
                    clean[str(k).strip().lstrip("\ufeff")] = v
                n = _norm_row(clean)
                if n["date"]:
                    old.append(n)

    by_key = {}
    for r in old:
        k = _merge_key(r)
        if k not in by_key:
            by_key[k] = r

    for src in rows:
        n = _norm_row(src)
        if not n["date"]:
            continue
        k = _merge_key(n)
        cur = by_key.get(k)
        if cur is None:
            by_key[k] = n
            continue
        for c in cols:
            if cur.get(c) in (None, "") and n.get(c) not in (None, ""):
                cur[c] = n[c]

    merged = sorted(by_key.values(), key=lambda r: (r["date"], r["time"]))
    fd, tmp = tempfile.mkstemp(prefix=".activities_", suffix=".tmp", dir=os.path.dirname(target))
    os.close(fd)
    try:
        with open(tmp, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
            w.writeheader()
            for r in merged:
                out = {}
                for c in cols:
                    v = r.get(c)
                    out[c] = "" if v is None else v
                w.writerow(out)
        os.replace(tmp, target)
    except Exception:
        _unlink_quiet(tmp)
        raise
    return target, len(merged)


def detail_map(vhd=None):
    """镜像里 (日期 时间) → 原始逐秒记录；只用于补细节。"""
    recs, path = scan(vhd)
    out = {}
    for r in recs:
        if r.get("error"):
            continue
        out[_row_key_ts(r["ts"])] = r
    return out


def _attach_detail(row, rec):
    out = dict(row)
    sp = splits(rec)
    out["splits"] = sp
    z = zones(rec)
    if z:
        out["zones"] = z
        out["z4_z5_pct"] = round(z["Z4 80-90%"]["pct"] + z["Z5 >90%"]["pct"], 1)
    out["samples"] = len(rec.get("hr") or [])
    out["detail_source"] = "vhd"
    return out


_DETAIL_CACHE = {"key": None, "data": {}}


def _activity_detail():
    """读 export/activity_detail.json（GPX 1 Hz 轨迹切出的每公里分段 + 分段心率）。

    这份数据是「每节课的分析面板」：App 里点开一条运动看到的每公里配速/心率，
    我们用导出包的 1 Hz GPS + 云端 1 分钟心率在本地重建出来了。
    按 (mtime, size) 缓存，避免每次请求都解析 127 KB JSON。
    """
    p = os.path.join(EXPORT_DIR, "export", "activity_detail.json")
    try:
        st = os.stat(p)
    except OSError:
        return {}
    key = (st.st_mtime_ns, st.st_size)
    if _DETAIL_CACHE["key"] == key:
        return _DETAIL_CACHE["data"]
    try:
        with open(p, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return {}
    _DETAIL_CACHE["key"] = key
    _DETAIL_CACHE["data"] = data
    return data


def _splits_for(row):
    """按 (date, time) 取分段；时间对不上就在同一天里找最接近的一条（±5 秒）。"""
    d = _activity_detail()
    if not d:
        return None
    date = row.get("date") or ""
    tm = row.get("time") or ""
    hit = d.get("%s %s" % (date, tm))
    if not hit:
        for k, v in d.items():
            if not k.startswith(date + " "):
                continue
            try:
                a = datetime.strptime(v.get("time") or "", "%H:%M:%S")
                b = datetime.strptime(tm, "%H:%M:%S")
            except (TypeError, ValueError):
                continue
            if abs((a - b).total_seconds()) <= 5:
                hit = v
                break
    if not hit or not hit.get("splits"):
        return None
    return hit


def _hr_window_for(row):
    """取这次课次时间窗内的云端 1 分钟心率点。

    返回 (pts, widened)。云端心率是 1 分钟粒度，但**每一课都有**（237/237 条都能取到点），
    所以即使没有 GPS、没有本机 record，详情面板也能画出心率曲线。
    碎片课次（例如 119 秒的 HIIT）窗口可能正好落在两次 1 分钟采样之间，
    这时把窗口放宽到 ±6 分钟再取一次，并把 widened 置 True —— 调用方必须把
    「这是放宽窗口后的邻近点、不是这次课次本身的心率」说清楚，否则会误导。
    """
    date = row.get("date") or ""
    tm = row.get("time") or ""
    if not date or not tm:
        return [], False
    try:
        h, m = int(tm[0:2]), int(tm[3:5])
    except (ValueError, IndexError):
        return [], False
    dur = row.get("duration_s") or 0
    try:
        dur = int(float(dur))
    except (TypeError, ValueError):
        dur = 0
    start = h * 60 + m
    end = start + max(1, (dur + 59) // 60) + 1
    day = _hr_by_day().get(date, [])

    def take(lo, hi):
        got = []
        for hhmm, bpm in day:
            try:
                ph, pm = int(hhmm[0:2]), int(hhmm[3:5])
            except (ValueError, IndexError):
                continue
            mi = ph * 60 + pm
            if lo <= mi <= hi:
                got.append([hhmm, bpm])
        return got

    pts = take(start - 1, end)
    if pts:
        return pts, False
    return take(start - 6, end + 6), True


def _time_splits(hr_pts, bucket_min=5):
    """没有 GPS 时按时间切段（默认 5 分钟一段），给距离 0 的室内课用。

    App 对 HIIT 也是按时间给分段；这里用云端 1 分钟心率算每段均心/最小/最大。
    点太少（<3）时返回空 —— 一两个点切出来的「段」没有意义。
    """
    if len(hr_pts) < 3:
        return []
    out = []
    cur = []
    base = None
    for hhmm, bpm in hr_pts:
        try:
            h, m = int(hhmm[0:2]), int(hhmm[3:5])
        except (ValueError, IndexError):
            continue
        mi = h * 60 + m
        if base is None:
            base = mi
        if mi - base >= bucket_min and cur:
            out.append(cur)
            cur = []
            base = mi
        cur.append((hhmm, bpm))
    if cur:
        out.append(cur)
    rows = []
    for i, grp in enumerate(out):
        vals = [b for _, b in grp]
        rows.append({
            "idx": i + 1,
            "from": grp[0][0],
            "to": grp[-1][0],
            "n": len(vals),
            "hr": int(round(sum(vals) / len(vals))),
            "hr_min": min(vals),
            "hr_max": max(vals),
        })
    return rows


_FS_CACHE = {"key": None, "fs": None, "vhd": None, "p32": None}


def _open_fs():
    """按 VHD 的 (mtime,size) 缓存 ext4 句柄；盘一变就重开。"""
    path = ML.find_vhd()
    st = os.stat(path)
    key = (st.st_mtime_ns, st.st_size)
    if _FS_CACHE["key"] == key and _FS_CACHE["fs"] is not None:
        return _FS_CACHE["fs"]
    if _FS_CACHE["vhd"] is not None:
        try:
            _FS_CACHE["vhd"].f.close()
        except Exception:  # noqa: BLE001
            pass
    vhd = ML.DynamicVHD(path)
    try:
        fs = ML.Ext4(vhd, fs_base=0x200)
    except Exception:
        try:
            vhd.f.close()
        except Exception:  # noqa: BLE001
            pass
        raise
    _FS_CACHE.update({"key": key, "fs": fs, "vhd": vhd, "p32": None})
    return fs


GPS_DIR = "/data/com.mi.health/files/fitness/d894293153/sport/p32"


def _gps_index():
    """p32 目录下所有 <epoch>_22_gps 的索引（按 VHD 版本缓存）。"""
    if _FS_CACHE["p32"] is not None:
        return _FS_CACHE["p32"]
    fs = _open_fs()
    out = {}
    for name, ino, _ft in fs.listdir(fs.resolve(GPS_DIR)):
        m = re.match(r"^(\d+)_\d+_gps$", name)
        if m:
            out[int(m.group(1))] = (name, ino)
    _FS_CACHE["p32"] = out
    return out


def _parse_gps(buf):
    """<epoch>_22_gps = 9 字节头 + N×18 字节。

    每个点 18 字节：[epoch u32][lon f32][lat f32][水平精度 f32(米)][海拔 u16(分米)]
    验证：72045 = 9 + 4002×18，且首点 epoch 与记录时间一致。
    """
    n = (len(buf) - 9) // 18
    import struct as _st
    pts = []
    for i in range(n):
        o = 9 + i * 18
        e = _st.unpack_from("<I", buf, o)[0]
        lon = _st.unpack_from("<f", buf, o + 4)[0]
        lat = _st.unpack_from("<f", buf, o + 8)[0]
        acc = _st.unpack_from("<f", buf, o + 12)[0]
        alt = _st.unpack_from("<H", buf, o + 16)[0] / 10.0
        pts.append((e, lat, lon, acc, alt))
    return pts


def _hav(a, b, c, d):
    import math as _m
    R = 6371000.0
    p1, p2 = _m.radians(a), _m.radians(c)
    dp, dl = p2 - p1, _m.radians(d - b)
    x = _m.sin(dp / 2) ** 2 + _m.cos(p1) * _m.cos(p2) * _m.sin(dl / 2) ** 2
    return 2 * R * _m.asin(min(1.0, _m.sqrt(x)))


def _median_window(v, k):
    h = k // 2
    out = []
    for i in range(len(v)):
        seg = v[max(0, i - h):i + h + 1]
        out.append(sorted(seg)[len(seg) // 2])
    return out


def gps_elev(row):
    """从本机 <epoch>_22_gps 还原轨迹与海拔剖面（GPS 链路的第三条，前两条是 record/云端）。

    为什么必须平滑：原始海拔是 GPS 的 u16 分米值，垂直误差 ±10–15 m。
    实测 12-06：1 s 窗「累计爬升」1677 m、61 s 中位窗只剩 77 m、301 s 窗只剩 16 m
    —— 所以爬升必须报平滑后的值，否则会把噪声当山。
    """
    try:
        key = _row_key(row)          # 形如 "2026-12-06 17:18:07"
        epoch = int(datetime.strptime(key, "%Y-%m-%d %H:%M:%S").timestamp())
    except (TypeError, ValueError):
        return None
    try:
        idx = _gps_index()
        name = ino = None
        for cand in (epoch, epoch - 1, epoch + 1, epoch - 2, epoch + 2):
            if cand in idx:
                name, ino = idx[cand]
                break
        if name is None:
            return {"available": False,
                    "reason": "这次没有 <epoch>_22_gps 文件（App 还没把这一课的 GPS 落到本机）"}
        fs = _open_fs()
        buf = fs.file_bytes(fs.resolve(GPS_DIR + "/" + name))
        pts = _parse_gps(buf)
    except Exception as e:  # noqa: BLE001
        return {"available": False, "reason": "GPS 解析失败：%s" % _zh_reason(e)}
    if len(pts) < 10:
        return {"available": False, "reason": "GPS 点太少（%d）" % len(pts)}
    cum = [0.0]
    for i in range(1, len(pts)):
        cum.append(cum[-1] + _hav(pts[i - 1][1], pts[i - 1][2], pts[i][1], pts[i][2]))
    alt = [p[4] for p in pts]
    sm = _median_window(alt, 61)
    climb = sum(max(0.0, sm[i] - sm[i - 1]) for i in range(1, len(sm)))
    drop = sum(max(0.0, sm[i - 1] - sm[i]) for i in range(1, len(sm)))
    prof = []
    km = 1
    mark = 1000.0
    last = 0
    while mark <= cum[-1] + 1:
        hi = mark if mark <= cum[-1] else cum[-1]
        i = min(range(last + 1, len(cum)), key=lambda j: abs(cum[j] - hi))
        if i <= last + 2:
            break
        a0 = sum(sm[last:min(last + 60, i)]) / max(1, len(sm[last:min(last + 60, i)]))
        a1 = sum(sm[max(last, i - 60):i + 1]) / max(1, len(sm[max(last, i - 60):i + 1]))
        d = max(1.0, cum[i] - cum[last])
        prof.append({"km": km, "sec": pts[i][0] - pts[last][0],
                     "ele_start": round(a0, 1), "ele_end": round(a1, 1),
                     "net_m": round(a1 - a0, 1), "grade_pct": round(100.0 * (a1 - a0) / d, 2)})
        last = i
        km += 1
        mark += 1000.0
    return {
        "available": True,
        "source": "vhd_gps",
        "file": name,
        "bytes": len(buf),
        "points": len(pts),
        "gps_km": round(cum[-1] / 1000.0, 3),
        "alt_min": round(min(sm), 1),
        "alt_max": round(max(sm), 1),
        "climb_m": round(climb),
        "drop_m": round(drop),
        "acc_median_m": round(sorted(p[3] for p in pts)[len(pts) // 2], 1),
        "flatness_note": ("累计爬升是 61 秒中位平滑后的值；原始逐秒值会把 ±10 m 的 GPS 垂直噪声"
                          "当成品升（12-06 原始 1677 m / 平滑 77 m）"),
        "km_profile": prof,
    }


def _with_detail(row, vhd=None):
    """补逐秒细节；镜像不可用/没有这次记录时降级为中文 detail_error + hint，不抛 500。

    降级之前先补两份「云端也能给」的数据：
      - splits     每公里分段（来自 1 Hz GPS 轨迹；231/237 有）
      - hr_1min    课次时间窗内的 1 分钟心率点（237/237 都能取到点）
      - time_splits 没有 GPS 时按 5 分钟切的心率段（给距离 0 的室内课用）
    所以「只有云端聚合值」这句话，只有在三样都拿不到时才会出现。
    """
    splits = _splits_for(row)
    hr_pts, widened = _hr_window_for(row)
    tsplit = _time_splits(hr_pts) if not splits else []

    def enrich(out):
        """把云端能给的三样东西挂上去（有就挂，没有就不挂）。"""
        if splits:
            out["splits"] = splits["splits"]
            out["splits_source"] = "gpx_1hz"
        if hr_pts:
            out["hr_1min"] = hr_pts
            out["hr_1min_n"] = len(hr_pts)
            if widened:
                out["hr_1min_note"] = ("这次课次太短（或正好落在两次 1 分钟采样之间），"
                                       "窗口内没有采样点；这里是前后 ±6 分钟内的邻近点，"
                                       "只能当上下文，不能当这次课次的心率")
            else:
                out["hr_1min_note"] = "云端心率原始粒度 1 分钟；这段是课次时间窗内的全部点"
        if tsplit:
            out["time_splits"] = tsplit
            out["time_splits_note"] = "没有 GPS 轨迹，按 5 分钟切段（App 对室内课也这么给）"
        try:
            ge = gps_elev(out)
        except Exception:  # noqa: BLE001
            ge = None
        if ge:
            out["gps"] = ge
        return out

    try:
        idx = detail_map(vhd)
    except Exception as e:  # noqa: BLE001
        out = dict(row)
        out["detail_error"] = "逐秒细节不可用：%s" % _zh_reason(e)
        out["detail_hint"] = VHD_HINT
        enrich(out)
        if splits or hr_pts:
            out["detail_error"] += "（云端能给的都补上了：每公里分段 / 1 分钟心率）"
        return out
    rec = idx.get(_row_key(row))
    if not rec:
        out = dict(row)
        out["detail_error"] = "本机镜像没有这次记录的逐秒样本"
        out["detail_hint"] = "逐秒（1 秒）心率/步频/步幅需要 VHD 里的 <epoch>_<mode>_record；云端 CSV 无法还原"
        enrich(out)
        if splits:
            out["detail_hint"] = ("每公里分段已从 1 Hz GPS 轨迹重建（见 splits）；"
                                  "1 分钟心率在 hr_1min；逐秒心率仍只有本机 record 能给")
        elif hr_pts:
            out["detail_hint"] = ("这次没有 GPS 轨迹（距离 0 的室内课或 App 未生成），"
                                  "已按 5 分钟切出心率段（见 time_splits）；逐秒心率仍只有本机 record 能给")
        return out
    out = _attach_detail(row, rec)
    enrich(out)
    return out


def _z45_map(vhd=None):
    recs, path = scan(vhd)
    out = {}
    for rec in recs:
        if rec.get("error"):
            continue
        z = zones(rec)
        if z:
            out[_row_key_ts(rec["ts"])] = round(
                z["Z4 80-90%"]["pct"] + z["Z5 >90%"]["pct"], 1)
    return out


# ---------------------------------------------------------------- 报告

def weekly(rows, weeks=8):
    buckets = {}
    for r in rows:
        try:
            d = datetime.strptime(r["date"], "%Y-%m-%d").date()
        except (TypeError, ValueError):
            continue
        monday = d - timedelta(days=d.weekday())
        b = buckets.setdefault(monday.isoformat(), {"km": Decimal("0"), "sec": 0, "hr": [], "runs": 0})
        if r.get("distance_km") is not None:
            b["km"] += Decimal(str(r["distance_km"]))
        b["sec"] += r.get("duration_s") or 0
        if r.get("avg_hr"):
            b["hr"].append(r["avg_hr"])
        b["runs"] += 1
    out = []
    for iso in sorted(buckets)[-weeks:]:
        b = buckets[iso]
        out.append({
            "week_start": iso,
            "runs": b["runs"],
            "km": round(float(b["km"]), 2),
            "hours": round(b["sec"] / 3600.0, 2),
            "duration_s": b["sec"],
            "avg_hr": int(round(sum(b["hr"]) / len(b["hr"]))) if b["hr"] else None,
        })
    return out


# ---------------------------------------------------------------- 参数校验

def _int_arg(args, key, default, lo=None, hi=None):
    raw = args.get(key, default)
    if raw is None or raw == "":
        n = default
    else:
        try:
            n = int(str(raw).strip())
        except (TypeError, ValueError):
            raise ServiceError(400, "参数 %s 必须是整数（收到 %r）" % (key, raw),
                               "例如 ?%s=%s" % (key, default), "bad_param")
    if lo is not None and n < lo:
        raise ServiceError(400, "参数 %s 不能小于 %s（收到 %r）" % (key, lo, n),
                           "按范围重新传，例如 ?%s=%s" % (key, default), "bad_param")
    if hi is not None and n > hi:
        raise ServiceError(400, "参数 %s 不能大于 %s（收到 %r）" % (key, hi, n),
                           "按范围重新传，例如 ?%s=%s" % (key, default), "bad_param")
    return n


def _bool_arg(args, key, default=False):
    raw = args.get(key)
    if raw is None or raw == "":
        return default
    if isinstance(raw, bool):
        return raw
    return str(raw).strip().lower() not in ("0", "false", "no", "off")


# ---------------------------------------------------------------- MCP 工具实现

def tool_activities(args):
    days = _int_arg(args, "days", 3650, 0, 36500)
    detail = _bool_arg(args, "detail", False)
    rows, meta = load_csv()
    win = csv_window(rows, days)
    items = []
    for r in win:
        row = dict(r)
        if detail:
            row = _with_detail(row)
        items.append(row)
    return {
        "count": len(items), "total_csv": len(rows), "days": days,
        "source": "activities.csv", "csv": meta["path"],
        "cache": {"hit": meta["hit"], "parse_ms": meta["parse_ms"], "mtime": meta["mtime"]},
        "units": UNITS, "items": items,
    }


def tool_activity(args):
    rows, meta = load_csv()
    if not rows:
        raise ServiceError(404, "activities.csv 里没有记录",
                           "先 POST /cloud/sync 拉云端历史，或 POST /refresh 扫本机镜像",
                           "empty_dataset")
    date = (args.get("date") or "").strip()
    want_time = (args.get("time") or "").strip()
    if date:
        hits = [r for r in rows if r["date"] == date]
        if not hits:
            recent = ", ".join(sorted({r["date"] for r in rows})[-5:])
            raise ServiceError(404, "没有 %s 的记录" % date,
                               "可用日期（最近 5 个）：%s" % recent, "not_found")
        if want_time and len(hits) > 1:
            # 同一天可能有好几节课（例如 2026-09-07 有 4 条）。给了 time 就精确挑那一节，
            # 挑不到再退回「同日内最接近的一条（±5 秒）」，避免前端拿到错的那节课。
            exact = [r for r in hits if (r.get("time") or "") == want_time]
            if exact:
                row = exact[0]
            else:
                def _dt(s):
                    try:
                        return datetime.strptime(s or "", "%H:%M:%S")
                    except (TypeError, ValueError):
                        return None
                want = _dt(want_time)
                near = []
                if want is not None:
                    for r in hits:
                        got = _dt(r.get("time"))
                        if got is not None and abs((got - want).total_seconds()) <= 5:
                            near.append(r)
                row = near[0] if near else hits[-1]
        else:
            row = hits[-1]
    else:
        idx = _int_arg(args, "index", -1)
        try:
            row = rows[idx]
        except IndexError:
            raise ServiceError(404, "index 越界：%s（共 %d 条）" % (idx, len(rows)),
                               "用 index=-1 取最近一次，或 -2 取倒数第二次", "bad_index")
    detail = _bool_arg(args, "detail", True)
    out = dict(row)
    if detail:
        out = _with_detail(out)
    out["units"] = UNITS
    out["cache"] = {"hit": meta["hit"], "parse_ms": meta["parse_ms"]}
    return out


def raw_records(vhd=None):
    recs, path = scan(vhd)
    return [r for r in recs if not r.get("error")], path


_SERIES_RE = re.compile(r"^(\d+)_(\d+)_series\.csv$")


def _series_index():
    """文件名里的 epoch/mode → (日期,时间)，不用读 VHD 也能定位逐秒 CSV。"""
    out = {}
    try:
        names = os.listdir(SERIES_DIR)
    except OSError:
        return out
    for name in names:
        m = _SERIES_RE.match(name)
        if not m:
            continue
        ts, mode = int(m.group(1)), int(m.group(2))
        dt = datetime.fromtimestamp(ts)
        out[(dt.strftime("%Y-%m-%d"), dt.strftime("%H:%M:%S"))] = (
            ts, mode, os.path.join(SERIES_DIR, name))
    return out


def _series_rows(fp):
    rows = []
    with open(fp, "r", encoding=CSV_ENCODING, newline="") as f:
        for r in csv.DictReader(f):
            rows.append({
                "sec": _to_int(r.get("sec")),
                "hr": _to_int(r.get("hr")),
                "cadence": _to_int(r.get("cadence")),
                "stride_cm": _to_int(r.get("stride_cm")),
            })
    return rows


def _series_write(fp, data):
    os.makedirs(os.path.dirname(fp), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".series_", suffix=".tmp", dir=os.path.dirname(fp))
    os.close(fd)
    try:
        with open(tmp, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.writer(f)
            w.writerow(["sec", "hr", "cadence", "stride_cm"])
            for p in data:
                w.writerow([p["sec"], p["hr"], p["cadence"], p["stride_cm"]])
        os.replace(tmp, fp)
    except Exception:
        _unlink_quiet(tmp)
        raise


def tool_series(args):
    rows, meta = load_csv()
    if not rows:
        raise ServiceError(404, "activities.csv 里没有记录",
                           "先 POST /cloud/sync 或 POST /refresh", "empty_dataset")
    date = (args.get("date") or "").strip()
    if date:
        hits = [r for r in rows if r["date"] == date]
        if not hits:
            raise ServiceError(404, "没有 %s 的记录" % date,
                               "可用日期（最近 5 个）：%s" % ", ".join(sorted({r["date"] for r in rows})[-5:]),
                               "not_found")
        row = hits[-1]
    else:
        idx = _int_arg(args, "index", -1)
        try:
            row = rows[idx]
        except IndexError:
            raise ServiceError(404, "index 越界：%s（共 %d 条）" % (idx, len(rows)),
                               "用 index=-1 取最近一次", "bad_index")
    step = _int_arg(args, "step", 5, 1, 3600)
    key = (row["date"], (row["time"] or "")[:8])
    found = _series_index().get(key)
    source = "series-csv"
    fp = None
    data = []
    if found:
        fp = found[2]
        data = _series_rows(fp)
        # 缓存 CSV 只有表头（之前写入时解析失败）→ 丢掉缓存，回落到镜像重建
        if not data:
            found = None
    if not found:
        source = "vhd"
        try:
            idx_map = detail_map()
        except Exception as e:  # noqa: BLE001
            raise ServiceError(503, "逐秒数据不可用：%s" % _zh_reason(e),
                               VHD_HINT + "；已有逐秒 CSV 仍可读", "series_unavailable")
        rec = idx_map.get("%s %s" % key)
        if not rec:
            raise ServiceError(404, "这次记录没有逐秒样本（%s %s）" % key,
                               "云端聚合记录无法还原逐秒；换有本机镜像记录的日期", "series_missing")
        hr = rec.get("hr") or []
        cad = rec.get("cadence") or []
        st = rec.get("stride_cm") or []
        n = min(len(hr), len(cad), len(st))
        data = [{"sec": i + 1, "hr": hr[i], "cadence": cad[i], "stride_cm": st[i]}
                for i in range(n)]
        fp = os.path.join(SERIES_DIR, "%d_%d_series.csv" % (rec["ts"], rec["mode"]))
        _series_write(fp, data)
    if not data:
        raise ServiceError(404, "这次记录的逐秒 CSV 是空的（%s %s）" % key,
                           "重新 POST /refresh 扫镜像后再试", "series_empty")
    points = data[::step]
    return {
        "date": row["date"], "time": row["time"], "samples": len(data),
        "step": step, "points": points, "full_csv": fp, "source": source,
        "csv_rows": meta["rows"], "units": UNITS,
    }


def tool_summary(args):
    weeks = _int_arg(args, "weeks", 8, 1, 520)
    rows, meta = load_csv()
    wk = weekly(rows, weeks)
    total_km = _sum_decimal(rows)
    total_s = sum(r.get("duration_s") or 0 for r in rows)
    zmap, zerr = {}, None
    try:
        zmap = _z45_map()
    except Exception as e:  # noqa: BLE001
        zerr = _zh_reason(e)
    zvals = []
    for r in rows:
        v = zmap.get(_row_key(r))
        if v is not None:
            zvals.append(v)
    out = {
        "runs": len(rows),
        "total_km": total_km,
        "total_km_rounded": round(total_km, 2),
        "total_duration_s": total_s,
        "total_hours": round(total_s / 3600.0, 2),
        "csv_rows": meta["rows"], "cache": {"hit": meta["hit"], "parse_ms": meta["parse_ms"]},
        "weeks": wk,
        "avg_z4_z5_pct": round(sum(zvals) / len(zvals), 1) if zvals else None,
        "z4_z5_source": ("vhd 逐秒 %d 条" % len(zvals)) if zvals else None,
        "units": UNITS,
        "note": ("z4_z5_pct 以档案 HRmax=190 为固定参照（不是本次最大心率），是 >=80% HRmax 的时间占比，不是实验室乳酸阈值；"
                 "≥80% 说明这次基本都是质量强度，没有真正的轻松跑。km 为 Decimal 精确累加，未四舍五入。"),
    }
    if zerr:
        out["zones_error"] = "强度区间不可用：%s" % zerr
        out["zones_hint"] = VHD_HINT
    return out


def tool_refresh(args):
    try:
        recs, path = scan(args.get("vhd"), force=True)
    except Exception as e:  # noqa: BLE001
        raise ServiceError(503, "本机镜像读取失败：%s" % _zh_reason(e),
                           VHD_HINT, "vhd_unavailable")
    try:
        rows, _ = vhd_rows(0)
        target, total = write_csv(rows)
    except ServiceError:
        raise
    except Exception as e:  # noqa: BLE001
        raise ServiceError(500, "回写本地 CSV 失败：%s" % _zh_reason(e),
                           "检查 %s 是否被 Excel 占用后重试" % LOCAL_CSV, "csv_write_failed")
    return {"ok": True, "vhd": path, "vhd_records": len(recs),
            "records_found": len(recs), "local_csv": target, "csv_rows": total,
            "scan_ms": _CACHE["scan_ms"], "authoritative_csv": CSV_PATH,
            "authoritative_rows": load_csv()[1]["rows"] if os.path.exists(CSV_PATH) else 0}


_DETAILS_ALL = {"at": 0.0, "mtime": 0.0, "items": {}}


def local_details_all(args=None):
    """一次返回本机全部记录的明细（每公里分段 / 1 分钟心率 / 5 分钟心率段 / GPS 海拔）。

    给前端「一次请求全量入库」用，避免逐条 /activity?detail=1 往返。
    服务端缓存 5 分钟；VHD 文件 mtime 变化或 force=1 时重建。
    """
    args = args or {}
    vhd = args.get("vhd")
    recs, path = scan(vhd)
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        mtime = 0.0
    now = time.time()
    cache = _DETAILS_ALL
    if (not args.get("force")) and cache["items"] and abs(cache["mtime"] - mtime) < 1e-6 and now - cache["at"] < 300:
        return {"ok": True, "cached": True, "count": len(cache["items"]),
                "vhd": path, "items": cache["items"]}
    rows, _ = vhd_rows(0)
    items = {}
    errors = 0
    for r in rows:
        key = "%s %s" % (r.get("date") or "", r.get("time") or "")
        try:
            items[key] = _with_detail(dict(r), vhd)
        except Exception:  # noqa: BLE001
            errors += 1
    cache.update({"at": now, "mtime": mtime, "items": items})
    return {"ok": True, "cached": False, "count": len(items), "errors": errors,
            "vhd": path, "vhd_records": len(recs), "items": items}


def tool_health(args):
    vhd_path = ML.find_vhd(args.get("vhd"))
    checks = []
    try:
        recs, path = scan(args.get("vhd"))
        vhd_ok, vhd_err = True, None
        checks.append({"name": "vhd", "ok": True, "detail": "%d 条记录" % len(recs)})
    except Exception as e:  # noqa: BLE001
        recs, path = [], vhd_path
        vhd_ok, vhd_err = False, _zh_reason(e)
        checks.append({"name": "vhd", "ok": False, "detail": vhd_err, "hint": VHD_HINT})
    valid = [r for r in recs if not r.get("error")]
    try:
        rows, meta = load_csv()
        csv_ok, csv_err = True, None
        checks.append({"name": "csv", "ok": True, "detail": "%d 行" % len(rows)})
    except ServiceError as e:
        rows, meta = [], {"hit": False, "parse_ms": 0, "mtime": None}
        csv_ok, csv_err = False, e.message
        checks.append({"name": "csv", "ok": False, "detail": e.message, "hint": e.hint})
    except Exception as e:  # noqa: BLE001
        rows, meta = [], {"hit": False, "parse_ms": 0, "mtime": None}
        csv_ok, csv_err = False, _zh_reason(e)
        checks.append({"name": "csv", "ok": False, "detail": csv_err,
                       "hint": "检查 %s 的权限/编码" % CSV_PATH})
    cs = cloud_status()
    return {
        "ok": csv_ok, "degraded": not (vhd_ok and csv_ok),
        "error": csv_err,
        "hint": None if csv_ok else "先 POST /refresh（本机）或 POST /cloud/sync（云端）；确认 activities.csv 在 %s" % CSV_PATH,
        "vhd": path, "vhd_exists": bool(path and os.path.exists(path)),
        "vhd_ok": vhd_ok, "vhd_error": vhd_err,
        "records": len(valid), "scan_ms": _CACHE.get("scan_ms", 0),
        "csv": CSV_PATH, "csv_exists": os.path.exists(CSV_PATH), "csv_rows": len(rows),
        "csv_cache_hit": meta.get("hit"), "csv_parse_ms": meta.get("parse_ms"),
        "series_dir": SERIES_DIR, "series_dir_exists": os.path.isdir(SERIES_DIR),
        "cloud": {"token": cs["has_pass_token"], "logged_in": cs["logged_in"],
                  "user_id": cs["user_id"], "saved_at": cs["saved_at"],
                  "service_token_expired": cs["service_token_expired"]},
        "checks": checks,
        "server": {"name": SERVER_NAME, "version": SERVER_VERSION, "python": sys.version.split()[0]},
        "units": UNITS,
    }


def tool_cloud_status(args):
    return cloud_status()


def tool_cloud_login(args):
    phone = (args.get("phone") or "").strip()
    code = (args.get("code") or "").strip()
    captcha = (args.get("captcha") or "").strip()
    if code:
        return cloud_sms_verify({"code": code})
    if not phone:
        raise ServiceError(400, "需要 phone（可写成 +8613800000000）",
                           "第一次给 phone 发短信；收到短信后带 code 再调一次", "bad_param")
    return cloud_sms_start({"phone": phone, "captcha": captcha})


def tool_cloud_fetch(args):
    tok = MC.load_token()
    if not tok:
        raise ServiceError(401, "云端未登录",
                           "先 POST /cloud/sms/start + /cloud/sms/verify，或 POST /cloud/login",
                           "not_logged_in")
    days = _int_arg(args, "days", 90, 1, 3650)
    try:
        items = MC.fetch_history(tok, days=days)
    except Exception as e:  # noqa: BLE001
        raise ServiceError(502, "云端拉取失败：%s" % _zh_reason(e),
                           "检查网络/代理后重试；若 token 过期先 POST /cloud/refresh", "fetch_failed")
    rows = [r for r in (MC.to_row(it) for it in items) if r]
    base, _ = load_csv()
    target, total = write_csv(base + rows)
    return {"ok": True, "fetched": len(rows), "csv": target, "csv_rows": total,
            "first": rows[:3]}


TOOLS = [
    {"name": "mifit_activities", "description": "列出运动记录（权威源 activities.csv），每条含距离/时长/配速/均心/最大心率/步频/步幅；detail=1 时补本机逐秒分段与心率区间。",
     "inputSchema": {"type": "object", "properties": {
         "days": {"type": "integer", "description": "只返回最近多少天，0 表示全部", "default": 3650},
         "detail": {"type": "boolean", "description": "是否补逐秒细节（默认 false）", "default": False}},
         "additionalProperties": False}},
    {"name": "mifit_activity", "description": "取单次记录的完整指标：每公里配速/心率/步频/步幅分段、心率区间占比。镜像不可用时返回 detail_error + detail_hint。",
     "inputSchema": {"type": "object", "properties": {
         "date": {"type": "string", "description": "YYYY-MM-DD，缺省用最新一次"},
         "index": {"type": "integer", "description": "负数表示倒数第几次，默认 -1"},
         "detail": {"type": "boolean", "default": True}}, "additionalProperties": False}},
    {"name": "mifit_series", "description": "逐秒序列（心跳/步频/步幅），默认每 5 秒抽一点；同时给出完整 CSV 路径。",
     "inputSchema": {"type": "object", "properties": {
         "date": {"type": "string"}, "index": {"type": "integer", "default": -1},
         "step": {"type": "integer", "default": 5}}, "additionalProperties": False}},
    {"name": "mifit_summary", "description": "周汇总：每周次数/公里/小时/均心，以及高强度时间占比（Z4+Z5）。total_km 是未四舍五入的精确值。",
     "inputSchema": {"type": "object", "properties": {"weeks": {"type": "integer", "default": 8}},
                     "additionalProperties": False}},
    {"name": "mifit_refresh", "description": "重新扫描镜像（跑完新手表记录后调用），把结果回写本地 local/activities_local.csv。",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "mifit_health", "description": "自检：镜像是否存在可读、CSV 行数/缓存、token 是否过期、各检查项与中文下一步。",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "mifit_cloud_status", "description": "看云端是否已登录，以及 serviceToken 的 ts/年龄/是否过期与下一步。",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "mifit_cloud_login", "description": "手机号 + 短信验证码登录（小米官方通道，不需要密码/扫码）。第一次只给 phone（可能返回图形验证码地址 captcha_url，把 captcha 一起再发一次）；短信到了给 code 完成登录，落盘 passToken/serviceToken。",
     "inputSchema": {"type": "object", "properties": {
         "phone": {"type": "string", "description": "手机号，建议 +8613800000000 形式"},
         "captcha": {"type": "string", "description": "图形验证码（只有返回 need_captcha 时才需要）"},
         "code": {"type": "string", "description": "收到的短信验证码；第一步不要给"}},
         "additionalProperties": False}},
    {"name": "mifit_cloud_fetch", "description": "从云端拉运动记录并与本机记录合并写 CSV（云端能补上更早的历史）。",
     "inputSchema": {"type": "object", "properties": {"days": {"type": "integer", "default": 90}},
                     "additionalProperties": False}},
    {"name": "mifit_cloud_sync", "description": "一键全量同步云端：运动记录 + 日汇总（睡眠/静息心率/心率/步数/血氧/压力）+ 近 30 天原始窗口。token 过期时先自动续票，失败则返回中文原因与下一步。",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "mifit_cloud_summary", "description": "只读快照：运动总条数、睡眠晚数与 7/28 天均值、静息心率 7/28 天均值、日均步数、1 分钟心率点数/覆盖天数、睡眠 session 数与分期行数、上次同步时间。给面板/图表用，不触发抓取。",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "mifit_cloud_hr", "description": "云端 1 分钟心率序列（最细粒度；1 秒级只有本机 record 有）。给 date 取单日全部点，或给 days 取最近 N 天、step 抽稀。",
     "inputSchema": {"type": "object", "properties": {
         "date": {"type": "string", "description": "YYYY-MM-DD，单日"},
         "days": {"type": "integer", "description": "最近 N 天（默认 1，最大 400）"},
         "step": {"type": "integer", "description": "抽稀步长（默认 1 = 每分钟一点，最大 60）"},
     }, "additionalProperties": False}},
    {"name": "mifit_cloud_sleep", "description": "某一晚的云端睡眠明细：session 列表（含午睡）+ 分期序列（深睡/浅睡/REM/清醒，state 2/3/4/5）。不给 night 取最近一晚。",
     "inputSchema": {"type": "object", "properties": {
         "night": {"type": "string", "description": "YYYY-MM-DD（醒来日期）"},
     }, "additionalProperties": False}},
    {"name": "mifit_cloud_day", "description": "某一天的全景：1 分钟心率曲线 + 静息心率 + 睡眠分期 + 当天运动课次。不给 date 取最近有数据的一天。",
     "inputSchema": {"type": "object", "properties": {
         "date": {"type": "string", "description": "YYYY-MM-DD"},
         "step": {"type": "integer", "description": "心率抽稀步长"},
     }, "additionalProperties": False}},
]

HANDLERS = {
    "mifit_activities": tool_activities,
    "mifit_activity": tool_activity,
    "mifit_series": tool_series,
    "mifit_summary": tool_summary,
    "mifit_refresh": tool_refresh,
    "mifit_health": tool_health,
    "mifit_cloud_status": tool_cloud_status,
    "mifit_cloud_login": tool_cloud_login,
    "mifit_cloud_fetch": tool_cloud_fetch,
    "mifit_cloud_sync": lambda a: cloud_sync(),
    "mifit_cloud_summary": lambda a: cloud_snapshot(),
    "mifit_cloud_hr": lambda a: cloud_hr(a),
    "mifit_cloud_sleep": lambda a: cloud_sleep_night(a),
    "mifit_cloud_day": lambda a: cloud_day(a),
}


# ---------------------------------------------------------------- MCP stdio

def _write(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _text(payload, err=False):
    return {"content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False, indent=2)}],
            "isError": err}


def handle(msg):
    mid = msg.get("id")
    method = msg.get("method")
    params = msg.get("params") or {}
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": params.get("protocolVersion") or PROTOCOL,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        }}
    if method in ("notifications/initialized", "notifications/cancelled"):
        return None
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}}
    if method == "resources/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"resources": []}}
    if method == "prompts/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"prompts": []}}
    if method == "tools/call":
        name = params.get("name")
        fn = HANDLERS.get(name)
        if not fn:
            return {"jsonrpc": "2.0", "id": mid, "result": _text(
                {"ok": False, "error": "unknown tool: %s" % name,
                 "hint": "先调 tools/list 看可用工具名"}, True)}
        try:
            # mifit_cloud.log 会 print 到 stdout；stdio 模式下 stdout 只能承载 JSON-RPC
            with contextlib.redirect_stdout(sys.stderr):
                payload = fn(params.get("arguments") or {})
            return {"jsonrpc": "2.0", "id": mid, "result": _text(payload)}
        except ServiceError as e:
            return {"jsonrpc": "2.0", "id": mid, "result": _text(
                {"ok": False, "error": e.message, "message": e.message,
                 "hint": e.hint, "code": e.code}, True)}
        except Exception as e:  # noqa: BLE001
            return {"jsonrpc": "2.0", "id": mid, "result": _text(
                {"ok": False, "error": "%s: %s" % (type(e).__name__, e),
                 "hint": "看服务端 stderr 的 traceback",
                 "trace": traceback.format_exc()[-1500:]}, True)}
    if mid is None:
        return None
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "method not found: %s" % method}}


def serve_stdio():
    sys.stderr.write("[mifit-mcp] ready (stdio)\n")
    sys.stderr.flush()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        try:
            resp = handle(msg)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            resp = {"jsonrpc": "2.0", "id": msg.get("id"), "error": {"code": -32603, "message": str(e)}}
        if resp:
            _write(resp)


# ---------------------------------------------------------------- 云端会话（免扫码续票）

PASS_JSON = os.path.join(os.path.expanduser("~"), ".mifit_passtoken.json")
SVC_JSON = os.path.join(os.path.expanduser("~"), ".mifit_service_token.json")


def _load(p):
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f) or {}
    except Exception:  # noqa: BLE001
        return {}


def _session():
    import importlib
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    return importlib.import_module("mifit_session")


def _mtime(p):
    try:
        return int(os.path.getmtime(p))
    except Exception:  # noqa: BLE001
        return 0


def _token_state():
    """读三份 token 文件，算 ts/年龄/过期，并给出中文下一步。"""
    now = int(time.time())
    p, s, sess = _load(PASS_JSON), _load(SVC_JSON), _load(SESS_JSON)
    pt = (p.get("passToken") or "").strip()
    svc = (s.get("serviceToken") or "").strip()
    sess_tok = (sess.get("serviceToken") or "").strip()
    svc_ts = _to_int(s.get("ts")) or 0
    sess_ts = _to_int(sess.get("ts")) or 0
    svc_age = (now - svc_ts) if svc_ts > 0 else None
    sess_age = (now - sess_ts) if sess_ts > 0 else None
    svc_expired = (not svc) or svc_ts <= 0 or (svc_age is not None and svc_age > TOKEN_TTL_S)
    sess_expired = (not sess_tok) or sess_ts <= 0 or (sess_age is not None and sess_age > TOKEN_TTL_S)
    if svc_expired:
        if pt:
            nxt = "POST /cloud/refresh 用 passToken 免扫码续票（会同时刷新 work/hlth_session.json）"
        else:
            nxt = "先 POST /cloud/sms/start 手机号发码，再 POST /cloud/sms/verify 交码登录"
    elif sess_expired:
        nxt = "POST /cloud/refresh 续票并重建 hlth 会话（passToken 仍有效）" if pt else \
              "先 POST /cloud/sms/start + /cloud/sms/verify 登录一次"
    else:
        nxt = "无需操作；serviceToken 建议每 7 天内续一次"
    return {
        "has_pass_token": bool(pt), "pass_token": pt, "pass_user_id": p.get("userId"),
        "has_service_token": bool(svc), "service_token": svc,
        "service_token_ts": svc_ts or None, "service_token_age_s": svc_age,
        "service_token_expired": svc_expired,
        "service_token_stale": bool(svc_age is not None and svc_age > TOKEN_TTL_S),
        "hlth_session": bool(sess_tok), "hlth_session_ts": sess_ts or None,
        "hlth_session_age_s": sess_age, "hlth_session_expired": sess_expired,
        "next_step": nxt,
    }


def cloud_status():
    """只读状态：有没有 passToken / serviceToken，是否过期，下一步做什么。"""
    st = _token_state()
    tok = st["pass_token"]
    return {
        "logged_in": st["has_pass_token"],
        "user_id": st["pass_user_id"] or _load(SVC_JSON).get("userId") or _load(SESS_JSON).get("userId") or "",
        "has_pass_token": st["has_pass_token"],
        "has_service_token": st["has_service_token"],
        "pass_token_masked": (tok[:10] + "…" + tok[-6:]) if len(tok) > 20 else tok,
        "can_relogin_without_qr": st["has_pass_token"],
        "saved_at": st["service_token_ts"],
        "service_token_ts": st["service_token_ts"],
        "service_token_age_h": round(st["service_token_age_s"] / 3600.0, 1) if st["service_token_age_s"] is not None else None,
        "service_token_expired": st["service_token_expired"],
        "service_token_stale": st["service_token_stale"],
        "hlth_session_ts": st["hlth_session_ts"],
        "hlth_session_expired": st["hlth_session_expired"],
        "next_step": st["next_step"],
        "note": "passToken 有效时可免扫码续票；serviceToken ts=0/缺失/超过 7 天视为过期。",
    }


def cloud_refresh():
    """用本机已存的 passToken 免密续 serviceToken，并同步 work/hlth_session.json。"""
    p = _load(PASS_JSON)
    tok = (p.get("passToken") or "").strip()
    if not tok:
        return {"ok": False, "code": "no_pass_token",
                "message": "本机没有 passToken，无法免扫码续票",
                "hint": "先 POST /cloud/sms/start 发短信，再 POST /cloud/sms/verify 交码登录一次"}
    try:
        S = _session()
        service_token, info = S.refresh_service_token(tok, p.get("userId"), sid="miothealth")
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "code": "refresh_error",
                "message": "续票请求失败：%s" % _zh_reason(e),
                "hint": "检查网络/代理后重试；仍失败就重新短信登录"}
    if not service_token:
        detail = {k: info.get(k) for k in ("code", "desc", "description")} if isinstance(info, dict) else None
        return {"ok": False, "code": "pass_token_invalid",
                "message": "passToken 已失效（code=%s），需要重新登录" % (info or {}).get("code"),
                "hint": "POST /cloud/sms/start + /cloud/sms/verify 重新登录；登录后 passToken 会更新",
                "detail": detail}
    ts = int(time.time())
    try:
        S.save_json(SVC_JSON, {"serviceToken": service_token, "userId": p.get("userId"), "ts": ts})
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "code": "save_failed",
                "message": "serviceToken 拿到但写盘失败：%s" % _zh_reason(e),
                "hint": "检查 %s 的权限（是否被杀软/只读）后重试" % SVC_JSON}
    sess = _load(SESS_JSON)
    ssec = (info or {}).get("ssecurity") if isinstance(info, dict) else None
    if ssec or sess.get("ssecurity"):
        rec = {
            "serviceToken": service_token,
            "userId": p.get("userId") or sess.get("userId") or "",
            "cUserId": (((info or {}).get("cUserId") if isinstance(info, dict) else None)
                        or sess.get("cUserId") or ""),
            "ssecurity": ssec or sess.get("ssecurity"),
            "ts": ts,
        }
        try:
            os.makedirs(os.path.dirname(SESS_JSON), exist_ok=True)
            S.save_json(SESS_JSON, rec)
            session_note = "已同步 work/hlth_session.json"
        except Exception as e:  # noqa: BLE001
            session_note = "hlth 会话写盘失败：%s" % _zh_reason(e)
    else:
        session_note = "没拿到 ssecurity，work/hlth_session.json 保持原样"
    return {"ok": True, "user_id": p.get("userId"),
            "service_token": service_token[:16] + "…", "ts": ts,
            "session": session_note,
            "message": "免扫码续票成功（serviceToken 已更新）"}


_SYNC_LOCK = threading.Lock()   # 同一时刻只允许一次云端同步，防重复点击叠进程
_SYNC_LAST = {"ts": 0, "result": None}


def _hard_relogin():
    """跑一次 mihlth.py --refresh，重建 hlth 会话（连 cookie jar 一起换）。

    为什么需要它：cloud_refresh() 只换 serviceToken/ssecurity 两个字段，
    hlth 接口认的是会话 cookie（serviceToken/miothealth_serviceToken…）。
    cookie 过期时，文件里 token 再新也照样 401 —— 2026-12-11 实测：
    /cloud/refresh 报 ok，但 daily/raw/sport 三步全 401；跑一次 --refresh 后立刻全绿。
    """
    here = os.path.dirname(os.path.abspath(__file__))
    script = os.path.join(here, "mihlth.py")
    if not os.path.exists(script):
        return {"ok": False, "message": "找不到 mihlth.py：%s" % script}
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
    sinfo = None
    if os.name == "nt":
        sinfo = subprocess.STARTUPINFO()
        sinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        sinfo.wShowWindow = 0
    try:
        p = subprocess.run([sys.executable, "-X", "utf8", script, "--refresh"],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=180,
                           creationflags=flags, startupinfo=sinfo)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "message": "重建会话失败：%s" % _zh_reason(e)}
    tail = [ln for ln in ((p.stdout or "") + (p.stderr or "")).splitlines() if ln.strip()][-3:]
    return {"ok": p.returncode == 0, "message": "hlth 会话已重建" if p.returncode == 0
            else "hlth 会话重建失败（rc=%s）" % p.returncode, "tail": tail}



def _read_csv_rows(path):
    """读云端目录里的 CSV（utf-8-sig，保留原字符串；统计时再转 float）。"""
    if not os.path.exists(path):
        return []
    with open(path, "r", encoding=CSV_ENCODING, newline="") as f:
        out = []
        for raw in csv.DictReader(f):
            row = {}
            for k, v in raw.items():
                if k is None:
                    continue
                row[str(k).strip().lstrip("\ufeff")] = v
            out.append(row)
        return out


def gps_coverage():
    """GPS 轨迹 / 高程的覆盖审计。

    回答三件事，且都基于实测而不是推断：
      1. 本地 GPX 覆盖到哪天为止（上限来自官方导出包的生成日期）
      2. 哪些课次没有轨迹，以及是不是「还没导出来」而不是「根本没记」
      3. 高程到底存不存在（云端 56 字段里的 5 个 height 字段恒 0；GPX 无 <ele>）
    """
    base = os.path.dirname(CSV_PATH)
    gdir = os.path.join(base, "gpx")
    days = {}
    try:
        for n in os.listdir(gdir):
            m = re.match(r"^(\d{4}-\d{2}-\d{2})_(\d+)\.gpx\.gz$", n)
            if m:
                days[m.group(1)] = days.get(m.group(1), 0) + 1
    except FileNotFoundError:
        pass
    raw = os.path.join(base, "raw_export")
    export_dates = sorted({m.group(1) for n in (os.listdir(raw) if os.path.isdir(raw) else [])
                           for m in [re.match(r"^(\d{8})_", n)] if m})
    try:
        acts, _meta = load_csv()
    except ServiceError:
        acts = []
    have = [r for r in acts if r.get("date") in days]
    miss = [r for r in acts if r.get("date") not in days]
    latest_gpx = max(days) if days else None
    return {
        "gpx_files": len(days) and sum(days.values()) or 0,
        "gpx_days": len(days),
        "gpx_first": min(days) if days else None,
        "gpx_last": latest_gpx,
        "export_package_dates": export_dates,
        "activities": len(acts),
        "with_gpx": len(have),
        "without_gpx": len(miss),
        "coverage_pct": round(100.0 * len(have) / len(acts), 1) if acts else 0.0,
        "without_gpx_recent": [{"date": r.get("date"), "time": r.get("time"),
                                "km": r.get("distance_km")} for r in miss[-10:]],
        "elevation_available": False,
        "elevation_note": ("小米这条链路没有高程：云端 sport_record 的 "
                           "avg_height/max_height/min_height/rise_height/fall_height "
                           "在全部 34 条近期记录里恒为 0，导出的 GPX 也只有 lat/lon/time、"
                           "没有 <ele>。所以坡度无法从任何现有来源得到"),
        "gpx_has_ele": False,
        "hint": ("GPX 只到 %s（那是官方导出包的生成日期）。之后的课次看不到轨迹，"
                 "是导出包还没更新，不能据此判断当天有没有开 GPS" % latest_gpx)
                if latest_gpx else "没有找到任何 GPX 文件",
    }


def cloud_snapshot():
    """云端 + 官方导出包合并后的数据快照（只读，供插件面板显示）。

    2026-11-17 升级：睡眠改用导出包的分期汇总 export/sleep_nights.csv
    （有深睡/REM/清醒占比），比原先 cloud/daily_sleep.csv 只有合计时长信息更全；
    两个文件都在时以 sleep_nights 为准，缺则回退 daily_sleep。
    """
    base = os.path.dirname(CSV_PATH)
    try:
        acts, meta = load_csv()
    except ServiceError as e:
        return {"ok": False, "code": e.code, "message": e.message, "hint": e.hint,
                "activities": 0}
    nights = _read_csv_rows(os.path.join(base, "export", "sleep_nights.csv"))
    sleep = _read_csv_rows(os.path.join(base, "cloud", "daily_sleep.csv"))
    hr = _read_csv_rows(os.path.join(base, "cloud", "daily_hr.csv"))
    steps = _read_csv_rows(os.path.join(base, "cloud", "daily_steps.csv"))
    load = _read_csv_rows(os.path.join(base, "export", "daily_training_load.csv"))

    def avg(rows, col, n):
        vals = []
        for r in rows[-n:]:
            v = _to_float(r.get(col))
            if v is not None and v > 0:
                vals.append(v)
        return round(sum(vals) / len(vals), 1) if vals else None

    dates = [r["date"] for r in acts if r.get("date")]
    staged = [n for n in nights if _to_float(n.get("has_stages")) == 1]
    out = {
        "ok": True,
        "activities": len(acts),
        "first_date": min(dates) if dates else "",
        "last_date": max(dates) if dates else "",
        "gpx_tracks": sum(1 for r in acts if _to_float(r.get("has_gpx")) == 1),
        "gpx_points": sum(int(_to_float(r.get("gpx_points")) or 0) for r in acts),
        "load_days": len(load),
        "week_load_sum": _to_float(load[-1].get("week_load_sum")) if load else None,
        "resting_hr_7d": avg(hr, "avg_rhr", 7),
        "resting_hr_28d": avg(hr, "avg_rhr", 28),
        "steps_7d": avg(steps, "steps", 7),
        "last_sync": _SYNC_LAST.get("ts") or _mtime(CSV_PATH),
        "units": UNITS,
    }
    if nights:
        out.update({
            "sleep_nights": len(nights),
            "sleep_staged_nights": len(staged),
            "sleep_7d_h": round((avg(nights, "asleep_min", 7) or 0) / 60, 2),
            "sleep_28d_h": round((avg(nights, "asleep_min", 28) or 0) / 60, 2),
            "sleep_deep_28d_pct": avg(staged[-28:], "deep_pct", 28),
            "sleep_rem_28d_pct": avg(staged[-28:], "rem_pct", 28),
            "sleep_awake_28d_pct": avg(staged[-28:], "awake_pct", 28),
        })
    else:
        out.update({
            "sleep_nights": len(sleep),
            "sleep_staged_nights": 0,
            "sleep_7d_h": avg(sleep, "duration_h", 7),
            "sleep_28d_h": avg(sleep, "duration_h", 28),
            "sleep_score_7d": avg(sleep, "score", 7),
        })
    # ---- 2026-11-17 新增：云端「最细」数据（cloud_finest/）
    fine = os.path.join(base, "cloud_finest")
    hr1 = _read_csv_rows(os.path.join(fine, "heart_rate_1min.csv"))
    if hr1:
        days = sorted({r.get("time", "")[:10] for r in hr1 if r.get("time")})
        out.update({
            "hr_1min_points": len(hr1),
            "hr_1min_days": len(days),
            "hr_1min_first": days[0] if days else "",
            "hr_1min_last": days[-1] if days else "",
            "hr_1min_source": "cloud_finest/heart_rate_1min.csv",
        })
    slp_c = _read_csv_rows(os.path.join(fine, "sleep_nights_cloud.csv"))
    stg_c = _read_csv_rows(os.path.join(fine, "sleep_stages_cloud.csv"))
    if slp_c:
        out.update({
            "sleep_sessions": len(slp_c),
            "sleep_session_days": len({r.get("night") for r in slp_c if r.get("night")}),
            "sleep_stage_rows": len(stg_c),
        })
    for key, fname in (("spo2_points", "spo2.csv"), ("stress_points", "stress.csv"),
                       ("rhr_points", "resting_heart_rate.csv")):
        rows = _read_csv_rows(os.path.join(fine, fname))
        if rows:
            out[key] = len(rows)
    # ---- 2026-11-17 二轮：把剩下 7 个 key 也纳入快照（步骤/卡路里/强度/站立/摄氧量/负荷/活力）
    fine_chips = {}
    # 先把前三个「已有独立字段」的也放进来，让面板能一次列全 13 类
    for label, fname in (("心率 1 分钟", "heart_rate_1min.csv"),
                         ("睡眠分期", "sleep_stages_cloud.csv"),
                         ("血氧", "spo2.csv"), ("压力", "stress.csv"),
                         ("静息心率", "resting_heart_rate.csv")):
        rows = _read_csv_rows(os.path.join(fine, fname))
        if rows:
            fine_chips[label] = len(rows)
    for key, fname, label in (
            ("steps_points", "steps.csv", "步数 1 分钟"),
            ("calories_points", "calories.csv", "卡路里 1 分钟"),
            ("intensity_points", "intensity.csv", "活动强度"),
            ("stand_points", "valid_stand.csv", "有效站立"),
            ("vo2max_days", "vo2_max.csv", "最大摄氧量"),
            ("load_points", "training_load.csv", "训练负荷"),
            ("vitality_days", "vitality.csv", "活力值"),
            ("single_hr_points", "single_heart_rate.csv", "点测心率"),
    ):
        rows = _read_csv_rows(os.path.join(fine, fname))
        if rows:
            out[key] = len(rows)
            fine_chips[label] = len(rows)
    try:
        out["gps"] = gps_coverage()
    except Exception:  # noqa: BLE001  覆盖率算不出来不该拖垮整个快照
        out["gps"] = None
    if fine_chips:
        out["fine_keys"] = fine_chips
        out["fine_keys_note"] = ("云端 13 个可用 key 的已落盘行数；其余 67 个 key（HRV / 睡眠明细 / "
                                 "体温 / 呼吸率 / 跑姿等）服务端返回空数组，就是没有")
    # 点测心率是「点测」不是连续记录：把最长连续片段点数算出来，防止被当成逐秒源
    sh = _read_csv_rows(os.path.join(fine, "single_heart_rate.csv"))
    if sh:
        stamps = []
        for r in sh:
            try:
                stamps.append(datetime.strptime(r.get("time") or "", "%Y-%m-%d %H:%M:%S"))
            except (TypeError, ValueError):
                continue
        stamps.sort()
        best = cur = 1 if stamps else 0
        for a, b in zip(stamps, stamps[1:]):
            if (b - a).total_seconds() <= 5:
                cur += 1
                best = max(best, cur)
            else:
                cur = 1
        out["single_hr_longest_run"] = best
        out["single_hr_note"] = ("点测心率：按需单次测量，不是连续记录；最长连续片段仅 %d 点，"
                                 "不能当逐秒心率源" % best)
    # ---- 心率变异代理指标（1 分钟心率算的，不是真 HRV；见 scripts/hrv_proxy.py 头注释）
    hv = _read_csv_rows(os.path.join(base, "export", "hrv_proxy.csv"))
    if hv:
        def havg(col, n):
            vals = []
            for r in hv[-n:]:
                v = _to_float(r.get(col))
                if v is not None:
                    vals.append(v)
            return round(sum(vals) / len(vals), 2) if vals else None
        out.update({
            "hrv_proxy_nights": len(hv),
            "hrv_proxy_note": "1 分钟心率算的分钟级波动，不是 R-R 间期的真 HRV；绝对值不可与文献 RMSSD 比较",
            "hrv_sleep_hr_7d": havg("hr_sleep_mean", 7),
            "hrv_sleep_hr_28d": havg("hr_sleep_mean", 28),
            "hrv_sd_7d": havg("hr_sleep_sd", 7),
            "hrv_sd_28d": havg("hr_sleep_sd", 28),
            "hrv_rmssd_proxy_7d": havg("hr_rmssd_proxy", 7),
            "hrv_rmssd_proxy_28d": havg("hr_rmssd_proxy", 28),
            "hrv_orthostatic_7d": havg("hr_orthostatic", 7),
            "hrv_orthostatic_28d": havg("hr_orthostatic", 28),
        })
    return out


# ---- 细粒度数据读取（给 /cloud/hr、/cloud/sleep、/cloud/day 用） ----

def _fine_dir():
    return os.path.join(os.path.dirname(CSV_PATH), "cloud_finest")


_HR_CACHE = {"key": None, "byday": {}}


def _hr_by_day():
    """把 16 万点 1 分钟心率按天索引一次，之后按天 O(1) 取。"""
    p = os.path.join(_fine_dir(), "heart_rate_1min.csv")
    if not os.path.exists(p):
        return {}
    sig = (os.path.getmtime(p), os.path.getsize(p))
    if _HR_CACHE["key"] == sig:
        return _HR_CACHE["byday"]
    byday = {}
    for r in _read_csv_rows(p):
        t = r.get("time") or ""
        d = t[:10]
        bpm = _to_float(r.get("bpm"))
        if not d or bpm is None:
            continue
        hhmm = t[11:16]
        byday.setdefault(d, []).append([hhmm, int(bpm)])
    _HR_CACHE["key"] = sig
    _HR_CACHE["byday"] = byday
    return byday


def finest_coverage():
    """本机「最细」数据覆盖到哪一天。

    GET /cloud/finest
    用来区分两种情况：「这天真的没有心率」还是「本机没补拉」。后者在面板上不该
    显示成「手环没戴或没同步」。
    """
    fine = _fine_dir()
    p = os.path.join(fine, "heart_rate_1min.csv")
    out = {"ok": True, "dir": fine, "heart_rate": {"exists": os.path.exists(p)}}
    if os.path.exists(p):
        st = os.stat(p)
        byday = _hr_by_day()
        days = sorted(byday.keys())
        out["heart_rate"].update({
            "first_date": days[0] if days else None,
            "last_date": days[-1] if days else None,
            "days": len(days),
            "points": sum(len(v) for v in byday.values()),
            "mtime": int(st.st_mtime),
            "stale_hours": round((time.time() - st.st_mtime) / 3600.0, 1),
        })
    # 睡眠分期覆盖：客户端「这一天」用它说明「本地分期已补到哪晚」。
    sp = os.path.join(fine, "sleep_nights_cloud.csv")
    out["sleep"] = {"exists": os.path.exists(sp)}
    if os.path.exists(sp):
        try:
            rows = [r for r in _read_csv_rows(sp) if r.get("night")]
            nights = sorted({r["night"] for r in rows})
            stp = os.stat(sp)
            out["sleep"].update({
                "first_night": nights[0] if nights else None,
                "last_night": nights[-1] if nights else None,
                "nights": len(nights),
                "staged_nights": sum(1 for r in rows if str(r.get("stage_count") or "0") not in ("", "0")),
                "mtime": int(stp.st_mtime),
                "stale_hours": round((time.time() - stp.st_mtime) / 3600.0, 1),
            })
        except Exception:
            pass
    # 其余 11 个 key 的覆盖（2026-12-11 审计：原来没人看，全部停更也没人知道）
    others = {}
    for k in ("steps", "calories", "intensity", "spo2", "stress", "vo2_max",
              "training_load", "vitality", "valid_stand", "resting_heart_rate",
              "single_heart_rate"):
        fp = os.path.join(fine, k + ".csv")
        item = {"exists": os.path.exists(fp)}
        if item["exists"]:
            try:
                rows = _read_csv_rows(fp)
                times = [r.get("time") or "" for r in rows]
                stk = os.stat(fp)
                item.update({
                    "rows": len(rows),
                    "last_date": max(times)[:10] if times else None,
                    "mtime": int(stk.st_mtime),
                    "stale_hours": round((time.time() - stk.st_mtime) / 3600.0, 1),
                })
            except Exception:
                pass
        others[k] = item
    out["others"] = others
    return out


def cloud_finest_pull(days=14, only="heart_rate", incremental=True):
    """补拉云端最细数据（默认增量：接上本地 CSV 的最新时间，几秒钟）。

    POST /cloud/finest  {"days": 14, "only": "heart_rate", "incremental": true}
    incremental=false 时按 days 窗口整段重拉（慢，1 天也要 1~2 分钟）。
    """
    try:
        days = max(1, min(366, int(days or 14)))
    except (TypeError, ValueError):
        days = 14
    only = (only or "heart_rate").strip() or "heart_rate"
    here = os.path.dirname(os.path.abspath(__file__))
    # 依次找：环境变量指定 → 服务目录同层 → 服务目录的上级 scripts/ → 数据根下 scripts/
    cands = []
    if os.environ.get("MIFIT_PULL_SCRIPT"):
        cands.append(os.environ["MIFIT_PULL_SCRIPT"])
    cands += [
        os.path.join(here, "pull_finest.py"),
        os.path.join(os.path.dirname(here), "scripts", "pull_finest.py"),
        os.path.join(os.path.dirname(os.path.dirname(here)), "scripts", "pull_finest.py"),
    ]
    try:
        base = os.path.dirname(os.path.abspath(ML.OUT_DEFAULT))
        for _ in range(5):
            cands.append(os.path.join(base, "scripts", "pull_finest.py"))
            parent = os.path.dirname(base)
            if parent == base:
                break
            base = parent
    except Exception:
        pass
    script = next((c for c in cands if c and os.path.exists(c)), "")
    if not script:
        raise ServiceError(500, "找不到 pull_finest.py",
                           "把它放到数据根的 scripts/，或用环境变量 MIFIT_PULL_SCRIPT 指过去；找过：%s"
                           % " | ".join(c for c in cands if c), "missing_script")
    cmd = [sys.executable, "-X", "utf8", script, "--only", only,
           "--days", str(days), "--minute-days", str(days)]
    if incremental:
        cmd.append("--incremental")
    t0 = time.time()
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
    sinfo = None
    if os.name == "nt":
        sinfo = subprocess.STARTUPINFO()
        sinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        sinfo.wShowWindow = 0
    try:
        child_env = dict(os.environ)
        # 供插件自带的 scripts/pull_finest.py 定位数据根（优先于当前工作目录）
        child_env["MIFIT_EXPORT"] = os.path.dirname(os.path.abspath(ML.OUT_DEFAULT))
        child_env["MIFIT_HOME"] = os.path.dirname(os.path.dirname(os.path.dirname(child_env["MIFIT_EXPORT"])))
        p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=900, env=child_env,
                           creationflags=flags, startupinfo=sinfo)
    except subprocess.TimeoutExpired:
        raise ServiceError(504, "补拉超时（>15 分钟）", "云端限速或网络慢，稍后再试", "timeout")
    text = ((p.stdout or "") + "\n" + (p.stderr or "")).strip()
    tail = [ln for ln in text.splitlines() if ln.strip()][-6:]
    out = {
        "ok": p.returncode == 0,
        "exit": p.returncode,
        "seconds": round(time.time() - t0, 1),
        "days": days,
        "only": only,
        "incremental": bool(incremental),
        "tail": tail,
        "coverage": finest_coverage(),
    }
    if p.returncode != 0:
        out["error"] = text[-400:] or ("pull_finest 退出码 %s" % p.returncode)
    return out


def cloud_hr(q):
    """某天（或最近 N 天）的 1 分钟心率序列。

    GET /cloud/hr?date=2026-11-16           单日全部点
    GET /cloud/hr?days=7&step=5             最近 7 天，每 5 分钟取一点
    """
    byday = _hr_by_day()
    if not byday:
        raise ServiceError(404, "还没有 1 分钟心率数据",
                           "先跑 scripts\\pull_finest.py --only heart_rate --days 400",
                           "no_hr_1min")
    date = (q.get("date") or "").strip()
    days = _int_arg(q, "days", 1, 1, 400)
    step = _int_arg(q, "step", 1, 1, 60)
    if date:
        days_list = [date] if date in byday else []
        if not days_list:
            near = sorted(byday)[-7:]
            raise ServiceError(404, "这一天没有心率数据：%s" % date,
                               "最近有数据的日期：%s" % ", ".join(near), "no_such_day")
    else:
        days_list = sorted(byday)[-days:]

    series = []
    for d in days_list:
        pts = byday[d]
        if step > 1:
            pts = pts[::step]
        series.append({"date": d, "points": pts, "n": len(pts)})
    allbpm = [p[1] for s in series for p in s["points"]]
    return {
        "ok": True,
        "unit": "bpm",
        "interval_min": step,
        "days": series,
        "total_points": len(allbpm),
        "bpm_min": min(allbpm) if allbpm else None,
        "bpm_max": max(allbpm) if allbpm else None,
        "source": "cloud_finest/heart_rate_1min.csv",
        "note": "云端原始粒度是 1 分钟（不是 1 秒）；1 秒级只有本机 record 能给",
    }


def cloud_sleep_night(q):
    """某一晚的睡眠分期明细。

    GET /cloud/sleep?night=2026-11-16
    GET /cloud/sleep                    最近一晚
    """
    fine = _fine_dir()
    nights = _read_csv_rows(os.path.join(fine, "sleep_nights_cloud.csv"))
    if not nights:
        raise ServiceError(404, "还没有云端睡眠数据",
                           "先跑 scripts\\pull_finest.py --only sleep --days 400",
                           "no_cloud_sleep")
    stages = _read_csv_rows(os.path.join(fine, "sleep_stages_cloud.csv"))
    want = (q.get("night") or "").strip()
    if want:
        sel = [r for r in nights if r.get("night") == want]
        if not sel:
            near = sorted({r.get("night") for r in nights if r.get("night")})[-7:]
            raise ServiceError(404, "这一晚没有数据：%s" % want,
                               "最近有数据的夜晚：%s" % ", ".join(near), "no_such_night")
    else:
        last = max(r.get("night") or "" for r in nights)
        sel = [r for r in nights if r.get("night") == last]

    segs = [r for r in stages if r.get("night") == sel[0].get("night")]
    return {
        "ok": True,
        "night": sel[0].get("night"),
        "sessions": [{k: v for k, v in s.items() if v not in ("", None)} for s in sel],
        "session_count": len(sel),
        "stages": [{"start": s.get("start"), "end": s.get("end"),
                    "seconds": _to_float(s.get("seconds")),
                    "state": s.get("state")} for s in segs],
        "stage_count": len(segs),
        "source": "cloud_finest/sleep_*_cloud.csv",
        "note": "state: 2=深睡 3=浅睡 4=REM 5=清醒；一天可能有多个 session（含午睡）",
    }


def _gpx_points_for(date, time_hint=""):
    """取某天那条轨迹的经纬度点（解 gz 后用正则，1 Hz 不需要完整 XML 解析）。

    返回 [{"t": "HH:MM:SS", "lat": .., "lon": ..}, …]；没有轨迹返回 []。
    """
    idx_path = os.path.join(EXPORT_DIR, "export", "track_index.csv")
    rows = _read_csv_rows(idx_path)
    if not rows:
        return []
    cands = [r for r in rows if (r.get("date") or "") == date]
    if not cands:
        return []
    pick = cands[0]
    if time_hint:
        want = str(time_hint)[-8:]
        for r in cands:
            if str(r.get("time") or "")[-8:] == want:
                pick = r
                break
    fname = pick.get("file") or ""
    path = os.path.join(EXPORT_DIR, "gpx", fname)
    if not fname or not os.path.exists(path):
        return []
    import gzip
    import re as _re
    try:
        raw = gzip.open(path, "rb").read().decode("utf-8", "replace")
    except Exception:
        return []
    out = []
    pat = _re.compile(r'<trkpt lat="([-\d.]+)" lon="([-\d.]+)">\s*<time>([^<]+)</time>')
    for m in pat.finditer(raw):
        t = m.group(3)
        out.append({"t": t[11:19], "lat": float(m.group(1)), "lon": float(m.group(2))})
    return out


def cloud_day(q):
    """某一天的全景：心率曲线 + 睡眠分期 + 当天课次 + GPS 轨迹。

    GET /cloud/day?date=2026-11-16
    """
    date = (q.get("date") or "").strip()
    if not date:
        byday = _hr_by_day()
        date = sorted(byday)[-1] if byday else ""
    if not date:
        raise ServiceError(404, "没有可用的日期", "先拉 1 分钟心率", "no_day")

    out = {"ok": True, "date": date}
    try:
        hr = cloud_hr({"date": date, "step": q.get("step") or 1})
        out["hr"] = {"n": hr["total_points"], "points": hr["days"][0]["points"],
                     "bpm_min": hr["bpm_min"], "bpm_max": hr["bpm_max"]}
    except ServiceError as e:
        out["hr"] = {"error": e.message}

    fine = _fine_dir()
    rhr = [r for r in _read_csv_rows(os.path.join(fine, "resting_heart_rate.csv"))
           if (r.get("date") or "") == date]
    out["resting_hr"] = _to_float(rhr[0]["bpm"]) if rhr else None

    stages = [r for r in _read_csv_rows(os.path.join(fine, "sleep_stages_cloud.csv"))
              if r.get("night") == date]
    out["sleep_stages"] = [{"start": s.get("start"), "end": s.get("end"),
                            "seconds": _to_float(s.get("seconds")),
                            "state": s.get("state")} for s in stages]
    out["sleep_stage_count"] = len(stages)

    # 一夜可能分成多段（中途醒来再睡，后一段常常没有分期数据）。
    # 只分期里那一段会严重低估总睡眠 —— 2026-12-13 实测：01:06-05:59(293min 有分期)
    # + 07:00-09:39(159min 无分期) = 452min，只看 stages 会报成 4.9 h。
    nights = [r for r in _read_csv_rows(os.path.join(fine, "sleep_nights_cloud.csv"))
              if (r.get("night") or "") == date]
    segs = []
    for r in nights:
        segs.append({
            "bedtime": r.get("bedtime"), "wake": r.get("wake"),
            "duration_min": _to_float(r.get("duration_min")),
            "staged": bool((r.get("stage_count") or "0").strip() not in ("", "0")),
        })
    segs.sort(key=lambda x: x.get("bedtime") or "")
    out["sleep_sessions"] = segs
    out["sleep_session_count"] = len(segs)
    tot = sum((x.get("duration_min") or 0) for x in segs)
    out["sleep_total_min"] = int(round(tot))
    out["sleep_total_h"] = round(tot / 60.0, 2)
    out["sleep_sum_note"] = ("睡眠总时长 = 该夜全部段落之和（含没有分期数据的段落）；"
                             "sleep_stages 只有带分期的段落，不能拿来当总睡眠。")

    acts = []
    try:
        rows, _ = load_csv()
        acts = [r for r in rows if r.get("date") == date]
    except ServiceError:
        acts = []
    out["activities"] = acts

    # 轨迹：只在当天有课次时才去解 gz（1 Hz 全量解压是几百毫秒级，按需做）。
    # 同一天可能有多节课（含没有 GPS 的 HIIT），优先取 has_gpx=1 的那节。
    if acts:
        withg = [a for a in acts if str(a.get("has_gpx") or "") in ("1", "1.0", "True")]
        pick = withg[0] if withg else acts[0]
        pts = _gpx_points_for(date, pick.get("time") or "")
        out["track"] = {"points": pts, "n": len(pts),
                        "activity_time": pick.get("time")} if pts else None
    else:
        out["track"] = None
    return out



def cloud_sync():
    """一键同步：运动记录 + 日汇总（睡眠/心率/步数）+ 近 30 天原始窗口。

    2026-11-29 改造（后台静默 + 增量 + 并行）：
      1. 子进程显式 CREATE_NO_WINDOW / SW_HIDE：同步全程不弹黑窗、不抢焦点。
      2. 三步并行：写的是不同文件（activities.csv / daily_* / cloud_raw），互不覆盖。
      3. 三步各自增量：日汇总以已有 daily_all.json 打底、翻到没新行就停；
         原始窗口只补上次同步之后的部分，并与已有 JSON 合并，30 天档案不缩水。
      4. 同一时刻只允许一次同步；重复点击返回 busy，不再叠出更多 python 进程。
    """
    import subprocess
    from concurrent.futures import ThreadPoolExecutor

    if not _SYNC_LOCK.acquire(blocking=False):
        return {"ok": False, "code": "busy",
                "message": "已有一次云端同步在跑，等它结束再点",
                "hint": "面板上的耗时还在走，说明没卡死；重复点击不会再叠进程"}
    try:
        st = _token_state()
        if st["service_token_expired"]:
            refreshed = cloud_refresh()
            if not refreshed.get("ok"):
                return {"ok": False, "code": "token_expired",
                        "message": "云端 token 已失效，未开始同步：%s" % refreshed.get("message"),
                        "hint": refreshed.get("hint"), "refresh": refreshed}
        script_dir = os.path.dirname(os.path.abspath(__file__))
        py = sys.executable
        jobs = [
            # 顺序有讲究：最便宜的 daily 先跑，把当日汇总先落盘；
            # 然后是 raw（13 个 key 的小请求），最后是最慢的 sport（6 页运动记录）。
            ("daily", [py, "-X", "utf8", os.path.join(script_dir, "mifit_health.py"), "--pull"]),
            ("raw", [py, "-X", "utf8", os.path.join(script_dir, "mifit_cloud_pull.py"),
                     "--days", "30"]),
            ("sport", [py, "-X", "utf8", os.path.join(script_dir, "mihlth.py"),
                       "--sport", "--limit", "50"]),
        ]
        # Windows: 无控制台的父进程直接 CreateProcess 一个控制台程序，系统会新开 conhost 黑窗。
        # windowsHide 只盖住 python 自己，盖不住 python 再拉起的子进程，所以这里必须显式关窗。
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
        sinfo = None
        if os.name == "nt":
            sinfo = subprocess.STARTUPINFO()
            sinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            sinfo.wShowWindow = 0  # SW_HIDE

        def _run(job):
            name, cmd = job
            t0 = time.time()
            try:
                p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                                   errors="replace", timeout=900,
                                   creationflags=flags, startupinfo=sinfo)
                tail = [ln for ln in (p.stdout or "").strip().splitlines() if ln][-3:]
                step = {"step": name, "rc": p.returncode, "tail": tail,
                        "elapsed_ms": int((time.time() - t0) * 1000)}
                if p.returncode != 0:
                    step["err"] = [ln for ln in (p.stderr or "").strip().splitlines() if ln][-6:]
                    step["hint"] = ("看这一步的 stderr；token 过期就先 POST /cloud/refresh。"
                                    "单步失败不会清掉已有数据。")
                return step
            except Exception as e:  # noqa: BLE001
                return {"step": name, "rc": -1, "err": _zh_reason(e),
                        "elapsed_ms": int((time.time() - t0) * 1000),
                        "hint": "检查网络/代理；或用 --refresh 单独重试这一步"}

        t0 = time.time()
        # 串行而不是并行：同一个 token 并发打小米接口会互相排队，
        # 2026-12-09 实测 并行 11.4 s / 串行 7.4 s（sport 4.5 + raw 2.2 + daily 0.7）。
        steps = [_run(job) for job in jobs]
        # 只在真正吃到 401 时才续票 —— _token_state() 的 7 天 TTL 只是保守估计：
        # 2026-12-06 实测 serviceToken 才 3 天就被 hlth 接口判 401，而 TTL 还显示「没过期」，
        # 于是同步整轮失败、面板上只看到「同步失败」。这里按实际回包反应，续一次再重跑那几步。
        def _is_401(step):
            blob = " ".join((step.get("err") or []) + (step.get("tail") or []))
            return ("401" in blob) or ("Unauthorized" in blob)

        auto_refresh = None
        bad401 = [s for s in steps if s.get("rc") != 0 and _is_401(s)]
        if bad401:
            # 先做一次「硬续期」：mihlth.py --refresh 会重登并把 cookie jar 一起换掉。
            # 只调 cloud_refresh() 不够——它只改 serviceToken 字段，旧 cookie 仍被判 401。
            auto_refresh = cloud_refresh()
            hard = _hard_relogin()
            if auto_refresh.get("ok"):
                retry_names = {s["step"] for s in bad401}
                retry_jobs = [j for j in jobs if j[0] in retry_names]
                with ThreadPoolExecutor(max_workers=max(1, len(retry_jobs))) as ex:
                    again = list(ex.map(_run, retry_jobs))
                by_name = {s["step"]: s for s in again}
                steps = [by_name.get(s["step"], s) for s in steps]
            auto_refresh["hard"] = hard
            if not hard.get("ok"):
                auto_refresh["message"] = (auto_refresh.get("message") or "") + "；" + hard.get("message", "")
        # 附加两步：补拉 1 分钟心率 + 睡眠分期（cloud_finest）。原三步不含它们，
        # 导致 hr_1min 落后 1–2 天、睡眠分期停在导出包日期（2026-12-02 实测停更）。
        # 增量模式只补本地最后一点之后的部分；任一失败只标记该步，不影响其他步。
        for fkey, fdays, ftitle in (("heart_rate", 3, "心率 1 分钟"), ("sleep", 7, "睡眠分期")):
            try:
                fr = cloud_finest_pull(days=fdays, only=fkey, incremental=True)
                fstep = {"step": "finest:" + fkey, "rc": 0 if fr.get("ok") else 1,
                         "tail": (fr.get("tail") or [])[-3:],
                         "elapsed_ms": int(float(fr.get("seconds") or 0) * 1000)}
                if not fr.get("ok"):
                    fstep["err"] = [fr.get("error") or (ftitle + " 失败")]
                    fstep["hint"] = "单独重试 POST /cloud/finest；失败不影响其他步骤已落盘的数据"
                steps.append(fstep)
            except ServiceError as e:
                if getattr(e, "code", "") == "missing_script":
                    # 可移植性：别的机器没有 scripts/pull_finest.py 时跳过最细数据，
                    # 不算失败（云端每日数据仍可用），也不要吓用户。
                    steps.append({"step": "finest:" + fkey, "rc": 0, "skipped": True,
                                  "err": [], "elapsed_ms": 0,
                                  "hint": "未安装 scripts/pull_finest.py，已跳过最细数据（不影响其他步骤）"})
                else:
                    steps.append({"step": "finest:" + fkey, "rc": -1, "err": [_zh_reason(e)],
                                  "elapsed_ms": 0, "hint": "单独重试 POST /cloud/finest"})
            except Exception as e:  # noqa: BLE001
                steps.append({"step": "finest:" + fkey, "rc": -1, "err": [_zh_reason(e)],
                              "elapsed_ms": 0, "hint": "单独重试 POST /cloud/finest"})

        # 其余 11 个 key（步数/卡路里/强度/血氧/压力/静息心率/VO2max/负荷/活力/站立/点测心率）
        # 原来根本不在同步链路里：2026-12-11 审计时全部停在 11-16/17。
        # 每 7 天刷一次，窗口 30 天 + 本地合并，既补新数据又不截断更早的历史。
        FINE_OTHERS = ("steps", "calories", "intensity", "spo2", "stress")
        FINE_DAILY = ("vo2_max", "training_load", "vitality", "valid_stand",
                      "resting_heart_rate", "single_heart_rate")
        try:
            stale = False
            for k in FINE_OTHERS + FINE_DAILY:
                p = os.path.join(_fine_dir(), k + ".csv")
                if not os.path.exists(p) or (time.time() - os.path.getmtime(p)) > 7 * 86400:
                    stale = True
                    break
            if not stale:
                steps.append({"step": "finest:others", "rc": 0, "skipped": True,
                              "elapsed_ms": 0,
                              "hint": "11 个明细 key 都在 7 天内，跳过"})
            else:
                t1 = time.time()
                fo = cloud_finest_pull(days=10, only=",".join(FINE_OTHERS + FINE_DAILY),
                                       incremental=True)
                ostep = {"step": "finest:others", "rc": 0 if fo.get("ok") else 1,
                         "tail": (fo.get("tail") or [])[-3:],
                         "elapsed_ms": int(float(fo.get("seconds") or 0) * 1000)}
                if not fo.get("ok"):
                    ostep["err"] = [fo.get("error") or "11 个明细 key 刷新失败"]
                    ostep["hint"] = "单独重试 POST /cloud/finest only=steps,calories,intensity,spo2,stress"
                steps.append(ostep)
        except ServiceError as e:
            if getattr(e, "code", "") == "missing_script":
                steps.append({"step": "finest:others", "rc": 0, "skipped": True,
                              "err": [], "elapsed_ms": 0,
                              "hint": "未安装 scripts/pull_finest.py，已跳过明细 key"})
            else:
                steps.append({"step": "finest:others", "rc": -1, "err": [_zh_reason(e)],
                              "elapsed_ms": 0, "hint": "单独重试 POST /cloud/finest"})
        except Exception as e:  # noqa: BLE001
            steps.append({"step": "finest:others", "rc": -1, "err": [_zh_reason(e)],
                          "elapsed_ms": 0, "hint": "单独重试 POST /cloud/finest"})

        try:
            snap = cloud_snapshot()
        except Exception as e:  # noqa: BLE001
            snap = {"ok": False, "message": "同步完成但快照生成失败：%s" % _zh_reason(e),
                    "hint": "检查 activities.csv 是否被占用"}
        snap["steps"] = steps
        if auto_refresh is not None:
            snap["refresh"] = {"ok": bool(auto_refresh.get("ok")), "message": auto_refresh.get("message")}
        snap["elapsed_ms"] = int((time.time() - t0) * 1000)
        snap.setdefault("ok", True)
        bad = [s for s in steps if s.get("rc") != 0]
        if bad:
            snap["ok"] = False
            snap["message"] = "同步部分失败：%s" % ", ".join(s["step"] for s in bad)
            hard = (auto_refresh or {}).get("hard") or {}
            err_text = " ".join(" ".join(s.get("err") or []) for s in bad).lower()
            if hard and not hard.get("ok"):
                snap["hint"] = ("自动续期没成功（%s）。点「云端登录」重新扫码，或先 POST /cloud/refresh 再试；"
                                "已有 CSV 不会被这次失败覆盖" % (hard.get("message") or "未知原因"))
            elif "token" in err_text or "401" in err_text:
                snap["hint"] = "云端会话过期：先点「云端登录」重扫码；已有 CSV 不会被这次失败覆盖"
            else:
                snap["hint"] = ("token 已自动续期并重试过一次" if auto_refresh and auto_refresh.get("ok")
                                else "看 steps 里的 err；单步失败不会清掉已有数据，可单独重试该步")
        _SYNC_LAST["ts"] = int(time.time())
        _SYNC_LAST["result"] = snap
        return snap
    finally:
        _SYNC_LOCK.release()


def cloud_latest(n=12):
    """活动列表（来自 activities.csv，倒序），给插件表格用。"""
    rows, meta = load_csv()
    n = _int_arg({"n": n}, "n", 12, 1, 5000)
    return {"ok": True, "total": len(rows), "source": "activities.csv",
            "cache": {"hit": meta["hit"], "parse_ms": meta["parse_ms"]},
            "units": UNITS, "items": list(reversed(rows[-n:]))}


def cloud_check():
    """本机逐秒统计 vs 云端聚合值，逐条对照，返回差异字段。"""
    try:
        cloud, meta = load_csv()
    except ServiceError as e:
        return {"ok": False, "code": e.code, "message": e.message, "hint": e.hint, "pairs": []}
    idx = {_row_key(r): r for r in cloud}
    try:
        loc, _ = vhd_rows(0)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "code": "vhd_unavailable",
                "message": "本机镜像不可用，无法逐条对照：%s" % _zh_reason(e),
                "hint": VHD_HINT, "pairs": []}
    pairs = []
    for r in loc:
        c = idx.get(_row_key(r))
        if not c:
            continue
        diff = {}
        for f in ("distance_km", "duration_s", "avg_hr", "max_hr", "cadence"):
            a, b = _to_float(r.get(f)), _to_float(c.get(f))
            if a is None or b is None:
                continue
            tol = 1.0 if f in ("avg_hr", "max_hr", "cadence") else 0.01
            if b and abs(a - b) > tol:
                diff[f] = [a, b]
        pairs.append({"key": _row_key(r), "local": r, "cloud": c, "diff": diff})
    return {"ok": True, "pairs": pairs, "csv_rows": len(cloud),
            "cache": {"hit": meta["hit"]},
            "units": UNITS,
            "note": "本机=30+N*13 样本统计，云端=设备聚合；展示以云端为准，逐秒用于形状/漂移"}


def cloud_login(payload):
    """插件登录界面后端：手机号/邮箱 + 密码（+可选验证码）→ miothealth serviceToken。

    密码只在这一次调用里参与 MD5，不落盘、不进日志；成功只保存 passToken/serviceToken。
    """
    user = (payload.get("user") or "").strip()
    pwd = payload.get("password") or ""
    captcha = (payload.get("captcha") or "").strip()
    if not user:
        return {"ok": False, "desc": "请填手机号或小米账号"}
    if not pwd:
        return {"ok": False, "desc": "请填密码（小米不支持纯验证码登录；换人用密码或扫码）"}
    import importlib
    try:
        H = importlib.import_module("mihlth")
        out = H.hlth_login(user, pwd, captcha)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "desc": "登录请求失败：%s" % _zh_reason(e),
                "hint": "检查网络/代理；若返回图形验证码，把 captcha 一起再提交"}
    if out.get("ok"):
        _SYNC_LAST["ts"] = int(time.time())
    return out


def cloud_logout():
    for p in (PASS_JSON, SVC_JSON):
        try:
            os.remove(p)
        except FileNotFoundError:
            pass
        except OSError as e:
            return {"ok": False, "message": "清除登录态失败：%s" % _zh_reason(e),
                    "hint": "关闭占用该文件的程序后重试"}
    return {"ok": True, "message": "已清除本机登录态（passToken / serviceToken）"}


def cloud_sms_start(payload):
    """手机号 → （可能要图形验证码）→ 短信下发。"""
    phone = (payload.get("phone") or payload.get("user") or "").strip()
    captcha = (payload.get("captcha") or "").strip()
    if not phone:
        return {"ok": False, "desc": "请填手机号"}
    import importlib
    try:
        H = importlib.import_module("mihlth")
        out = H.sms_start(phone, captcha)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "desc": "发短信请求失败：%s" % _zh_reason(e),
                "hint": "检查网络/代理后重试；若一直需要图形验证码，先 GET /cloud/captcha"}
    if out.get("ok"):
        _SYNC_LAST["ts"] = int(time.time())
    # 不回传 debug 全量（含 cookie 摘要），只留必要字段
    if isinstance(out.get("debug"), dict):
        out["debug"] = {"list_code": (out["debug"].get("list") or {}).get("code")}
    return out


def cloud_sms_verify(payload):
    """提交短信验证码 → 换 serviceToken。"""
    code = (payload.get("code") or "").strip()
    if not code:
        return {"ok": False, "desc": "请填短信验证码"}
    import importlib
    try:
        H = importlib.import_module("mihlth")
        out = H.sms_verify(code)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "desc": "验证码校验失败：%s" % _zh_reason(e),
                "hint": "确认手机号/验证码；过期就重新 POST /cloud/sms/start 发码"}
    if out.get("ok"):
        _SYNC_LAST["ts"] = int(time.time())
    return out


def cloud_captcha_bytes(url):
    import importlib
    H = importlib.import_module("mihlth")
    try:
        return H.fetch_captcha_state(url)
    except Exception:  # noqa: BLE001
        return H.fetch_captcha(url)


# ---------------------------------------------------------------- HTTP

def serve_http(port, host="127.0.0.1"):
    from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
    from urllib.parse import urlparse, parse_qs

    get_paths = ["/health", "/activities", "/activity", "/series", "/summary", "/tools", "/local/details",
                 "/cloud/status", "/cloud/summary", "/cloud/latest", "/cloud/check", "/cloud/captcha",
                 "/cloud/hr", "/cloud/sleep", "/cloud/day", "/cloud/finest"]
    post_paths = ["/refresh", "/cloud/refresh", "/cloud/sync", "/cloud/login", "/cloud/logout",
                  "/cloud/sms/start", "/cloud/sms/verify", "/cloud/finest"]

    class H(BaseHTTPRequestHandler):
        def _send(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            # 让插件（Web GUI, 源在 127.0.0.1:56110）能直接从浏览器里读这份数据
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Cache-Control", "no-store")
            if isinstance(obj, dict) and isinstance(obj.get("cache"), dict):
                self.send_header("X-Mifit-Cache", "hit" if obj["cache"].get("hit") else "miss")
            self.end_headers()
            self.wfile.write(body)

        def _send_bytes(self, code, data, ctype):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _error(self, err):
            payload = {"ok": False, "error": err.message, "message": err.message, "code": err.code}
            if err.hint:
                payload["hint"] = err.hint
            self._send(err.status, payload)

        def _run(self, fn):
            try:
                return self._send(200, fn())
            except ServiceError as e:
                return self._error(e)
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                return self._send(500, {
                    "ok": False, "code": "internal_error",
                    "error": "服务内部错误：%s" % _zh_reason(e),
                    "message": "服务内部错误：%s" % _zh_reason(e),
                    "hint": "看服务端 stderr 的 traceback；若持续出现，带这段日志反馈",
                })

        def do_OPTIONS(self):
            self._send(200, {"ok": True})

        def do_GET(self):
            u = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}

            if u.path == "/cloud/captcha":
                try:
                    data, ctype = cloud_captcha_bytes(q.get("u") or "")
                except Exception as e:  # noqa: BLE001
                    return self._error(ServiceError(
                        400, "验证码抓取失败：%s" % _zh_reason(e),
                        "确认 u 是 account.xiaomi.com 的验证码地址", "captcha_failed"))
                return self._send_bytes(200, data, ctype)

            def run():
                if u.path in ("/", "/health"):
                    return tool_health({})
                if u.path == "/activities":
                    return tool_activities(q)
                if u.path == "/local/details":
                    return local_details_all(q)
                if u.path == "/activity":
                    return tool_activity(q)
                if u.path == "/series":
                    return tool_series(q)
                if u.path == "/summary":
                    return tool_summary(q)
                if u.path == "/tools":
                    return {"tools": [{k: t[k] for k in ("name", "description")} for t in TOOLS]}
                if u.path == "/cloud/status":
                    return cloud_status()
                if u.path == "/cloud/summary":
                    return cloud_snapshot()
                if u.path == "/cloud/latest":
                    return cloud_latest(q.get("n") or 12)
                if u.path == "/cloud/check":
                    return cloud_check()
                if u.path == "/cloud/hr":
                    return cloud_hr(q)
                if u.path == "/cloud/sleep":
                    return cloud_sleep_night(q)
                if u.path == "/cloud/day":
                    return cloud_day(q)
                if u.path == "/cloud/finest":
                    return finest_coverage()
                if u.path == "/cloud/gps":
                    return gps_coverage()
                raise ServiceError(404, "没有这个接口：%s" % u.path,
                                   "可用 GET：%s" % ", ".join(get_paths), "not_found")
            return self._run(run)

        def do_POST(self):
            p = urlparse(self.path).path
            if p not in post_paths:
                return self._error(ServiceError(404, "没有这个接口：%s" % p,
                                                "可用 POST：%s" % ", ".join(post_paths), "not_found"))
            body = {}
            n = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(n) if n else b""
            if raw:
                try:
                    body = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError) as e:
                    return self._error(ServiceError(
                        400, "请求体不是合法 JSON：%s" % _zh_reason(e),
                        'POST body 要能 json.loads，例如 {"code":"123456"}；无参数可留空', "bad_json"))
                if not isinstance(body, dict):
                    body = {}

            def run():
                if p == "/cloud/login":
                    return cloud_login(body)
                if p == "/cloud/logout":
                    return cloud_logout()
                if p == "/cloud/sms/start":
                    return cloud_sms_start(body)
                if p == "/cloud/sms/verify":
                    return cloud_sms_verify(body)
                if p == "/cloud/refresh":
                    return cloud_refresh()
                if p == "/cloud/sync":
                    return cloud_sync()
                if p == "/cloud/finest":
                    return cloud_finest_pull(body.get("days") or 14, body.get("only") or "heart_rate",
                                             bool(body.get("incremental", True)))
                return tool_refresh({})
            return self._run(run)

        def log_message(self, fmt, *a):
            sys.stderr.write("[mifit-http] " + (fmt % a) + "\n")

    class MifitHTTPServer(ThreadingHTTPServer):
        # Windows 的 SO_REUSEADDR 允许两个进程绑同一端口（后起的会静默抢连接），
        # 关掉它，端口被占时才能稳定报错，而不是悄悄起第二份服务。
        allow_reuse_address = False
        daemon_threads = True

    try:
        srv = MifitHTTPServer((host, port), H)
    except OSError as e:
        occupied = getattr(e, "winerror", None) == 10048 or getattr(e, "errno", None) in (48, 98, 10048)
        if occupied:
            sys.stderr.write(
                "[mifit-http] 启动失败：端口 %d 已被占用。可能已经有 mifit 服务在跑："
                "先 GET http://%s:%d/health 确认；要换掉旧进程就 Stop-Process <pid> 后重启。\n"
                % (port, host, port))
        else:
            sys.stderr.write("[mifit-http] 启动失败：无法绑定 %s:%d（%s）。"
                             "检查地址/权限，或换一个 --host。\n" % (host, port, _zh_reason(e)))
        return 3
    sys.stderr.write("[mifit-http] http://%s:%d/health\n" % (host, port))
    srv.serve_forever()
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--http", type=int, nargs="?", const=DEFAULT_PORT, help="以 HTTP 服务方式运行（默认端口 %d）" % DEFAULT_PORT)
    ap.add_argument("--host", default="127.0.0.1", help="HTTP 绑定地址，局域网访问用 0.0.0.0")
    ap.add_argument("--vhd")
    ap.add_argument("--self-test", action="store_true", help="跑一遍全部工具，打印结果后退出")
    a = ap.parse_args()
    if a.vhd:
        ML.VHD_CANDIDATES.insert(0, a.vhd)
    if a.self_test:
        for t in TOOLS:
            name = t["name"]
            args = {}
            if name == "mifit_activity":
                args = {"index": -1}
            if name in ("mifit_cloud_fetch", "mifit_cloud_login"):
                continue
            try:
                out = HANDLERS[name](args)
                s = json.dumps(out, ensure_ascii=False)
                print("%-22s OK  %d chars  %s" % (name, len(s), s[:180].replace("\n", " ")))
            except Exception as e:  # noqa: BLE001
                print("%-22s ERR %s: %s" % (name, type(e).__name__, e))
        return 0
    if a.http is not None:
        return serve_http(a.http, a.host)
    serve_stdio()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

