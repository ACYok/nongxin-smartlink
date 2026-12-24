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
VALID_LED_MODES = {"auto", "manual", "off", "breathe", "blink"}
VALID_ACTUATOR_MODES = {"auto", "manual", "off"}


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

        co2_ppm = data.get("co2_ppm")
        if co2_ppm is not None:
            if not isinstance(co2_ppm, int) or isinstance(co2_ppm, bool) or not 0 <= co2_ppm <= 10000:
                return jsonify({"status": "error", "msg": "co2_ppm 必须是 0 到 10000 的整数"}), 400

        actuators = {
            "led_mode": data.get("led_mode"),
            "led_brightness": data.get("led_brightness"),
            "fan_mode": data.get("fan_mode"),
            "fan_speed": data.get("fan_speed"),
            "pump_mode": data.get("pump_mode"),
            "pump_speed": data.get("pump_speed"),
        }
        if actuators["led_mode"] is not None and actuators["led_mode"] not in VALID_LED_MODES:
            return jsonify({"status": "error", "msg": "led_mode 取值非法"}), 400
        for key in ("fan_mode", "pump_mode"):
            if actuators[key] is not None and actuators[key] not in VALID_ACTUATOR_MODES:
                return jsonify({"status": "error", "msg": f"{key} 取值非法"}), 400
        for key in ("led_brightness", "fan_speed", "pump_speed"):
            value = actuators[key]
            if value is not None and (not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= 100):
                return jsonify({"status": "error", "msg": f"{key} 必须是 0 到 100 的整数"}), 400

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

        actuator_updated = False
        for key, value in actuators.items():
            if value is not None:
                setattr(device, key, value)
                actuator_updated = True
        if actuator_updated:
            device.actuator_updated_at = now

        new_data = SensorData(
            device_id=data["device_id"],
            soil_humidity=data["soil_humidity"],
            env_temperature=data["env_temperature"],
            env_humidity=data["env_humidity"],
            brightness=data["brightness"],
            timestamp=data["timestamp"],
            server_time=now,
            co2_ppm=co2_ppm,
        )
        db.session.add(new_data)

        latest_threshold = get_latest_threshold(data["device_id"])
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
