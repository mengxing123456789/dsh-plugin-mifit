#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
mifit_cloud.py —— 小米运动健康（Mi Fitness / com.xiaomi.hm.health）云端直连取数
纯标准库（urllib + http.cookiejar），无需 pip 安装任何东西。

为什么走这条路
    手机 App 里的“导出”按版本时有时无；小米官方的导出入口其实不在 App 里，而在
    小米账号隐私中心（privacy.mi.com → 管理数据 → 小米运动健康 → 下载），走邮件交付。
    拿到邮箱包往往要等几天，而且只有汇总。这里直接调 App 自己在用的云端接口，
    秒级取回历史运动记录。

三条取 token 的路径（脚本全支持）
    A. --login          用小米账号+密码自动登录换 apptoken（最省事，可能触发二次验证）
    B. --token <值>     别人给的 / 从别处抓到的 apptoken 直接复用
    C. --from-json <f>  从已有的 .mifit_token.json 复用

用法
    # 1) 登录并存 token（密码在终端本地输入，不进聊天记录、不落盘）
    python mifit_cloud.py --login --email you@example.com

    # 2) 抓最近 365 天运动记录，输出 CSV 到 athlete/日志/导出/
    python mifit_cloud.py --fetch --days 365

    # 3) 只探接口，不做任何解析（排错用）
    python mifit_cloud.py --fetch --days 30 --raw

产物
    %USERPROFILE%\\.mifit_token.json       token 缓存（600 权限尽力而为）
    athlete/日志/导出/mifit_cloud_YYYYMMDD.csv   列名与 import_mifitness.py 对齐
    athlete/日志/导出/mifit_cloud_YYYYMMDD.report.txt  取数报告

接口依据（公开逆向资料，非官方文档）
    https://rolandszabo.com/posts/export-mi-fit-and-zepp-workout-data/
    https://github.com/argrento/huami-token
    区域域名：CN=api-mifit-cn.huami.com  EU=api-mifit-de2.huami.com  其他=api-mifit.huami.com
