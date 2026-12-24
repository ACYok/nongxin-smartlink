import hmac

from flask import g, jsonify, request
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from config import ADMIN_TOKEN, ADMIN_USERNAMES, DEVICE_API_KEY, SECRET_KEY
from models import Device, User

_serializer = URLSafeTimedSerializer(SECRET_KEY, salt="agri-iot-auth")
TOKEN_MAX_AGE = 7 * 24 * 3600  # token 有效期 7 天

PUBLIC_PATHS = {"/api/auth/login", "/api/auth/register"}
DEVICE_PATHS = {"/api/esp32/upload", "/api/esp32/commands"}
DEVICE_THRESHOLD_PATH = "/api/threshold/get"


def issue_token(username):
    return _serializer.dumps({"username": username})


def resolve_user_from_token(token):
    try:
        payload = _serializer.loads(token, max_age=TOKEN_MAX_AGE)
    except SignatureExpired:
        return None, "登录已过期，请重新登录", 401
    except BadSignature:
        return None, "登录令牌无效", 401

    user = User.query.filter_by(username=payload.get("username")).first()
    if not user:
        return None, "用户不存在", 404
    return user, None, 200


def current_user():
    return g.get("current_user")


def is_admin_user(user):
    return bool(user and user.username in ADMIN_USERNAMES)


def has_valid_admin_token():
    if not ADMIN_TOKEN:
        return False
    provided = request.headers.get("X-Admin-Token", "").strip()
    if not provided:
        return False
    return hmac.compare_digest(provided, ADMIN_TOKEN)


def is_admin_request():
    return is_admin_user(current_user()) or has_valid_admin_token()


def require_admin():
    if current_user() is None:
        return jsonify({"status": "error", "msg": "缺少登录令牌"}), 401
    if not is_admin_request():
        return jsonify({"status": "error", "msg": "需要管理员权限"}), 403
    return None


def can_access_device(device):
    if device is None:
        return False
    if is_admin_request():
        return True
    user = current_user()
    return bool(user and device.owner_id == user.id)


def require_device_access(device):
    if device is None:
        return jsonify({"status": "error", "msg": "设备不存在"}), 404
    if current_user() is None:
        return jsonify({"status": "error", "msg": "缺少登录令牌"}), 401
    if not can_access_device(device):
        return jsonify({"status": "error", "msg": "无权访问该设备"}), 403
    return None


def accessible_device_ids():
    if is_admin_request():
        return None
    user = current_user()
    if not user:
        return []
    rows = (
        Device.query.filter(Device.owner_id == user.id)
        .with_entities(Device.device_id)
        .all()
    )
    return [row.device_id for row in rows]


def verify_device_key():
    if not DEVICE_API_KEY:
        return None
    provided = request.headers.get("X-Device-Key", "").strip()
    if not provided or not hmac.compare_digest(provided, DEVICE_API_KEY):
        return jsonify({"status": "error", "msg": "设备密钥无效或缺失"}), 401
    return None


def enforce_api_auth():
    if request.method == "OPTIONS" or not request.path.startswith("/api/"):
        return None
    path = request.path
    if path in PUBLIC_PATHS:
        return None
    if path in DEVICE_PATHS:
        return verify_device_key()
    if path == DEVICE_THRESHOLD_PATH:
        token = request.headers.get("X-Auth-Token", "").strip()
        if token:
            user, _, _ = resolve_user_from_token(token)
            if user:
                g.current_user = user
                return None
        return verify_device_key()

    token = request.headers.get("X-Auth-Token", "").strip()
    if not token:
        return jsonify({"status": "error", "msg": "缺少登录令牌"}), 401
    user, msg, _ = resolve_user_from_token(token)
    if not user:
        return jsonify({"status": "error", "msg": msg}), 401
    g.current_user = user
    return None


def register_auth_guard(app):
    app.before_request(enforce_api_auth)
