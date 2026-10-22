from datetime import datetime

from flask import Blueprint, jsonify, request

from extensions import db
from models import SensorData
from utils.alerts import build_alerts, sync_alert_events
from utils.queries import get_latest_threshold, get_or_create_device
from utils.serializers import serialize_threshold
from utils.validators import is_percent_value

upload_bp = Blueprint("upload", __name__, url_prefix="/api")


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

        device = get_or_create_device(data["device_id"])
        device.updated_at = datetime.now()

        new_data = SensorData(
            device_id=data["device_id"],
            soil_humidity=data["soil_humidity"],
            env_temperature=data["env_temperature"],
            env_humidity=data["env_humidity"],
            brightness=data["brightness"],
            timestamp=data["timestamp"],
            server_time=datetime.now(),
        )
        db.session.add(new_data)

        latest_threshold = get_latest_threshold()
        active_alerts = build_alerts(new_data, latest_threshold)
        sync_alert_events(data["device_id"], active_alerts, new_data.server_time)

        db.session.commit()

        if not latest_threshold:
            return jsonify({"status": "error", "msg": "暂无阈值配置"}), 503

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
