from datetime import datetime

from flask import Blueprint, jsonify, request

from extensions import db
from models import SensorData
from utils.alerts import build_alerts, sync_alert_events
from utils.commands import apply_command_acks
from utils.queries import get_latest_threshold, get_or_create_device
from utils.serializers import serialize_threshold
from utils.validators import is_percent_value

upload_bp = Blueprint("upload", __name__, url_prefix="/api")

VALID_LIGHT_STATES = {"on", "off"}
VALID_CONTROL_MODES = {"auto", "manual"}


@upload_bp.route("/esp32/upload", methods=["POST"])
def upload_sensor_data():
    try:
        if not request.is_json:
            return jsonify({"status": "error", "msg": "请发送 JSON 格式数据"}), 400

        data = request.get_json()
        required_fields = [
            "device_id",
            "soil_humidity",
            "env_temperature",
            "env_humidity",
            "brightness",
            "timestamp",
        ]
        if not all(field in data for field in required_fields):
            return jsonify({"status": "error", "msg": f"缺少必要字段: {required_fields}"}), 400

        if not is_percent_value(data["soil_humidity"]):
            return jsonify({"status": "error", "msg": "土壤湿度必须是 0 到 100 的百分比"}), 400
        if not is_percent_value(data["env_humidity"]):
            return jsonify({"status": "error", "msg": "空气湿度必须是 0 到 100 的百分比"}), 400
        if not is_percent_value(data["brightness"]):
            return jsonify({"status": "error", "msg": "光敏值必须是 0 到 100 的百分比"}), 400

        light_state = data.get("light_state")
        control_mode = data.get("control_mode")
        if light_state is not None and light_state not in VALID_LIGHT_STATES:
            return jsonify({"status": "error", "msg": "light_state 必须是 on 或 off"}), 400
        if control_mode is not None and control_mode not in VALID_CONTROL_MODES:
            return jsonify({"status": "error", "msg": "control_mode 必须是 auto 或 manual"}), 400

        now = datetime.now()
        device = get_or_create_device(data["device_id"])
        device.updated_at = now
        device.last_heard_at = now
        if light_state is not None:
            device.light_state = light_state
        if control_mode is not None:
            device.control_mode = control_mode
        if light_state is not None or control_mode is not None:
            device.state_updated_at = now

        new_data = SensorData(
            device_id=data["device_id"],
            soil_humidity=data["soil_humidity"],
            env_temperature=data["env_temperature"],
            env_humidity=data["env_humidity"],
            brightness=data["brightness"],
            timestamp=data["timestamp"],
            server_time=now,
        )
        db.session.add(new_data)

        latest_threshold = get_latest_threshold()
        active_alerts = build_alerts(new_data, latest_threshold)
        sync_alert_events(data["device_id"], active_alerts, new_data.server_time)

        apply_command_acks(data.get("command_acks") or [], now=now)

        db.session.commit()

        return jsonify(
            {
                "status": "success",
                "msg": "数据上传成功",
                "current_threshold": serialize_threshold(latest_threshold),
            }
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500
