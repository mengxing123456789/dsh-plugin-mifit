#!/usr/bin/env python3
"""mihlth.py — 小米运动健康（com.mi.health）云端接口客户端。

协议来源（三方交叉验证，字段名与算法一致）：
  - https://raw.githubusercontent.com/argrento/huami-token/master/huami_token/mi_crypto.py
  - https://raw.githubusercontent.com/squachen/micloud/master/micloud/miutils.py
  - https://github.com/Eeymoo/hum/blob/main/miapi.md（3.55.0 反编译，Base URL 与路径表）
  - https://github.com/Aaron-gx/mihealth-api（passToken → sts-hlth.io.mi.com → serviceToken）
  - https://habr.com/en/articles/1057044（RC4-drop1024 与请求字段实测）

请求形态（从本机 App 的 OkHttp 缓存里挖出来的真实样例）：
  GET https://hlth.io.mi.com/app/v1/running_route/support_open_city
      ?data=Uro%3D&rc4_hash__=P5D4...&signature=FP%2F...&_nonce=C5nNlx9114AByHHT

算法：
  nonce      = base64(rand8 || int32_be(minutes_since_epoch))         # 12 字节 → 16 字符
  rc4_key    = base64(sha256(b64d(ssecurity) || b64d(nonce)))
  rc4_hash__ = base64(sha1("METHOD&path&k=v&…(明文,按 key 排序)&rc4_key"))
  data*      = base64(rc4_drop1024(rc4_key, 明文))                    # 每个 value 各自加密
  signature  = base64(sha1("METHOD&path&k=v&…(密文,按 key 排序)&rc4_key"))
  响应体      = rc4_drop1024(signed_nonce) 解出的 JSON 文本
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import struct
import sys
import time
import urllib.parse
import urllib.request

# 数据根目录：插件拉起时注入 MIFIT_HOME；单独跑时用当前目录。
HOMEDIR = os.environ.get("MIFIT_HOME") or os.getcwd()

UA = "MiFit/3.61.0 (Android 13; en_US)"
BASE = "https://hlth.io.mi.com"
HOME = os.path.expanduser("~")
PASS_JSON = os.path.join(HOME, ".mifit_passtoken.json")
SVC_JSON = os.path.join(HOME, ".mifit_service_token.json")


# ---------------------------------------------------------------- crypto
def rc4(key: bytes, data: bytes) -> bytes:
    S = list(range(256))
    j = 0
    for i in range(256):
        j = (j + key[i % len(key)] + S[i]) & 0xFF
        S[i], S[j] = S[j], S[i]
    out = bytearray()
    i = j = 0
    for ch in data:
        i = (i + 1) & 0xFF
        j = (j + S[i]) & 0xFF
        S[i], S[j] = S[j], S[i]
        out.append(ch ^ S[(S[i] + S[j]) & 0xFF])
    return bytes(out)


def rc4_drop1024(key: bytes, data: bytes) -> bytes:
    """RC4 丢弃前 1024 字节密钥流后再用（Xiaomi 自定义）。key 必须是原始字节，不是 base64 串。"""
    if isinstance(key, str):
        key = b64d(key)
    S = list(range(256))
    j = 0
    for i in range(256):
        j = (j + key[i % len(key)] + S[i]) & 0xFF
        S[i], S[j] = S[j], S[i]
    i = j = 0
    for _ in range(1024):
        i = (i + 1) & 0xFF
        j = (j + S[i]) & 0xFF
        S[i], S[j] = S[j], S[i]
    out = bytearray()
    for ch in data:
        i = (i + 1) & 0xFF
        j = (j + S[i]) & 0xFF
        S[i], S[j] = S[j], S[i]
        out.append(ch ^ S[(S[i] + S[j]) & 0xFF])
    return bytes(out)


def b64d(s: str) -> bytes:
    return base64.b64decode(s)


def b64e(b: bytes) -> str:
    return base64.b64encode(b).decode()


def gen_nonce() -> str:
    rnd = secrets.token_bytes(8)
    mins = int(time.time() * 1000 / 60000)
    return b64e(rnd + struct.pack(">i", mins))


def rc4_key(ssecurity: str, nonce: str) -> str:
    return b64e(hashlib.sha256(b64d(ssecurity) + b64d(nonce)).digest())


def sha1_sign(method: str, path: str, params: dict, key_b64: str) -> str:
    parts = [method.upper(), path]
    for k in sorted(params):
        parts.append("%s=%s" % (k, params[k]))
    parts.append(key_b64)
    return b64e(hashlib.sha1("&".join(parts).encode("utf-8")).digest())


def encrypt_values(params: dict, key_b64: str) -> dict:
    key = b64d(key_b64)
    return {k: b64e(rc4_drop1024(key, str(v).encode("utf-8"))) for k, v in params.items()}


def build(method: str, path: str, data_obj, ssecurity: str, nonce: str | None = None) -> dict:
    """返回可直接拼到 query/body 的字段表（已加密，含 signature/_nonce）。"""
    nonce = nonce or gen_nonce()
    key = rc4_key(ssecurity, nonce)
    plain = {"data": json.dumps(data_obj, separators=(",", ":"), ensure_ascii=False)}
    hash_ = sha1_sign(method, path, plain, key)
    plain["rc4_hash__"] = hash_
    enc = encrypt_values(plain, key)
    enc["signature"] = sha1_sign(method, path, enc, key)
    enc["_nonce"] = nonce
    return enc


def decrypt_body(nonce: str, body: str) -> str:
    """响应用 signed_nonce 解（key 由 ssecurity 派生，nonce 为响应头里的或请求 nonce）。"""
    key = b64d(rc4_key_from_nonce(nonce))
    return rc4_drop1024(key, b64d(body)).decode("utf-8", "replace")


def rc4_key_from_nonce(nonce: str) -> str:
    return rc4_key(_SS[0], nonce)


_SS = [""]


# ---------------------------------------------------------------- transport
def load_session() -> dict:
    p = {}
    p.update(_read_json_quiet(PASS_JSON))
    p.update(_read_json_quiet(SVC_JSON))
    return p


def request(method: str, path: str, data_obj, sess: dict, timeout=25) -> tuple[int, str]:
    ssecurity = sess.get("ssecurity")
    if not ssecurity:
        raise RuntimeError("缺 ssecurity（跑 mifit_session.py 续票或重新扫码）")
    fields = build(method, path, data_obj, ssecurity)
    url = BASE + path
    if method.upper() == "GET":
        url += "?" + urllib.parse.urlencode(fields)
        body = None
    else:
        body = urllib.parse.urlencode(fields).encode()
    req = urllib.request.Request(url, data=body, method=method.upper())
    req.add_header("User-Agent", UA)
    req.add_header("Content-Type", "application/x-www-form-urlencoded")
    cookie = "serviceToken=%s; userId=%s; cUserId=%s" % (
        sess.get("serviceToken", ""), sess.get("userId", ""), sess.get("cUserId", ""))
    req.add_header("Cookie", cookie)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        return r.status, raw.decode("utf-8", "replace")


# ---------------------------------------------------------------- selftest
SAMPLES = [
    # path, method, nonce, expected rc4_hash__(明文阶段), expected data(密文)
    ("/app/v1/running_route/support_open_city", "GET", "C5nNlx9114AByHHT",
     "P5D4v1qZGiDDeBkkS8PGRmVXonNAjeu4ZwdW/g==", "Uro=", None),
    ("/app/v1/running_groups/team_entrance_config", "GET", "0XGeV8W2mAAByHHT",
     "XvsWRkaeY4Jt55Pu3jnD+K8H/gVQO2oNIivGOw==", None, None),
    ("/app/v1/running_route/support_open_city", "GET", "JXiOV8WoNAAByHHT",
     "uVNyqr7d23Hv8e7+0XSiITGRyHXpzivtM5h9vw==", None, None),
]


def selftest():
    sess = load_session()
    ss = sess.get("ssecurity")
    print("ssecurity:", ss)
    plain_cands = ["{}", '{"":""}', '{"locale":"en_us"}']
    for path, method, nonce, want_hash, want_data, _ in SAMPLES:
        key = rc4_key(ss, nonce)
        print("\n%s  nonce=%s  key=%s" % (path, nonce, key[:16] + "…"))
        for pl in plain_cands:
            h = sha1_sign(method, path, {"data": pl}, key)
            enc = encrypt_values({"data": pl}, key)
            mark = "  <== 明文命中" if h == want_hash else ""
            print("   plain=%-18s hash=%s data=%s%s" % (pl, h[:14], enc["data"][:10], mark))
            if want_data and enc["data"] == want_data:
                print("   !! data 命中")
        print("   want_hash=%s" % want_hash)


# ---------------------------------------------------------------- session
SESS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "athlete", "日志", "导出", "work", "hlth_session.json")


TOKEN_TTL_S = 7 * 86400


def _read_json_quiet(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except (FileNotFoundError, PermissionError, json.JSONDecodeError, OSError):
        return {}


def load_hlth_session(refresh=False) -> dict:
    """serviceToken + ssecurity。refresh=True 时用 passToken 重换（sid=miothealth）。

    失败路径一律抛带中文 message 的 RuntimeError（调用方 mifit_health.py /
    mifit_cloud_pull.py 会转成 [err]/[next]，不打印裸 traceback）。
    SESS 文件里的 ts 超过 7 天视为过期；续票失败时若旧会话仍完整，降级复用并告警。
    """
    cached = _read_json_quiet(SESS_PATH)
    has_cached = bool(cached.get("serviceToken") and cached.get("ssecurity"))
    age = time.time() - float(cached.get("ts") or 0) if cached.get("ts") else None
    stale = age is None or age > TOKEN_TTL_S
    if has_cached and not refresh and not stale:
        return cached

    import mifit_session as S
    cred = _read_json_quiet(S.PASS_PATH)
    if not cred.get("passToken") or not cred.get("userId"):
        if has_cached:
            sys.stderr.write("[session] 没有可用的 passToken，沿用已有 hlth 会话（可能已过期）\n")
            return cached
        raise RuntimeError(
            "没有可用的 passToken：%s 缺失或损坏；先 POST /cloud/sms/start + "
            "/cloud/sms/verify 登录一次（或运行 mifit_session.py 扫码）" % S.PASS_PATH)

    tok, info = S.refresh_service_token(cred["passToken"], cred["userId"], sid="miothealth")
    info = info if isinstance(info, dict) else {}
    if not tok:
        if has_cached:
            sys.stderr.write("[session] 续票失败（code=%s），沿用已有 hlth 会话\n" % info.get("code"))
            return cached
        raise RuntimeError(
            "续票失败（code=%s）：passToken 可能已失效；重新短信登录后再试，"
            "或检查网络/代理" % info.get("code"))

    sess = {
        "serviceToken": tok,
        "userId": cred.get("userId"),
        "cUserId": info.get("cUserId") or cred.get("cUserId") or "",
        "ssecurity": info.get("ssecurity") or cached.get("ssecurity"),
        "ts": int(time.time()),
    }
    _save_json(SESS_PATH, sess)
    return sess


def _save_json(p: str, d: dict):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    try:
        os.chmod(p, 0o600)
    except Exception:  # noqa: BLE001
        pass


def hlth_login(user: str, password: str = "", captcha: str = "") -> dict:
    """用手机号/邮箱 + 密码登录小米账号，换出 miothealth serviceToken。

    这是插件登录界面的后端：密码只在本次调用里用 MD5 参与签名，不落盘、不写日志。
    返回 dict(ok, need_captcha, captcha_url, code, desc, user_id)。
    """
    import mifit_cloud as mc
    import mifit_session as S
    from http.cookiejar import CookieJar

    opener, jar = mc.build_opener(CookieJar())
    q = urllib.parse.urlencode({"sid": "miothealth", "_json": "true", "callback": "", "locale": "zh_CN"})
    st, hd, raw = mc.http(opener, "https://account.xiaomi.com/pass/serviceLogin?" + q,
                          headers={"User-Agent": UA})
    pre = mc.json_body(raw) or {}
    sign = pre.get("_sign") or pre.get("sign")
    if not sign:
        return {"ok": False, "code": pre.get("code"), "desc": "小米登录页没给 _sign",
                "detail": json.dumps(pre, ensure_ascii=False)[:400]}

    form = {
        "sid": "miothealth", "_json": "true", "user": user,
        "hash": hashlib.md5((password or "").encode("utf-8")).hexdigest().upper(),
        "_sign": sign, "qs": pre.get("qs") or "", "callback": "", "locale": "zh_CN",
        "_dc": str(int(time.time() * 1000)),
    }
    if captcha:
        form["captchaCode"] = captcha
    st, hd, raw = mc.http(opener, "https://account.xiaomi.com/pass/serviceLoginAuth2",
                          data=form, headers={"User-Agent": UA})
    r = mc.json_body(raw) or {}
    code = r.get("code")
    if code != 0:
        cap = r.get("captchaUrl") or ""
        return {
            "ok": False, "code": code,
            "desc": r.get("desc") or r.get("description") or "登录失败",
            "need_captcha": bool(cap), "captcha_url": cap,
        }

    loc = r.get("location") or ""
    nonce, ssec = r.get("nonce"), r.get("ssecurity")
    if loc and nonce and ssec:
        sig = base64.b64encode(hashlib.sha1(("nonce=%s&%s" % (nonce, ssec)).encode()).digest()).decode()
        loc = loc + ("&" if "?" in loc else "?") + "clientSign=" + urllib.parse.quote(sig)
    if loc:
        mc.http(opener, loc, headers={"User-Agent": UA})

    cookies = {c.name: c.value for c in jar}
    svc = cookies.get("serviceToken") or cookies.get("miothealth_serviceToken") or r.get("serviceToken") or ""
    uid = str(r.get("userId") or cookies.get("userId") or cookies.get("cUserId") or "")
    cid = cookies.get("cUserId") or ""
    pt = cookies.get("passToken") or ""
    ts = int(time.time())

    if pt:
        _save_json(S.PASS_PATH, {"passToken": pt, "userId": uid, "cUserId": cid,
                                 "ssecurity": ssec, "ts": ts})
    if svc:
        _save_json(SESS_PATH, {"serviceToken": svc, "userId": uid, "cUserId": cid,
                               "ssecurity": ssec, "ts": ts})
    return {"ok": bool(svc), "code": 0, "user_id": uid,
            "has_pass_token": bool(pt), "service_token": (svc[:12] + "…") if svc else "",
            "message": "登录成功（免扫码续期已就绪）" if svc else "登录成功但没拿到 miothealth serviceToken"}


def fetch_captcha(url: str, timeout=20) -> tuple[bytes, str]:
    """抓小米登录验证码图片（只允许 account.xiaomi.com，避免变成任意 URL 代理）。"""
    p = urllib.parse.urlparse(url)
    if p.scheme != "https" or not (p.hostname or "").endswith("account.xiaomi.com"):
        raise ValueError("只允许 account.xiaomi.com 的验证码地址")
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://account.xiaomi.com/"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), r.headers.get("Content-Type") or "image/png"


# ------------------------------------------------- 手机验证码登录（免密码）
#
# 小米的「短信验证码登录」在 web/App 上是同一条链：
#   ① POST /pass/serviceLoginAuth2（user + 空 hash）→ 可能先要图形验证码（87001 + captchaUrl）
#   ② 解掉图形验证码后再 POST（带 captCode + ick cookie）→ 返回 notificationUrl
#   ③ GET notificationUrl 建 identity_session → GET /identity/list 取 flag（4=手机，8=邮箱）
#   ④ GET /identity/auth/verifyPhone?_flag=4 → POST /identity/auth/sendPhoneTicket 真正下发短信
#   ⑤ 用户填码 → POST /identity/auth/verifyPhone?ticket=…&trust=false → 再 GET serviceLogin 拿 location
#   ⑥ 用 location + clientSign 换 miothealth serviceToken
# 依据：XiaomiGateway3 的 captcha/notification 分支、MiService 的 _verify_otp、社区对 flag=4/8 的实测。
SMS_STATE = os.path.join(HOME, ".mifit_sms_state.json")
ACCOUNT = "https://account.xiaomi.com"


def fetch_captcha_state(url: str):
    """带登录会话 cookie 抓验证码（图片必须和下发它的那份 ick cookie 配套）。"""
    import mifit_cloud as mc
    u0 = ACCOUNT + url if url.startswith("/") else url
    p = urllib.parse.urlparse(u0)
    if p.scheme != "https" or not (p.hostname or "").endswith("account.xiaomi.com"):
        raise ValueError("只允许 account.xiaomi.com 的验证码地址")
    st = {}
    if os.path.exists(SMS_STATE):
        try:
            with open(SMS_STATE, "r", encoding="utf-8") as f:
                st = json.load(f) or {}
        except Exception:  # noqa: BLE001
            st = {}
    jar = _jar_from(st.get("cookies") or {})
    opener, jar = mc.build_opener(jar)
    u = ACCOUNT + url if url.startswith("/") else url
    stt, hd, raw = mc.http(opener, u, headers={"User-Agent": UA, "Referer": ACCOUNT + "/"})
    if stt != 200 or not isinstance(raw, bytes):
        raise ValueError("验证码下载失败 HTTP %s" % stt)
    st["cookies"] = _jar_to(jar)
    _save_json(SMS_STATE, st)
    ct = (hd.get("Content-Type") if hasattr(hd, "get") else "") or ""
    if (not ct) or "image" not in ct:
        ct = "image/jpeg" if raw[:2] == b"\xff\xd8" else ("image/png" if raw[:4] == b"\x89PNG" else "image/gif")
    return raw, ct


def _jar_to(jar) -> dict:
    return {c.name: c.value for c in jar}


def _jar_from(d: dict):
    from http.cookiejar import Cookie, CookieJar
    jar = CookieJar()
    for k, v in (d or {}).items():
        jar.set_cookie(Cookie(
            version=0, name=k, value=v, port=None, port_specified=False,
            domain=".xiaomi.com", domain_specified=True, domain_initial_dot=True,
            path="/", path_specified=True, secure=False, expires=None,
            discard=False, comment=None, comment_url=None, rest={}, rfc2109=False))
    return jar


def _pre(sid: str = "miothealth", opener=None) -> dict:
    """登录前置：拿 _sign / qs / callback（同一个 opener 里做，保住 ick 等 cookie）。"""
    import mifit_cloud as mc
    from http.cookiejar import CookieJar
    if opener is None:
        opener, jar = mc.build_opener(CookieJar())
    q = urllib.parse.urlencode({"sid": sid, "_json": "true", "_locale": "zh_CN"})
    _, _, raw = mc.http(opener, ACCOUNT + "/pass/serviceLogin?" + q, headers={"User-Agent": UA})
    j = mc.json_body(raw) or {}
    return {"sign": j.get("_sign") or j.get("sign"), "qs": j.get("qs") or "",
            "callback": j.get("callback") or "", "sid": j.get("sid") or sid,
            "raw": j}


def _identity_send(opener, jar, ntf: str) -> dict:
    """拿到 notificationUrl 之后：建立 identity 会话、选通道、下发短信。"""
    import mifit_cloud as mc
    st, _, raw = mc.http(opener, ntf, headers={"User-Agent": UA})
    q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(ntf).query))
    ctx = q.get("context") or ""
    base = {"context": ctx, "sid": q.get("sid") or "miothealth",
            "callback": q.get("callback") or "", "_locale": "zh_CN", "_json": "true",
            "supportedMask": "0"}
    _, _, raw2 = mc.http(opener, ACCOUNT + "/identity/list?" + urllib.parse.urlencode(base),
                         headers={"User-Agent": UA})
    lst = mc.json_body(raw2) or {}
    opts = lst.get("options") or []
    flag = "4" if 4 in opts or "4" in opts else ("8" if (8 in opts or "8" in opts) else "4")
    key = "Phone" if flag == "4" else "Email"
    _, _, raw3 = mc.http(opener, "%s/identity/auth/verify%s?_flag=%s&_json=true" % (ACCOUNT, key, flag),
                         headers={"User-Agent": UA})
    v = mc.json_body(raw3) or {}
    _, _, raw4 = mc.http(opener, "%s/identity/auth/send%sTicket" % (ACCOUNT, key),
                         data={"retry": "0", "icode": "", "_json": "true"},
                         headers={"User-Agent": UA})
    snd = mc.json_body(raw4) or {}
    masked = v.get("maskedPhone") or v.get("maskedEmail") or ""
    return {"need_code": True, "flag": flag, "key": key, "masked": masked,
            "send_code": snd.get("code"), "captcha_url": snd.get("captchaUrl") or "",
            "got": bool(masked), "debug": {"ntf": st, "list": lst, "verify": v, "send": snd}}


def sms_start(phone: str, captcha: str = "") -> dict:
    """第一步：手机号 → 可能要图形验证码 → 下发短信。返回 {need_captcha|need_code|ok}。"""
    import mifit_cloud as mc
    phone = (phone or "").strip()
    if not phone:
        return {"ok": False, "desc": "请填手机号"}
    prev = {}
    if os.path.exists(SMS_STATE):
        try:
            with open(SMS_STATE, "r", encoding="utf-8") as f:
                prev = json.load(f) or {}
        except Exception:  # noqa: BLE001
            prev = {}
    same = prev.get("phone") == phone
    jar = _jar_from(prev.get("cookies") if same else {})
    opener, jar = mc.build_opener(jar)
    # 提交图形验证码时必须沿用上一个 87001 响应的 _sign（它和这次挑战绑定）；
    # 只有第一次（没有 captcha）才去登录页取新 _sign。取错的话永远返回 87001/type=manMachine。
    sign = prev.get("sign") if (same and captcha and prev.get("sign")) else None
    qs, cb = (prev.get("qs") or "", prev.get("callback") or "")
    if not sign:
        p = _pre("miothealth", opener)
        sign, qs, cb = p["sign"], p["qs"], p["callback"]
        if not sign:
            return {"ok": False, "desc": "小米登录页没给 _sign", "detail": str(p.get("raw"))[:300]}
    form = {
        "sid": "miothealth", "_json": "true", "user": phone, "hash": "",
        "_sign": sign, "qs": qs, "callback": cb, "_locale": "zh_CN", "cc": "+86",
    }
    if captcha:
        form["captCode"] = captcha
        form["captchaCode"] = captcha
    st, hd, raw = mc.http(opener, ACCOUNT + "/pass/serviceLoginAuth2", data=form,
                          headers={"User-Agent": UA})
    r = mc.json_body(raw) or {}
    state = {"phone": phone, "sign": r.get("_sign") or sign, "qs": qs, "callback": cb,
             "cookies": _jar_to(jar), "ts": int(time.time())}
    code = r.get("code")
    if code != 0:
        cap = r.get("captchaUrl") or r.get("captchaURL") or ""
        _save_json(SMS_STATE, state)
        return {"ok": False, "code": code, "need_captcha": bool(cap), "captcha_url": cap,
                "desc": r.get("desc") or r.get("description") or "登录被拒（%s）" % code,
                "raw": json.dumps(r, ensure_ascii=False)[:400]}
    ntf = r.get("notificationUrl") or ""
    if ntf:
        ident = _identity_send(opener, jar, ntf)
        state["cookies"] = _jar_to(jar)
        state.update({"flag": ident["flag"], "key": ident["key"], "masked": ident["masked"]})
        _save_json(SMS_STATE, state)
        return {"ok": False, "need_code": True, "masked": ident["masked"],
                "flag": ident["flag"], "sms": ident.get("send_code"),
                "desc": "短信已下发到 %s，填 6 位验证码" % (ident["masked"] or phone),
                "debug": ident.get("debug")}
    # 极少数情况：空密码直接过
    loc = r.get("location") or ""
    if loc:
        svc = _exchange(opener, jar, loc, r)
        if svc.get("ok"):
            state["cookies"] = _jar_to(jar)
            _save_json(SMS_STATE, state)
        return svc
    _save_json(SMS_STATE, state)
    return {"ok": False, "code": code, "desc": "登录没有返回 notificationUrl / location",
            "raw": json.dumps(r, ensure_ascii=False)[:400]}


def _exchange(opener, jar, loc: str, r: dict) -> dict:
    """location + clientSign → serviceToken，并落盘 passToken/serviceToken。"""
    import mifit_cloud as mc
    import mifit_session as S
    nonce, ssec = r.get("nonce"), r.get("ssecurity") or ""
    if loc and nonce and ssec:
        sig = base64.b64encode(hashlib.sha1(("nonce=%s&%s" % (nonce, ssec)).encode()).digest()).decode()
        loc = loc + ("&" if "?" in loc else "?") + "clientSign=" + urllib.parse.quote(sig)
    if loc:
        mc.http(opener, loc, headers={"User-Agent": UA})
    cookies = _jar_to(jar)
    svc = (cookies.get("serviceToken") or cookies.get("miothealth_serviceToken")
           or cookies.get("yetAnotherServiceToken") or r.get("serviceToken") or "")
    uid = str(r.get("userId") or cookies.get("userId") or cookies.get("cUserId") or "")
    cid = cookies.get("cUserId") or ""
    pt = cookies.get("passToken") or ""
    ts = int(time.time())
    if pt:
        _save_json(S.PASS_PATH, {"passToken": pt, "userId": uid, "cUserId": cid,
                                 "ssecurity": ssec, "ts": ts})
    if svc:
        _save_json(SESS_PATH, {"serviceToken": svc, "userId": uid, "cUserId": cid,
                               "ssecurity": ssec, "ts": ts})
        # 立刻自证：用新票打一个真实接口
        ok_api = False
        try:
            j = api("/app/v1/running_route/support_open_city", {"data": ""},
                    {"ssecurity": ssec, "serviceToken": svc, "userId": uid, "cUserId": cid})
            ok_api = (j.get("code") == 0)
        except Exception:  # noqa: BLE001
            pass
        return {"ok": True, "code": 0, "user_id": uid, "has_pass_token": bool(pt),
                "service_token": svc[:12] + "…", "api_ok": ok_api,
                "message": "登录成功（serviceToken 已落盘）" + ("，接口自检通过" if ok_api else "")}
    return {"ok": False, "code": 0, "desc": "拿到 location 但没有 serviceToken",
            "cookies": list(cookies)[:12]}


def sms_verify(code: str) -> dict:
    """第二步：提交短信验证码 → 完成后换 serviceToken。"""
    import mifit_cloud as mc
    code = (code or "").strip()
    if not code:
        return {"ok": False, "desc": "请填验证码"}
    if not os.path.exists(SMS_STATE):
        return {"ok": False, "desc": "没有进行中的登录，请先填手机号发码"}
    st = _read_json_quiet(SMS_STATE)
    if not st:
        return {"ok": False, "desc": "登录状态文件损坏或为空，请重新发码",
                "hint": "重新 POST /cloud/sms/start 获取短信"}
    jar = _jar_from(st.get("cookies") or {})
    opener, jar = mc.build_opener(jar)
    flag, key = str(st.get("flag") or "4"), st.get("key") or "Phone"
    q = urllib.parse.urlencode({"_flag": flag, "ticket": code, "trust": "false", "_json": "true"})
    _, _, raw = mc.http(opener, "%s/identity/auth/verify%s?%s" % (ACCOUNT, key, q),
                        headers={"User-Agent": UA})
    v = mc.json_body(raw) or {}
    if v.get("code") not in (0, None):
        st["cookies"] = _jar_to(jar)
        _save_json(SMS_STATE, st)
        return {"ok": False, "code": v.get("code"), "desc": v.get("desc") or "验证码不对",
                "raw": json.dumps(v, ensure_ascii=False)[:300]}
    # 验证通过：重走 serviceLogin（此时 jar 已带登录态）
    q2 = urllib.parse.urlencode({"sid": "miothealth", "_json": "true", "_locale": "zh_CN"})
    _, _, raw2 = mc.http(opener, ACCOUNT + "/pass/serviceLogin?" + q2, headers={"User-Agent": UA})
    r2 = mc.json_body(raw2) or {}
    if r2.get("code") != 0:
        st["cookies"] = _jar_to(jar)
        _save_json(SMS_STATE, st)
        return {"ok": False, "code": r2.get("code"), "desc": "验证过了但续票失败",
                "raw": json.dumps(r2, ensure_ascii=False)[:400]}
    out = _exchange(opener, jar, r2.get("location") or "", r2)
    st["cookies"] = _jar_to(jar)
    st["done"] = bool(out.get("ok"))
    _save_json(SMS_STATE, st)
    return out


def api(path: str, data_obj, sess: dict, method: str = "GET", page_limit_default=100):
    """带签名 + 解密的一次调用，返回解析后的 JSON 对象。"""
    ssecurity = sess["ssecurity"]
    nonce = gen_nonce()
    key = rc4_key(ssecurity, nonce)
    plain = {"data": json.dumps(data_obj, separators=(",", ":"), ensure_ascii=False)}
    plain["rc4_hash__"] = sha1_sign(method, path, plain, key)
    enc = {}
    for k in sorted(plain):
        enc[k] = b64e(rc4_drop1024(b64d(key), str(plain[k]).encode("utf-8")))
    enc["signature"] = sha1_sign(method, path, enc, key)
    enc["_nonce"] = nonce
    if method.upper() == "GET":
        url = BASE + path + "?" + urllib.parse.urlencode(enc)
        req = urllib.request.Request(url, method="GET")
    else:
        url = BASE + path
        req = urllib.request.Request(url, data=urllib.parse.urlencode(enc).encode(), method=method.upper())
    req.add_header("User-Agent", UA)
    req.add_header("Content-Type", "application/x-www-form-urlencoded")
    req.add_header("Cookie", "serviceToken=%s; userId=%s; cUserId=%s" % (
        sess.get("serviceToken", ""), sess.get("userId", ""), sess.get("cUserId", "")))
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read().decode()
    txt = rc4_drop1024(b64d(rc4_key(ssecurity, nonce)), b64d(body)).decode("utf-8", "replace")
    return json.loads(txt)


# ---------------------------------------------------------------- fetch
SMODE = {  # key → 中文类型
    "outdoor_running": "户外跑步", "indoor_running": "室内跑步", "treadmill": "跑步机",
    "outdoor_walking": "户外健走", "indoor_walking": "室内健走", "walking": "健走",
    "outdoor_cycling": "户外骑行", "indoor_cycling": "室内骑行", "cycling": "骑行",
    "hiking": "徒步", "swimming": "游泳", "pool_swimming": "泳池游泳", "open_water_swimming": "公开水域",
    "rope_skipping": "跳绳", "elliptical": "椭圆机", "rowing": "划船机", "strength": "力量训练",
    "yoga": "瑜伽", "hiit": "高强度间歇", "climbing": "爬山", "skiing": "滑雪",
}


def fetch_sport(sess, limit=100, max_pages=40) -> list[dict]:
    out, wm, page = [], None, 0
    while page < max_pages:
        obj = {"limit": limit}
        if wm not in (None, ""):
            obj["watermark"] = wm
        r = api("/app/v1/data/get_sport_records_by_watermark", obj, sess)
        if r.get("code") != 0:
            raise RuntimeError("api code=%s msg=%s" % (r.get("code"), r.get("message")))
        res = r["result"]
        out.extend(res.get("sport_records") or [])
        page += 1
        if not res.get("has_more"):
            break
        wm = res.get("watermark")
        if wm in (None, ""):
            break
    return out


def to_rows(recs) -> list[dict]:
    import datetime as dt
    rows = []
    for rec in recs:
        inner = rec.get("value")
        if isinstance(inner, str):
            try:
                inner = json.loads(inner)
            except Exception:
                inner = {}
        inner = inner or {}
        ts = int(rec.get("time") or inner.get("start_time") or 0)
        dist = inner.get("distance") or 0
        dur = inner.get("duration") or inner.get("total_time") or 0
        rows.append({
            "date": dt.datetime.fromtimestamp(ts).strftime("%Y-%m-%d"),
            "time": dt.datetime.fromtimestamp(ts).strftime("%H:%M:%S"),
            "ts": ts,
            "type": SMODE.get(rec.get("key", ""), rec.get("key", "")),
            "key": rec.get("key", ""),
            "distance_km": round(dist / 1000.0, 3),
            "duration_s": int(dur),
            "pace_s_per_km": int(inner.get("avg_pace") or (dur / (dist / 1000.0) if dist else 0)),
            "avg_hr": inner.get("avg_hrm") or inner.get("avg_heart_rate") or "",
            "max_hr": inner.get("max_hrm") or inner.get("max_heart_rate") or "",
            "min_hr": inner.get("min_hrm") or "",
            "cadence": inner.get("avg_cadence") or "",
            "max_cadence": inner.get("max_cadence") or "",
            "stride_cm": inner.get("avg_stride") or "",
            "calories": inner.get("calories") or "",
            # 云端比本机多出来的聚合指标（实测 55 字段里的可用部分）
            "steps": inner.get("steps") or "",
            "train_effect": inner.get("train_effect") or "",
            "train_load": inner.get("train_load") or "",
            "train_load_level": inner.get("train_load_level") or "",
            "recover_time": inner.get("recover_time") or "",
            "vo2_max": inner.get("vo2_max") or "",
            "z_warmup": inner.get("hrm_warm_up_duration") or "",
            "z_fatburn": inner.get("hrm_fat_burning_duration") or "",
            "z_aerobic": inner.get("hrm_aerobic_duration") or "",
            "z_anaerobic": inner.get("hrm_anaerobic_duration") or "",
            "z_extreme": inner.get("hrm_extreme_duration") or "",
            # 2026-11-17 补：导出包核对发现云端 value 里本来就有这 60 个字段，
            # 之前只取了 25 个。以下为「有真实数据但此前漏取」的部分。
            "total_cal": inner.get("total_cal") or "",
            "anaerobic_train_effect": inner.get("anaerobic_train_effect") or "",
            "vitality": inner.get("vitality") or "",
            "training_experience": inner.get("training_experience") or "",
            "vo2_max_level": inner.get("vo2_max_level") or "",
            "max_pace": inner.get("max_pace") or "",
            "min_pace": inner.get("min_pace") or "",
            "avg_speed": inner.get("avg_speed") or "",
            "max_speed": inner.get("max_speed") or "",
            "end_time": dt.datetime.fromtimestamp(int(inner.get("end_time") or 0)).strftime("%H:%M:%S")
            if inner.get("end_time") else "",
            "goal_m": (inner.get("target_value") or {}).get("3", "") if isinstance(inner.get("target_value"), dict) else "",
            # target_value 的键语义（实测）：'3' = 距离目标（米，户外跑），'2' = 时长目标（秒，HIIT）
            "goal_s": (inner.get("target_value") or {}).get("2", "") if isinstance(inner.get("target_value"), dict) else "",
            "source": "hlth.io.mi.com/" + str(rec.get("sid", "")),
        })
    rows.sort(key=lambda r: r["ts"])
    return rows


CSV_COLS = ["date", "time", "end_time", "type", "distance_km", "duration_s", "pace_s_per_km",
            "avg_hr", "max_hr", "min_hr", "cadence", "max_cadence", "stride_cm",
            "calories", "total_cal", "steps", "train_effect", "anaerobic_train_effect",
            "train_load", "train_load_level", "recover_time", "vo2_max", "vo2_max_level",
            "vitality", "training_experience",
            "max_pace", "min_pace", "avg_speed", "max_speed", "goal_m", "goal_s",
            "z_warmup", "z_fatburn", "z_aerobic", "z_anaerobic", "z_extreme", "source"]


def write_csv(rows, path):
    import csv
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=CSV_COLS, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            rr = dict(r)
            p = rr.get("pace_s_per_km") or 0
            rr["pace_s_per_km"] = "%d:%02d" % (p // 60, p % 60) if p else ""
            w.writerow(rr)
    return path


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description="小米运动健康云端拉取（hlth.io.mi.com）")
    ap.add_argument("--refresh", action="store_true", help="用 passToken 重换 serviceToken")
    ap.add_argument("--sport", action="store_true", help="拉全部运动记录")
    ap.add_argument("--raw-out", default="", help="原始 JSON 落盘路径")
    ap.add_argument("--csv", default=os.path.join(HOMEDIR, "athlete", "日志", "导出", "activities.csv"))
    ap.add_argument("--limit", type=int, default=100)
    a = ap.parse_args(argv)
    sess = load_hlth_session(a.refresh)
    print("[session] userId=%s serviceToken=%s… ssecurity=%s…" % (
        sess["userId"], str(sess["serviceToken"])[:10], str(sess["ssecurity"])[:10]))
    if a.sport:
        recs = fetch_sport(sess, a.limit)
        print("[sport] %d 条" % len(recs))
        if a.raw_out:
            json.dump(recs, open(a.raw_out, "w", encoding="utf-8"), ensure_ascii=False)
            print("[sport] 原始 JSON →", a.raw_out)
        rows = to_rows(recs)
        if rows:
            print("[sport] 时间范围 %s %s → %s %s" % (rows[0]["date"], rows[0]["time"], rows[-1]["date"], rows[-1]["time"]))
            print("[sport] 合计 %.1f km / %.1f 小时" % (sum(r["distance_km"] for r in rows), sum(r["duration_s"] for r in rows) / 3600))
            print("[csv] →", write_csv(rows, a.csv))
    return 0


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "selftest":
        selftest()
    else:
        sys.exit(main())