"""

import argparse
import csv
import getpass
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from http.cookiejar import CookieJar
from datetime import datetime, timezone, timedelta

APP_NAME = "com.xiaomi.hm.health"
APP_VERSION = "6.9.0"
UA_MI = ("MiFit/" + APP_VERSION + " (Android 13; en_US)")
UA_WEB = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"

HOSTS = {
    "cn": "https://api-mifit-cn.huami.com",
    "eu": "https://api-mifit-de2.huami.com",
    "us": "https://api-mifit.huami.com",
}

TOKEN_PATH = os.path.join(os.path.expanduser("~"), ".mifit_token.json")
TZ = timezone(timedelta(hours=8))

# ---------- 小工具 ----------

def log(stage, msg):
    print("[%s] %s" % (stage, msg), flush=True)


def die(stage, msg, extra=None):
    log(stage, "FAILED: " + msg)
    if extra:
        print(extra, flush=True)
    sys.exit(2)


def build_opener(jar=None):
    jar = jar if jar is not None else CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar)), jar


def http(opener, url, data=None, headers=None, timeout=25, method=None):
    hdrs = {"User-Agent": UA_MI, "Accept": "*/*"}
    if headers:
        hdrs.update(headers)
    body = None
    if data is not None:
        body = urllib.parse.urlencode(data).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/x-www-form-urlencoded")
    req = urllib.request.Request(url, data=body, headers=hdrs, method=method)
    try:
        with opener.open(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, dict(r.headers), raw
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()
    except Exception as e:  # noqa: BLE001
        return 0, {}, str(e).encode("utf-8", "replace")


def as_text(raw):
    for enc in ("utf-8", "utf-8-sig", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace")


def json_body(raw):
    """小米接口有时在 JSON 前面塞 &&&START&&& 前缀。"""
    t = as_text(raw).strip()
    if t.startswith("&&&START&&&"):
        t = t[len("&&&START&&&"):]
    try:
        return json.loads(t)
    except Exception:  # noqa: BLE001
        return None


# ---------- token 存取 ----------

def save_token(d):
    try:
        with open(TOKEN_PATH, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=2)
        try:
            os.chmod(TOKEN_PATH, 0o600)
        except Exception:  # noqa: BLE001
            pass
        log("token", "已保存 -> " + TOKEN_PATH)
    except Exception as e:  # noqa: BLE001
        log("token", "保存失败（不影响本次使用）：%s" % e)


def load_token(path=None):
    p = path or TOKEN_PATH
    if not os.path.isfile(p):
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return None


# ---------- A. 小米账号登录换 apptoken ----------

def xiaomi_login(email, password, region="cn"):
    """返回 dict(app_token, login_token, user_id, region)。

    流程（huami-token 同款）：
      1) account.xiaomi.com/pass/serviceLogin?_json=1&sid=mihealth  → 取 _sign
      2) account.xiaomi.com/pass/serviceLoginAuth2  (user, hash=MD5(pwd), _sign, sid)
      3) 跟随返回的 location → 拿 serviceToken / cUserId
      4) account.huami.com/v2/client/login  (grant_type=code, third_name=xiaomi)
    """
    opener, jar = build_opener()

    # 1) 预取 _sign
    q = urllib.parse.urlencode({
        "sid": "mihealth",
        "_json": "true",
        "callback": "",
        "locale": "zh_CN",
    })
    st, hd, raw = http(opener, "https://account.xiaomi.com/pass/serviceLogin?" + q)
    pre = json_body(raw)
    if pre is None:
        die("xiaomi", "serviceLogin 预取没有返回 JSON（HTTP %s）" % st, as_text(raw)[:400])
    sign = pre.get("_sign") or pre.get("sign")
    qs = pre.get("qs") or ""
    if not sign:
        die("xiaomi", "预取里没有 _sign 字段", json.dumps(pre, ensure_ascii=False)[:600])
    log("xiaomi", "预取 _sign OK（sid=mihealth）")

    # 2) 提交账号密码
    pwd_hash = hashlib.md5(password.encode("utf-8")).hexdigest().upper()
    form = {
        "sid": "mihealth",
        "_json": "true",
        "user": email,
        "hash": pwd_hash,
        "_sign": sign,
        "qs": qs,
        "callback": "",
        "locale": "zh_CN",
        "_dc": str(int(time.time() * 1000)),
    }
    st, hd, raw = http(opener, "https://account.xiaomi.com/pass/serviceLoginAuth2", data=form)
    r = json_body(raw)
    if r is None:
        die("xiaomi", "serviceLoginAuth2 返回非 JSON（HTTP %s）" % st, as_text(raw)[:400])

    code = r.get("code")
    if code != 0:
        desc = r.get("desc") or r.get("description") or "未知错误"
        hint = ""
        if code in (70016, 70003) or "verif" in json.dumps(r).lower():
            hint = ("触发了二次验证（设备/短信验证）。两种走法：\n"
                    "  ① 在浏览器登录 https://account.xiaomi.com 完成验证后重试本脚本；\n"
                    "  ② 改用 --token <apptoken> 直接复用 token。\n"
                    "返回体：" + json.dumps(r, ensure_ascii=False)[:800])
        die("xiaomi", "登录被拒 code=%s desc=%s" % (code, desc), hint)

    location = r.get("location")
    if not location:
        die("xiaomi", "登录成功但没给 location（无法换 serviceToken）",
            json.dumps(r, ensure_ascii=False)[:800])

    # 3) 跟随 location 落 cookie
    st, hd, raw = http(opener, location)
    cookies = {c.name: c.value for c in jar}
    service_token = r.get("serviceToken") or cookies.get("serviceToken")
    c_user_id = r.get("userId") or cookies.get("cUserId") or cookies.get("userId")
    log("xiaomi", "serviceToken=%s userId=%s" % ("有" if service_token else "无", c_user_id))

    # 4) 换 Huami apptoken
    dev_id = hashlib.md5(("mifit-" + (str(c_user_id) or email)).encode()).hexdigest()[:16]
    form2 = {
        "app_name": APP_NAME,
        "app_version": APP_VERSION,
        "code": service_token or "",
        "country_code": "CN" if region == "cn" else "US",
        "device_id": dev_id,
        "device_model": "Android",
        "grant_type": "code",
        "third_name": "xiaomi",
        "lang": "zh_CN",
        "allow_registration": "false",
        "dn": "account.huami.com",
        "source": "account.huami.com",
    }
    st, hd, raw = http(opener, "https://account.huami.com/v2/client/login", data=form2)
    r2 = json_body(raw)
    if r2 is None:
        die("huami", "client/login 返回非 JSON（HTTP %s）" % st, as_text(raw)[:500])
    ti = (r2.get("token_info") or {})
    app_token = ti.get("app_token")
    if not app_token:
        die("huami", "没拿到 app_token", json.dumps(r2, ensure_ascii=False)[:900])
    log("huami", "拿到 app_token（user_id=%s）" % ti.get("user_id"))
    return {
        "app_token": app_token,
        "login_token": ti.get("login_token"),
        "user_id": ti.get("user_id"),
        "region": region,
        "saved_at": datetime.now(TZ).isoformat(timespec="seconds"),
    }


# ---------- A2. 手机号 + 短信验证码登录（不需要密码，两阶段） ----------
#
# 流程（小米 identity 服务，和网页「短信登录」走同一条链）：
#   1) GET  /pass/serviceLogin?sid=mihealth&_json=true          → _sign / qs / callback
#   2) POST /pass/serviceLoginAuth2  {user, sid, _sign, qs, callback}（不给 hash）
#        → 若要求二次验证，返回 notificationUrl（/fe/service/identity/authStart?context=…）
#   3) GET  notificationUrl → GET /identity/list?sid&context     → 验证方式 + ick + mask
#   4) POST /identity/auth/sendPhoneTicket?sid&context&mask&_dc  → 发短信（icode 传空）
#   5) POST /identity/auth/verifyPhone  {code, ick, _flag:'8'}   → 校验验证码
#   6) GET  /identity/result/check?sid&context                   → location（带 serviceToken）
#   7) GET  location（落 cookie）→ POST account.huami.com/v2/client/login → app_token
#
# 状态存 %USERPROFILE%\.mifit_login_state.json，所以「发码」「交码」可以分两次调用。

LOGIN_STATE = os.path.join(os.path.expanduser("~"), ".mifit_login_state.json")


def _save_state(d):
    with open(LOGIN_STATE, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    try:
        os.chmod(LOGIN_STATE, 0o600)
    except Exception:  # noqa: BLE001
        pass


def _load_state():
    if not os.path.isfile(LOGIN_STATE):
        return None
    try:
        with open(LOGIN_STATE, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return None


def _prefetch_sign(opener, sid="mihealth"):
    q = urllib.parse.urlencode({"sid": sid, "_json": "true", "callback": "", "locale": "zh_CN"})
    st, hd, raw = http(opener, "https://account.xiaomi.com/pass/serviceLogin?" + q)
    j = json_body(raw)
    if not j or not j.get("_sign"):
        die("xiaomi", "serviceLogin 预取失败（HTTP %s）" % st, as_text(raw)[:300])
    return j["_sign"], j.get("qs") or "", j.get("callback") or ""


def _huami_exchange(opener, jar, service_token, user_id, region="cn", seed=""):
    dev_id = hashlib.md5(("mifit-" + str(user_id or seed)).encode()).hexdigest()[:16]
    form2 = {
        "app_name": APP_NAME,
        "app_version": APP_VERSION,
        "code": service_token or "",
        "country_code": "CN" if region == "cn" else "US",
        "device_id": dev_id,
        "device_model": "Android",
        "grant_type": "code",
        "third_name": "xiaomi",
        "lang": "zh_CN",
        "allow_registration": "false",
        "dn": "account.huami.com",
        "source": "account.huami.com",
    }
    st, hd, raw = http(opener, "https://account.huami.com/v2/client/login", data=form2)
    r2 = json_body(raw)
    if r2 is None:
        die("huami", "client/login 非 JSON（HTTP %s）" % st, as_text(raw)[:500])
    ti = r2.get("token_info") or {}
    tok = ti.get("app_token")
    if not tok:
        die("huami", "没拿到 app_token", json.dumps(r2, ensure_ascii=False)[:900])
    out = {
        "app_token": tok,
        "login_token": ti.get("login_token"),
        "user_id": ti.get("user_id"),
        "region": region,
        "saved_at": datetime.now(TZ).isoformat(timespec="seconds"),
    }
    save_token(out)
    return out


def sms_login(phone, code=None, region="cn"):
    """阶段一（code=None）发短信并落盘状态；阶段二（给 code）完成登录并换 apptoken。"""
    opener, jar = build_opener()
    st = _load_state()

    if code is None:
        sign, qs, callback = _prefetch_sign(opener)
        form = {
            "sid": "mihealth", "_json": "true", "user": phone,
            "_sign": sign, "qs": qs, "callback": callback,
            "locale": "zh_CN", "_dc": str(int(time.time() * 1000)),
        }
        stt, hd, raw = http(opener, "https://account.xiaomi.com/pass/serviceLoginAuth2", data=form)
        r = json_body(raw) or {}
        if r.get("code") == 0 and r.get("location"):
            log("sms", "该账号无需二次验证，直接完成")
            cookies = {c.name: c.value for c in jar}
            return _huami_exchange(opener, jar, r.get("serviceToken") or cookies.get("serviceToken"),
                                   r.get("userId") or cookies.get("cUserId"), region, phone)
        nurl = r.get("notificationUrl")
        if not nurl:
            die("sms", "没有拿到二次验证入口（code=%s）" % r.get("code"),
                json.dumps(r, ensure_ascii=False)[:800])
        stt, hd, raw = http(opener, nurl)
        ctx = urllib.parse.parse_qs(urllib.parse.urlparse(nurl).query).get("context", [""])[0]
        lst_url = "https://account.xiaomi.com/identity/list?" + urllib.parse.urlencode(
            {"sid": "mihealth", "context": ctx, "_locale": "zh_CN"})
        stt, hd, raw = http(opener, lst_url)
        lst = json_body(raw) or {}
        opts = lst.get("options") or lst.get("data") or []
        ick = lst.get("ick") or ""
        mask = ""
        for o in opts if isinstance(opts, list) else []:
            if isinstance(o, dict) and (o.get("type") in (0, "0", "phone") or o.get("mask")):
                mask = o.get("mask") or ""
                ick = ick or o.get("ick") or ""
                break
        if not ick:
            die("sms", "identity/list 里没有 ick（拿不到发码票据）", json.dumps(lst, ensure_ascii=False)[:800])
        send_url = "https://account.xiaomi.com/identity/auth/sendPhoneTicket?" + urllib.parse.urlencode(
            {"sid": "mihealth", "context": ctx, "mask": "0", "_locale": "zh_CN",
             "_dc": str(int(time.time() * 1000))})
        stt, hd, raw = http(opener, send_url, data={"retry": "0", "icode": "", "_json": "true", "ick": ick})
        log("sms", "已请求发送短信（HTTP %s）" % stt)
        _save_state({"phone": phone, "context": ctx, "ick": ick, "mask": mask,
                     "sign": sign, "qs": qs, "callback": callback, "region": region,
                     "at": datetime.now(TZ).isoformat(timespec="seconds")})
        return None

    if not st:
        die("sms", "没有登录状态，先不带 code 调一次以发送短信")
    ctx, ick = st["context"], st["ick"]
    base = {"sid": "mihealth", "context": ctx, "_locale": "zh_CN"}
    ok = False
    last = None
    for field in ("code", "icode"):
        data = dict(base)
        data.update({"retry": "0", "_json": "true", "ick": ick, "_flag": "8", field: code})
        url = "https://account.xiaomi.com/identity/auth/verifyPhone?" + urllib.parse.urlencode(
            dict(base, _dc=str(int(time.time() * 1000))))
        stt, hd, raw = http(opener, url, data=data)
        j = json_body(raw) or {}
        last = j
        txt = json.dumps(j, ensure_ascii=False)
        if j.get("code") == 0 or "ok" == str(j.get("result", "")).lower():
            ok = True
            break
        if "icode" not in txt and "参数" not in txt:
            break
    if not ok:
        die("sms", "验证码校验没通过", json.dumps(last, ensure_ascii=False)[:600] if last else "")

    chk_url = "https://account.xiaomi.com/identity/result/check?" + urllib.parse.urlencode(
        {"sid": "mihealth", "context": ctx, "_dc": str(int(time.time() * 1000))})
    stt, hd, raw = http(opener, chk_url)
    chk = json_body(raw) or {}
    loc = chk.get("location")
    if not loc:
        die("sms", "验证通过但没给 location", json.dumps(chk, ensure_ascii=False)[:600])
    stt, hd, raw = http(opener, loc)
    cookies = {c.name: c.value for c in jar}
    svc = cookies.get("serviceToken")
    uid = cookies.get("cUserId") or cookies.get("userId")
    out = _huami_exchange(opener, jar, svc, uid, st.get("region", "cn"), st.get("phone", ""))
    try:
        os.remove(LOGIN_STATE)
    except Exception:  # noqa: BLE001
        pass
    return out


# ---------- B. 取运动记录 ----------

def api_headers(tok):
    return {
        "apptoken": tok["app_token"],
        "appPlatform": "web",
        "appname": APP_NAME,
        "appversion": APP_VERSION,
        "User-Agent": UA_MI,
    }


def fetch_history(tok, days=365, raw=False):
    base = HOSTS.get(tok.get("region", "cn"), HOSTS["cn"])
    url = base + "/v1/sport/run/history.json"
    opener, _ = build_opener()
    st, hd, rawb = http(opener, url, headers=api_headers(tok))
    log("fetch", "GET %s -> HTTP %s" % (url, st))
    if raw:
        print(as_text(rawb)[:4000])
    if st == 401:
        die("fetch", "apptoken 无效或已过期（接口回 invalid token）",
            "重新跑：python mifit_cloud.py --login --email 你的账号\n"
            "或：python mifit_cloud.py --token <新的 apptoken> --fetch")
    # 有些区域要求 source 走 query；第一次没带，若 200 但没 summary 就补上重试
    if st == 200 and b"summary" not in rawb:
        url2 = url + "?" + urllib.parse.urlencode({"source": "run.mifit.huami.com"})
        st2, hd2, rawb2 = http(opener, url2, headers=api_headers(tok))
        if st2:
            url, st, rawb = url2, st2, rawb2
            log("fetch", "补 source 重试 -> HTTP %s" % st)
    if st != 200:
        die("fetch", "history 接口没有返回 200", as_text(rawb)[:600])
    j = json_body(rawb)
    if j is None:
        die("fetch", "history 返回非 JSON", as_text(rawb)[:600])
    if j.get("code") not in (0, 1, "0", "1", None):
        die("fetch", "接口报错 code=%s message=%s" % (j.get("code"), j.get("message")),
            json.dumps(j, ensure_ascii=False)[:600])
    summary = ((j.get("data") or {}).get("summary") or [])
    log("fetch", "取回 %d 条记录" % len(summary))
    cutoff = time.time() - days * 86400
    out = []
    for it in summary:
        try:
            end_ms = float(it.get("end_time") or 0)
        except Exception:  # noqa: BLE001
            end_ms = 0
        if end_ms and (end_ms / 1000.0) < cutoff:
            continue
        out.append(it)
    log("fetch", "时间窗内 %d 条（最近 %d 天）" % (len(out), days))
    return out


def fetch_detail(tok, trackid, source):
    base = HOSTS.get(tok.get("region", "cn"), HOSTS["cn"])
    q = urllib.parse.urlencode({"trackid": trackid, "source": source})
    opener, _ = build_opener()
    st, hd, rawb = http(opener, base + "/v1/sport/run/detail.json?" + q, headers=api_headers(tok))
    if st != 200:
        return None
    j = json_body(rawb)
    return (j or {}).get("data")


# ---------- 字段归一 ----------

def fnum(v, default=0.0):
    try:
        f = float(str(v).replace(",", ""))
        return f
    except Exception:  # noqa: BLE001
        return default


def duration_s(v):
    """run_time 可能是秒数，也可能是 'mm:ss' / 'h:mm:ss'。"""
    if v is None:
        return 0
    s = str(v).strip()
    if not s:
        return 0
    if ":" in s:
        parts = [p for p in s.split(":") if p != ""]
        try:
            nums = [int(float(p)) for p in parts]
        except Exception:  # noqa: BLE001
            return 0
        total = 0
        for n in nums:
            total = total * 60 + n
        return total
    try:
        return int(float(s))
    except Exception:  # noqa: BLE001
        return 0


SPORT_CN = {
    "0": "户外跑步", "1": "室内跑步", "6": "户外步行", "7": "室内步行",
    "8": "户外骑行", "9": "室内骑行", "10": "游泳", "11": "越野跑",
    "12": "登山", "16": "椭圆机", "45": "跳绳",
}


def to_row(it):
    end_ms = fnum(it.get("end_time"))
    if end_ms <= 0:
        return None
    dt = datetime.fromtimestamp(end_ms / 1000.0, TZ)
    dist = fnum(it.get("dis"))
    dur = duration_s(it.get("run_time"))
    pace = fnum(it.get("avg_pace"))
    if pace <= 0 and dist > 0 and dur > 0:
        pace = dur / dist
    sm = str(it.get("sport_mode") or it.get("type") or "")
    return {
        "date": dt.strftime("%Y-%m-%d"),
        "time": dt.strftime("%H:%M"),
        "type": SPORT_CN.get(sm, "运动" + sm if sm else "运动"),
        "distance_km": round(dist, 2),
        "duration_s": dur,
        "pace_s_per_km": int(round(pace)) if pace > 0 else 0,
        "avg_hr": int(fnum(it.get("avg_heart_rate"))),
        "max_hr": int(fnum(it.get("max_heart_rate"))),
        "cadence": int(fnum(it.get("avg_cadence") or it.get("avg_frequency"))),
        "calories": int(fnum(it.get("calorie"))),
        "source": "mifit_cloud:%s" % (it.get("trackid") or ""),
        "_trackid": it.get("trackid"),
        "_src": it.get("source") or "run.mifit.huami.com",
    }


COLS = ["date", "time", "type", "distance_km", "duration_s", "pace_s_per_km",
        "avg_hr", "max_hr", "cadence", "calories", "source"]


def write_csv(rows, path):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLS, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)
    log("write", "%d 行 -> %s" % (len(rows), path))


def write_report(rows, path, days):
    lines = []
    lines.append("小米运动健康云端取数报告")
    lines.append("生成时间：%s" % datetime.now(TZ).strftime("%Y-%m-%d %H:%M:%S"))
    lines.append("时间窗：最近 %d 天    条数：%d" % (days, len(rows)))
    if rows:
        d0 = min(r["date"] for r in rows)
        d1 = max(r["date"] for r in rows)
        km = sum(r["distance_km"] for r in rows)
        sec = sum(r["duration_s"] for r in rows)
        lines.append("覆盖：%s ~ %s" % (d0, d1))
        lines.append("总距离：%.2f km    总时长：%s" % (km, fmt_dur(sec)))
        wk = {}
        for r in rows:
            try:
                y, m, d = [int(x) for x in r["date"].split("-")]
                k = datetime(y, m, d).isocalendar()
                key = "W%02d" % k[1]
            except Exception:  # noqa: BLE001
                key = "?"
            a = wk.setdefault(key, {"km": 0.0, "n": 0, "hr": [], "sec": 0})
            a["km"] += r["distance_km"]
            a["n"] += 1
            a["sec"] += r["duration_s"]
            if r["avg_hr"]:
                a["hr"].append(r["avg_hr"])
        lines.append("")
        lines.append("按周：")
        for k in sorted(wk):
            a = wk[k]
            hr = ("%d bpm" % round(sum(a["hr"]) / len(a["hr"]))) if a["hr"] else "-"
            lines.append("  %s  %d 次  %.2f km  %s  均心 %s" % (k, a["n"], a["km"], fmt_dur(a["sec"]), hr))
        lines.append("")
        lines.append("明细：")
        for r in sorted(rows, key=lambda x: (x["date"], x["time"])):
            lines.append("  %s %s  %-6s %6.2f km  %8s  %s/km  均心%d 最大%d 步频%d  %d kcal" % (
                r["date"], r["time"], r["type"], r["distance_km"], fmt_dur(r["duration_s"]),
                fmt_pace(r["pace_s_per_km"]), r["avg_hr"], r["max_hr"], r["cadence"], r["calories"]))
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    log("write", "报告 -> %s" % path)


def fmt_dur(s):
    s = int(s)
    return "%d:%02d:%02d" % (s // 3600, (s % 3600) // 60, s % 60)


def fmt_pace(s):
    s = int(s)
    if s <= 0:
        return "-"
    return "%d:%02d" % (s // 60, s % 60)


# ---------- main ----------

def main():
    ap = argparse.ArgumentParser(description="小米运动健康云端取数（纯标准库）")
    ap.add_argument("--login", action="store_true", help="用小米账号登录并缓存 apptoken")
    ap.add_argument("--email", help="小米账号（手机号/邮箱/ID）")
    ap.add_argument("--password", help="小米账号密码（不填则在终端交互输入，推荐不填）")
    ap.add_argument("--token", help="直接给 apptoken（跳过登录）")
    ap.add_argument("--from-json", help="从已有 token json 复用")
    ap.add_argument("--region", default="cn", choices=sorted(HOSTS.keys()), help="数据区域，默认 cn")
    ap.add_argument("--fetch", action="store_true", help="抓取运动记录")
    ap.add_argument("--days", type=int, default=365, help="最近多少天，默认 365")
    ap.add_argument("--detail", action="store_true", help="同时抓每条的心率/配速序列（慢，按需）")
    ap.add_argument("--raw", action="store_true", help="打印接口原始返回（排错）")
    ap.add_argument("--out", help="CSV 输出路径")
    ap.add_argument("--phone", help="手机号（短信登录用），建议 +8613800000000")
    ap.add_argument("--code", help="短信验证码（短信登录第二阶段用）")
    ap.add_argument("--sms-login", action="store_true",
                    help="手机号 + 短信验证码登录：先不给 --code 发码，再带 --code 完成")
    args = ap.parse_args()

    tok = None

    if args.sms_login:
        if not args.phone:
            die("sms", "需要 --phone，例如 +8613800000000")
        tok = sms_login(args.phone, args.code, args.region)
        if tok:
            print("登录完成：app_token 已存入 %s" % TOKEN_PATH)
        else:
            print("短信已发出，把收到的验证码用 --code 再调一次即可")
            sys.exit(0)
    elif args.token:
        tok = {"app_token": args.token, "region": args.region,
               "saved_at": datetime.now(TZ).isoformat(timespec="seconds")}
        save_token(tok)
    elif args.from_json:
        tok = load_token(args.from_json)
        if not tok:
            die("token", "读不到 %s" % args.from_json)
    elif args.login:
        email = args.email
        if not email:
            email = input("小米账号（手机号/邮箱/ID）：").strip()
        pwd = args.password
        if not pwd:
            pwd = getpass.getpass("小米账号密码（本地输入，不回显、不落盘）：")
        tok = xiaomi_login(email, pwd, args.region)
        save_token(tok)
    else:
        tok = load_token()
        if not tok:
            ap.print_help()
            print("\n没有缓存 token。先跑：python mifit_cloud.py --login --email 你的账号")
            sys.exit(1)
        log("token", "复用缓存 %s（%s）" % (TOKEN_PATH, tok.get("saved_at", "?")))

    if args.fetch:
        items = fetch_history(tok, args.days, raw=args.raw)
        rows = [r for r in (to_row(it) for it in items) if r]
        rows.sort(key=lambda r: (r["date"], r["time"]), reverse=True)
        if args.detail:
            n = 0
            for r in rows:
                d = fetch_detail(tok, r["_trackid"], r["_src"])
                if d:
                    n += 1
                    r["_detail"] = d
                time.sleep(0.4)
            log("detail", "拿到 %d/%d 条明细" % (n, len(rows)))
        stamp = datetime.now(TZ).strftime("%Y%m%d")
        out = args.out or os.path.join("athlete", "日志", "导出", "mifit_cloud_%s.csv" % stamp)
        write_csv(rows, out)
        write_report(rows, os.path.splitext(out)[0] + ".report.txt", args.days)
        print("\n下一步：python scripts/import_mifitness.py \"%s\" --markdown" % out)


if __name__ == "__main__":
    main()