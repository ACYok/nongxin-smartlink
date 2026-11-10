from datetime import datetime

from flask import Blueprint, jsonify, request

from extensions import db
from models import Device
from utils.commands import enqueue_command, validate_command
from utils.serializers import serialize_command
from utils.validators import require_admin_token

control_bp = Blueprint("control", __name__, url_prefix="/api")

ONLINE_WINDOW_SECONDS = 20


@control_bp.route("/device/control", methods=["POST"])
def create_device_command():
    auth_error = require_admin_token()
    if auth_error:
        return auth_error

    if not request.is_json:
        return jsonify({"status": "error", "msg": "请发送 JSON 格式数据"}), 400

    data = request.get_json()
    device_id = str(data.get("device_id") or "").strip()
    command = data.get("command")
    params = data.get("params") or {}

    if not device_id:
        return jsonify({"status": "error", "msg": "缺少 device_id"}), 400

    error = validate_command(command, params)
    if error:
        return jsonify({"status": "error", "msg": error}), 400

    device = Device.query.filter_by(device_id=device_id).first()
    if not device:
        return jsonify({"status": "error", "msg": "设备不存在"}), 404

    now = datetime.now()
    if not device.last_heard_at or (now - device.last_heard_at).total_seconds() > ONLINE_WINDOW_SECONDS:
        return jsonify({"status": "error", "msg": "设备离线，无法下发指令"}), 409

    if command == "set_light" and device.led_mode is None and device.control_mode != "manual":
        msg = "设备尚未上报控制模式" if not device.control_mode else "当前为自动模式，请先切换手动"
        return jsonify({"status": "error", "msg": msg}), 409

    row = enqueue_command(device_id, command, params, now=now)
    db.session.commit()

    return jsonify(
        {"status": "success", "msg": "指令已下发", "data": serialize_command(row)}
    ), 200
