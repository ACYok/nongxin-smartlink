import re
from datetime import datetime

from flask import Blueprint, jsonify, request
from werkzeug.security import check_password_hash, generate_password_hash

from config import ADMIN_USERNAMES
from extensions import db
from models import User
from utils.security import is_admin_user, issue_token, resolve_user_from_token

auth_bp = Blueprint("auth", __name__, url_prefix="/api")

USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_]{3,20}$")
MIN_PASSWORD_LENGTH = 6


def validate_credentials(username, password):
    if not USERNAME_PATTERN.match(username):
        return "用户名需为 3 ~ 20 位字母、数字或下划线"
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"密码至少 {MIN_PASSWORD_LENGTH} 位"
    return None


@auth_bp.route("/auth/register", methods=["POST"])
def register():
    try:
        data = request.get_json(silent=True) or {}
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))

        error = validate_credentials(username, password)
        if error:
            return jsonify({"status": "error", "msg": error}), 400

        if username in ADMIN_USERNAMES and User.query.count() > 0:
            return jsonify({"status": "error", "msg": "该用户名为系统保留"}), 409

        if User.query.filter_by(username=username).first():
            return jsonify({"status": "error", "msg": "该用户名已被注册"}), 409

        user = User(
            username=username,
            password_hash=generate_password_hash(password),
            created_at=datetime.now(),
            last_login_at=datetime.now(),
        )
        db.session.add(user)
        db.session.commit()

        return jsonify(
            {
                "status": "success",
                "msg": "注册成功",
                "data": {"username": user.username, "token": issue_token(user.username)},
            }
        ), 201
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@auth_bp.route("/auth/login", methods=["POST"])
def login():
    try:
        data = request.get_json(silent=True) or {}
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))

        if not username or not password:
            return jsonify({"status": "error", "msg": "请输入用户名和密码"}), 400

        user = User.query.filter_by(username=username).first()
        if not user or not check_password_hash(user.password_hash, password):
            return jsonify({"status": "error", "msg": "用户名或密码错误"}), 401

        user.last_login_at = datetime.now()
        db.session.commit()

        return jsonify(
            {
                "status": "success",
                "msg": "登录成功",
                "data": {"username": user.username, "token": issue_token(user.username)},
            }
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@auth_bp.route("/auth/me", methods=["GET"])
def get_current_user():
    token = request.headers.get("X-Auth-Token", "").strip()
    if not token:
        return jsonify({"status": "error", "msg": "缺少登录令牌"}), 401

    user, error_msg, status = resolve_user_from_token(token)
    if not user:
        return jsonify({"status": "error", "msg": error_msg}), status

    return jsonify(
        {
            "status": "success",
            "data": {
                "username": user.username,
                "is_admin": is_admin_user(user),
                "created_at": user.created_at.strftime("%Y-%m-%d %H:%M:%S") if user.created_at else None,
                "last_login_at": user.last_login_at.strftime("%Y-%m-%d %H:%M:%S") if user.last_login_at else None,
            },
        }
    ), 200
