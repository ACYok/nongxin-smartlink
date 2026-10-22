from flask import jsonify, request

from config import ADMIN_TOKEN


def is_percent_value(value):
    return 0 <= float(value) <= 100


def clamp_percent_float(value):
    return max(0.0, min(100.0, float(value)))


def clamp_percent_int(value):
    return max(0, min(100, int(value)))


def require_admin_token():
    if not ADMIN_TOKEN:
        return None

    provided = request.headers.get("X-Admin-Token", "").strip()
    if provided != ADMIN_TOKEN:
        return jsonify({"status": "error", "msg": "管理员令牌无效或缺失"}), 401
    return None
