from datetime import datetime

from flask import Blueprint, jsonify, request
from sqlalchemy import func

from extensions import db
from models import Device, DeviceCommand, SensorData
from utils.alerts import build_alerts
from utils.queries import build_sensor_query, get_device_record, get_latest_threshold, get_or_create_device
from utils.serializers import serialize_command, serialize_device, serialize_sensor_row, serialize_threshold
from utils.time_utils import format_dt
from utils.validators import require_admin_token

device_bp = Blueprint("device", __name__, url_prefix="/api")


@device_bp.route("/devices", methods=["GET"])
def get_devices():
    try:
        stats_rows = (
            db.session.query(
                SensorData.device_id.label("device_id"),
                func.max(SensorData.server_time).label("last_server_time"),
                func.count(SensorData.id).label("sample_count"),
            )
            .group_by(SensorData.device_id)
            .all()
        )
        stats_by_device = {
            row.device_id: {
                "sample_count": int(row.sample_count or 0),
                "last_upload_time": row.last_server_time,
            }
            for row in stats_rows
        }

        devices = Device.query.order_by(Device.updated_at.desc()).all()
        seen = set()
        payload = []

        for device in devices:
            stats = stats_by_device.get(device.device_id, {})
            payload.append(
                serialize_device(
                    device,
                    sample_count=stats.get("sample_count", 0),
                    last_upload_time=stats.get("last_upload_time"),
                )
            )
            seen.add(device.device_id)

        for device_id, stats in stats_by_device.items():
            if device_id not in seen:
                payload.append(
                    {
                        "device_id": device_id,
                        "display_name": device_id,
                        "location": "",
                        "note": "",
                        "enabled": True,
                        "sample_count": stats["sample_count"],
                        "last_upload_time": format_dt(stats["last_upload_time"]),
                        "created_at": None,
                        "updated_at": None,
                    }
                )

        payload.sort(key=lambda item: item["last_upload_time"] or "", reverse=True)
        return jsonify({"status": "success", "data": payload}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@device_bp.route("/devices/<device_id>", methods=["PUT"])
def update_device(device_id):
    auth_error = require_admin_token()
    if auth_error:
        return auth_error

    try:
        if not request.is_json:
            return jsonify({"status": "error", "msg": "请发送 JSON 格式数据"}), 400

        data = request.get_json()
        device = get_or_create_device(device_id)

        if "display_name" in data and str(data["display_name"]).strip():
            device.display_name = str(data["display_name"]).strip()
        if "location" in data:
            device.location = str(data["location"]).strip()
        if "note" in data:
            device.note = str(data["note"]).strip()
        if "enabled" in data:
            device.enabled = bool(data["enabled"])

        device.updated_at = datetime.now()
        db.session.commit()

        sample_count = build_sensor_query(device_id).count()
        last_row = build_sensor_query(device_id).order_by(SensorData.server_time.desc()).first()

        return jsonify(
            {
                "status": "success",
                "msg": "设备信息已更新",
                "data": serialize_device(
                    device,
                    sample_count=sample_count,
                    last_upload_time=last_row.server_time if last_row else None,
                ),
            }
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@device_bp.route("/device/status", methods=["GET"])
def get_device_status():
    try:
        device_id = request.args.get("device_id", type=str)
        latest_data = build_sensor_query(device_id).order_by(SensorData.server_time.desc()).first()
        if not latest_data:
            return jsonify({"status": "error", "msg": "暂无设备状态数据"}), 404

        device = get_device_record(latest_data.device_id)
        latest_threshold = get_latest_threshold()
        alert_list = build_alerts(latest_data, latest_threshold)
        sample_count = build_sensor_query(latest_data.device_id).count()
        seconds_since_last_upload = int((datetime.now() - latest_data.server_time).total_seconds())
        last_heard = device.last_heard_at if device and device.last_heard_at else latest_data.server_time
        seconds_since_last_heard = int((datetime.now() - last_heard).total_seconds())
        latest_command = (
            DeviceCommand.query.filter_by(device_id=latest_data.device_id)
            .order_by(DeviceCommand.id.desc())
            .first()
        )

        return jsonify(
            {
                "status": "success",
                "data": {
                    "device": serialize_device(device, sample_count=sample_count, last_upload_time=latest_data.server_time)
                    if device
                    else {
                        "device_id": latest_data.device_id,
                        "display_name": latest_data.device_id,
                        "location": "",
                        "note": "",
                        "enabled": True,
                        "sample_count": sample_count,
                        "last_upload_time": format_dt(latest_data.server_time),
                        "created_at": None,
                        "updated_at": None,
                        "light_state": None,
                        "control_mode": None,
                        "state_updated_at": None,
                        "last_heard_at": None,
                        "led_mode": None,
                        "led_brightness": None,
                        "fan_mode": None,
                        "fan_speed": None,
                        "pump_mode": None,
                        "pump_speed": None,
                        "actuator_updated_at": None,
                    },
                    "online": seconds_since_last_heard <= 20,
                    "seconds_since_last_heard": seconds_since_last_heard,
                    "seconds_since_last_upload": seconds_since_last_upload,
                    "last_heard_at": format_dt(last_heard),
                    "last_upload_time": format_dt(latest_data.server_time),
                    "sample_count": sample_count,
                    "has_active_alerts": bool(alert_list),
                    "active_alert_count": len(alert_list),
                    "alerts": alert_list,
                    "latest_data": serialize_sensor_row(latest_data),
                    "threshold": serialize_threshold(latest_threshold),
                    "latest_command": serialize_command(latest_command),
                },
            }
        ), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500
